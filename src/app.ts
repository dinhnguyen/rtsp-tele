import { unlink } from "node:fs/promises";
import { DateTime } from "luxon";
import type { AppConfig, CameraConfig } from "./config.js";
import { captureSnapshot, prepareForTelegram, probeStreamCodec, recordClip } from "./media.js";
import { log, logError } from "./logger.js";
import { isNotificationPaused } from "./schedule.js";
import { mediaFile, saveSnapshot } from "./storage.js";
import type { TelegramClient } from "./telegram.js";

export type CameraServiceDeps = {
  captureSnapshot: typeof captureSnapshot;
  probeStreamCodec: typeof probeStreamCodec;
  recordClip: typeof recordClip;
  prepareForTelegram: typeof prepareForTelegram;
};

const defaultDeps: CameraServiceDeps = {
  captureSnapshot,
  probeStreamCodec,
  recordClip,
  prepareForTelegram,
};

export class CameraService {
  private motionActive: boolean | null = null;
  private recording = false;
  private photoBusy = false;
  private stopped = false;
  private abortController = new AbortController();
  private tasks = new Set<Promise<void>>();
  private lastMotionAt: number | null = null;
  private lastSnapshotAt: number | null = null;
  private lastVideoAt: number | null = null;

  constructor(
    private readonly camera: CameraConfig,
    private readonly config: AppConfig,
    private telegram: TelegramClient | null,
    private codec: string | null = null,
    private readonly deps: CameraServiceDeps = defaultDeps,
  ) {}

  setTelegram(telegram: TelegramClient | null): void {
    this.telegram = telegram;
  }

  setCodec(codec: string | null): void {
    if (codec) this.codec = codec;
  }

  getCodec(): string | null {
    return this.codec;
  }

  resetMotion(): void {
    this.motionActive = null;
  }

  handleMotion(motion: boolean): void {
    if (this.stopped) return;
    if (motion === this.motionActive) return;
    this.motionActive = motion;
    if (motion) this.lastMotionAt = Date.now();
    log(`${this.camera.name}: ${motion ? "MOTION START" : "MOTION END"}`);
    if (!motion) return;

    // Start video recording first so it gets immediate RTSP priority.
    const paused = isNotificationPaused(this.camera);
    const keepLocal = this.keepLocal(paused);
    if (
      this.config.video.enabled &&
      !this.recording &&
      (keepLocal || (this.telegram && this.config.telegram.video && !paused))
    ) {
      this.track(this.handleVideo());
    }
    if (keepLocal || (this.telegram && this.config.telegram.photo && !paused)) {
      this.track(this.handlePhoto());
    }
  }

  private keepLocal(paused: boolean): boolean {
    return this.config.local.keepFiles && (!paused || (this.camera.recordWhilePaused ?? true));
  }

  async waitIdle(): Promise<void> {
    while (this.tasks.size > 0) await Promise.allSettled([...this.tasks]);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.abortController.abort();
    await this.waitIdle();
  }

  getState(): { recording: boolean; lastMotionAt: number | null; lastSnapshotAt: number | null; lastVideoAt: number | null } {
    return {
      recording: this.recording,
      lastMotionAt: this.lastMotionAt,
      lastSnapshotAt: this.lastSnapshotAt,
      lastVideoAt: this.lastVideoAt,
    };
  }

  private track(task: Promise<void>): void {
    this.tasks.add(task);
    void task.finally(() => this.tasks.delete(task));
  }

  private caption(startedAt: number): string {
    const stamp = DateTime.fromMillis(startedAt).toFormat("yyyy-LL-dd HH:mm:ss");
    return `${this.camera.name} - motion at ${stamp}`;
  }

  private async handlePhoto(): Promise<void> {
    if (this.photoBusy) return;
    this.photoBusy = true;
    const startedAt = Date.now();
    const paused = isNotificationPaused(this.camera);
    try {
      const image = await this.deps.captureSnapshot(
        this.camera,
        this.config.snapshotTimeoutSeconds * 1000,
        this.abortController.signal,
      );
      this.lastSnapshotAt = startedAt;
      if (this.keepLocal(paused)) {
        const file = mediaFile(this.config.dataDir, "snapshots", this.camera, startedAt, "jpg");
        await saveSnapshot(file, image);
        log(`${this.camera.name}: snapshot saved (${image.length} bytes): ${file}`);
      }
      if (this.telegram && this.config.telegram.photo && !this.stopped && !paused) {
        await this.telegram.sendPhoto(image, this.caption(startedAt));
        log(`${this.camera.name}: snapshot sent to Telegram`);
      }
    } catch (error) {
      if (!this.stopped) logError(`${this.camera.name}: snapshot failed`, error);
    } finally {
      this.photoBusy = false;
    }
  }

  private async handleVideo(): Promise<void> {
    this.recording = true;
    const startedAt = Date.now();
    const clipPath = mediaFile(this.config.dataDir, "recordings", this.camera, startedAt, "mp4");
    let recorded = false;
    try {
      if (!this.codec) {
        this.codec = await this.deps
          .probeStreamCodec(this.camera.rtspUrl, this.abortController.signal)
          .catch(() => null);
      }
      const bytes = await this.deps.recordClip(
        this.camera,
        clipPath,
        this.config.video.durationSeconds,
        this.codec,
        this.abortController.signal,
      );
      recorded = true;
      this.lastVideoAt = startedAt;
      log(`${this.camera.name}: clip saved (${bytes} bytes): ${clipPath}`);
    } catch (error) {
      if (!this.stopped) logError(`${this.camera.name}: video failed`, error);
    } finally {
      // Release recording lock immediately after capture so new motion isn't blocked by transcode/upload.
      this.recording = false;
    }

    if (!recorded) return;
    await this.deliverClip(clipPath, startedAt);
  }

  private async deliverClip(clipPath: string, startedAt: number): Promise<void> {
    let prepared: string | null = null;
    try {
      if (this.telegram && this.config.telegram.video && !this.stopped && !isNotificationPaused(this.camera)) {
        prepared = await this.deps.prepareForTelegram(
          clipPath,
          this.config.preparedDir,
          this.config.telegram.maxSeconds,
          this.config.telegram.maxBytes,
          this.abortController.signal,
        );
        await this.telegram.sendVideo(prepared, this.caption(startedAt));
        log(`${this.camera.name}: clip sent to Telegram`);
      }
    } catch (error) {
      if (!this.stopped) logError(`${this.camera.name}: video delivery failed`, error);
    } finally {
      if (prepared && prepared !== clipPath) {
        await unlink(prepared).catch(() => undefined);
      }
      if (!this.config.local.keepFiles) {
        await unlink(clipPath).catch(() => undefined);
      }
    }
  }
}
