import { mkdir } from "node:fs/promises";
import path from "node:path";
import { CameraManager } from "./cameras.js";
import type { AppConfig } from "./config.js";
import { loadConfig } from "./config.js";
import { log, logError } from "./logger.js";
import { SettingsStore, type TelegramSettings } from "./settings.js";
import { cleanupMedia } from "./storage.js";
import { TelegramClient } from "./telegram.js";
import { TelegramTopicStore } from "./telegram-topics.js";
import { createWebServer } from "./web.js";

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  await mkdir(config.dataDir, { recursive: true });
  await mkdir(config.recordingsDir, { recursive: true });
  await mkdir(config.snapshotsDir, { recursive: true });
  await mkdir(config.preparedDir, { recursive: true });

  const settings = new SettingsStore(path.join(config.dataDir, "settings.json"), {
    cameras: config.cameras,
    retentionDays: config.local.retentionDays,
    maxStorageGb: config.local.maxStorageGb,
    videoDurationSeconds: config.video.durationSeconds,
    telegram: {
      enabled: config.telegram.enabled,
      token: config.telegram.token,
      chatId: config.telegram.chatId,
      photo: config.telegram.photo,
      video: config.telegram.video,
      monthlyTopics: config.telegram.monthlyTopics,
      topicRetentionMonths: config.telegram.topicRetentionMonths,
    },
  });
  const stored = await settings.load();
  const initialTg = stored.telegram ?? config.telegram;

  const runtimeConfig: AppConfig = {
    ...config,
    cameras: stored.cameras,
    video: { ...config.video, durationSeconds: stored.videoDurationSeconds },
    local: { ...config.local, retentionDays: stored.retentionDays, maxStorageGb: stored.maxStorageGb },
    telegram: {
      ...config.telegram,
      enabled: initialTg.enabled,
      token: initialTg.token,
      chatId: initialTg.chatId,
      photo: initialTg.photo,
      video: initialTg.video,
      monthlyTopics: initialTg.monthlyTopics ?? config.telegram.monthlyTopics,
      topicRetentionMonths: initialTg.topicRetentionMonths ?? config.telegram.topicRetentionMonths,
    },
  };

  const cleanup = async (): Promise<void> => {
    const current = settings.get();
    runtimeConfig.video.durationSeconds = current.videoDurationSeconds;
    const maxBytes = Math.round(current.maxStorageGb * 1024 ** 3);
    const removed = await cleanupMedia(config.dataDir, current.retentionDays, maxBytes);
    if (removed > 0) log(`Removed ${removed} expired local files`);
  };

  await cleanup();

  const buildTelegram = (tg: AppConfig["telegram"]): TelegramClient | null => {
    if (!(tg.enabled && (tg.photo || tg.video) && tg.token && tg.chatId)) return null;
    const topics = tg.monthlyTopics
      ? {
          store: new TelegramTopicStore(path.join(config.dataDir, "telegram-topics.json"), tg.chatId),
          retentionMonths: tg.topicRetentionMonths,
        }
      : undefined;
    return new TelegramClient(tg.token, tg.chatId, tg.uploadTimeoutSeconds, topics ? { topics } : {});
  };

  const manager = new CameraManager(runtimeConfig, buildTelegram(runtimeConfig.telegram), {
    saveCameras: async (cameras) => {
      await settings.update({ cameras });
    },
  });
  await manager.startAll();

  const applyTelegram = (tg: TelegramSettings) => {
    runtimeConfig.telegram.enabled = tg.enabled;
    runtimeConfig.telegram.token = tg.token;
    runtimeConfig.telegram.chatId = tg.chatId;
    runtimeConfig.telegram.photo = tg.photo;
    runtimeConfig.telegram.video = tg.video;
    runtimeConfig.telegram.monthlyTopics = tg.monthlyTopics;
    runtimeConfig.telegram.topicRetentionMonths = tg.topicRetentionMonths;
    const nextClient = buildTelegram(runtimeConfig.telegram);
    manager.setTelegram(nextClient);
    log(
      `Telegram updated: enabled=${tg.enabled}, photo=${tg.photo}, video=${tg.video}, ` +
        `monthlyTopics=${tg.monthlyTopics}, topicRetentionMonths=${tg.topicRetentionMonths}`,
    );
  };

  const server = config.web.enabled
    ? createWebServer({ config: runtimeConfig, manager, settings, cleanup, applyTelegram })
    : null;
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.web.port, config.web.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    log(`Web UI listening on http://${config.web.host}:${config.web.port}`);
  } else {
    log("Web UI disabled");
  }

  log(
    `rtsp-tele starting: cameras=${manager.state().length}, telegram=${buildTelegram(runtimeConfig.telegram) ? "on" : "off"}, ` +
      `photo=${runtimeConfig.telegram.photo}, video=${runtimeConfig.video.enabled ? `${runtimeConfig.video.durationSeconds}s` : "off"}`,
  );

  const cleanupTimer = setInterval(() => {
    void cleanup().catch((error) => logError("Cleanup failed", error));
  }, config.cleanupIntervalMinutes * 60_000);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(cleanupTimer);
    log(`${signal}: shutting down`);
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await manager.stopAll();
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

process.on("unhandledRejection", (error) => {
  logError("Unhandled rejection", error);
  process.exitCode = 1;
});

void main().catch((error) => {
  logError("Startup failed", error);
  process.exit(1);
});
