import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CameraConfig } from "./config.js";
import { log, logError } from "./logger.js";

export type TelegramSettings = {
  enabled: boolean;
  token: string;
  chatId: string;
  photo: boolean;
  video: boolean;
  monthlyTopics: boolean;
  topicRetentionMonths: number;
};

export type StoredSettings = {
  cameras: CameraConfig[];
  retentionDays: number;
  maxStorageGb: number;
  videoDurationSeconds: number;
  telegram?: TelegramSettings;
};

export class SettingsStore {
  private current: StoredSettings;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string,
    private readonly defaults: StoredSettings,
  ) {
    this.current = defaults;
  }

  async load(): Promise<StoredSettings> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoredSettings>;
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.cameras)) {
        throw new Error("settings.json must be an object with cameras array");
      }
      const retentionDays =
        typeof parsed.retentionDays === "number" && Number.isInteger(parsed.retentionDays) && parsed.retentionDays >= 0
          ? parsed.retentionDays
          : this.defaults.retentionDays;
      const maxStorageGb =
        typeof parsed.maxStorageGb === "number" && Number.isFinite(parsed.maxStorageGb) && parsed.maxStorageGb >= 0
          ? parsed.maxStorageGb
          : this.defaults.maxStorageGb;
      const videoDurationSeconds =
        typeof parsed.videoDurationSeconds === "number" &&
        Number.isInteger(parsed.videoDurationSeconds) &&
        parsed.videoDurationSeconds >= 1 &&
        parsed.videoDurationSeconds <= 300
          ? parsed.videoDurationSeconds
          : this.defaults.videoDurationSeconds;
      const rawTg = parsed.telegram;
      const telegram =
        rawTg &&
        typeof rawTg === "object" &&
        typeof rawTg.enabled === "boolean" &&
        typeof rawTg.token === "string" &&
        typeof rawTg.chatId === "string" &&
        typeof rawTg.photo === "boolean" &&
        typeof rawTg.video === "boolean"
          ? {
              enabled: rawTg.enabled,
              token: rawTg.token,
              chatId: rawTg.chatId,
              photo: rawTg.photo,
              video: rawTg.video,
              monthlyTopics: typeof rawTg.monthlyTopics === "boolean" ? rawTg.monthlyTopics : false,
              topicRetentionMonths:
                typeof rawTg.topicRetentionMonths === "number" &&
                Number.isInteger(rawTg.topicRetentionMonths) &&
                rawTg.topicRetentionMonths >= 0 &&
                rawTg.topicRetentionMonths <= 120
                  ? rawTg.topicRetentionMonths
                  : 2,
            }
          : this.defaults.telegram;
      this.current = {
        cameras: parsed.cameras as CameraConfig[],
        retentionDays,
        maxStorageGb,
        videoDurationSeconds,
        ...(telegram ? { telegram } : {}),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        logError("settings.json invalid, using defaults", error);
      }
      this.current = this.defaults;
    }
    return this.current;
  }

  get(): StoredSettings {
    return this.current;
  }

  update(patch: Partial<StoredSettings>): Promise<StoredSettings> {
    const run = this.writeChain.then(async () => {
      this.current = { ...this.current, ...patch };
      await this.save();
      return this.current;
    });
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async save(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${randomUUID()}.tmp`;
    await writeFile(tmp, `${JSON.stringify(this.current, null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, this.filePath);
    log(`Settings saved: ${this.filePath}`);
  }
}
