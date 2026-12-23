import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, access, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CameraService } from "../dist/app.js";

function makeConfig(dataDir, overrides = {}) {
  return {
    cameras: [],
    web: { enabled: false, host: "127.0.0.1", port: 8080, password: "", sessionSecret: "" },
    dataDir,
    recordingsDir: path.join(dataDir, "recordings"),
    snapshotsDir: path.join(dataDir, "snapshots"),
    preparedDir: path.join(dataDir, "prepared"),
    telegram: { enabled: true, token: "t", chatId: "c", photo: false, video: true, maxBytes: 1000, maxSeconds: 10, uploadTimeoutSeconds: 5 },
    video: { enabled: true, durationSeconds: 5 },
    local: { keepFiles: true, retentionDays: 3, maxStorageGb: 0 },
    cleanupIntervalMinutes: 60,
    reconnectSeconds: 10,
    snapshotTimeoutSeconds: 5,
    ...overrides,
  };
}

const camera = {
  id: "camera-1",
  name: "Cam",
  host: "192.168.1.15",
  port: 80,
  username: "admin",
  password: "pw",
  rtspUrl: "rtsp://admin:pw@192.168.1.15:554/stream",
};

test("CameraService uses cached codec from setCodec and skips probeStreamCodec on motion", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rtsp-app-"));
  let probed = 0;
  let recordedCodec = null;
  const service = new CameraService(camera, makeConfig(dataDir), null, null, {
    captureSnapshot: async () => Buffer.from("jpg"),
    probeStreamCodec: async () => {
      probed += 1;
      return "hevc";
    },
    recordClip: async (_cam, _out, _dur, codec) => {
      recordedCodec = codec;
      return 123;
    },
    prepareForTelegram: async (p) => p,
  });

  service.setCodec("hevc");
  service.handleMotion(true);
  await service.waitIdle();

  assert.equal(probed, 0);
  assert.equal(recordedCodec, "hevc");
});

test("CameraService cleans up prepared file and clip on Telegram failure when keepFiles is false", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rtsp-app-"));
  let clipFile = "";
  let preparedFile = "";
  const telegram = {
    sendPhoto: async () => undefined,
    sendVideo: async () => {
      throw new Error("upload failed");
    },
  };
  const service = new CameraService(
    camera,
    makeConfig(dataDir, { local: { keepFiles: false, retentionDays: 3, maxStorageGb: 0 } }),
    telegram,
    "h264",
    {
      captureSnapshot: async () => Buffer.from("jpg"),
      probeStreamCodec: async () => "h264",
      recordClip: async (_cam, out) => {
        clipFile = out;
        await import("node:fs/promises").then((fs) => fs.mkdir(path.dirname(out), { recursive: true }));
        await writeFile(out, "video");
        return 5;
      },
      prepareForTelegram: async (_in, preparedDir) => {
        preparedFile = path.join(preparedDir, "temp.tg.mp4");
        await import("node:fs/promises").then((fs) => fs.mkdir(preparedDir, { recursive: true }));
        await writeFile(preparedFile, "tg");
        return preparedFile;
      },
    },
  );

  service.handleMotion(true);
  await service.waitIdle();

  await assert.rejects(() => access(preparedFile));
  await assert.rejects(() => access(clipFile));
});

test("CameraService releases recording flag before Telegram upload finishes", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rtsp-app-"));
  let recordingDuringUpload = null;
  const telegram = {
    sendPhoto: async () => undefined,
    sendVideo: async () => {
      recordingDuringUpload = service.getState().recording;
    },
  };
  const service = new CameraService(camera, makeConfig(dataDir), telegram, "h264", {
    captureSnapshot: async () => Buffer.from("jpg"),
    probeStreamCodec: async () => "h264",
    recordClip: async () => 5,
    prepareForTelegram: async (p) => p,
  });

  service.handleMotion(true);
  await service.waitIdle();

  assert.equal(recordingDuringUpload, false);
});

test("CameraService skips Telegram sends when notifications are paused", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rtsp-app-"));
  let snapshots = 0;
  let clips = 0;
  let photos = 0;
  let videos = 0;
  const telegram = {
    sendPhoto: async () => {
      photos += 1;
    },
    sendVideo: async () => {
      videos += 1;
    },
  };
  const service = new CameraService(
    { ...camera, notificationsPaused: true },
    makeConfig(dataDir),
    telegram,
    "h264",
    {
      captureSnapshot: async () => {
        snapshots += 1;
        return Buffer.from("jpg");
      },
      probeStreamCodec: async () => "h264",
      recordClip: async () => {
        clips += 1;
        return 5;
      },
      prepareForTelegram: async (p) => p,
    },
  );

  service.handleMotion(true);
  await service.waitIdle();

  assert.equal(snapshots, 1);
  assert.equal(clips, 1);
  assert.equal(photos, 0);
  assert.equal(videos, 0);
});

test("CameraService skips capture when paused and recordWhilePaused is false", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rtsp-app-"));
  let snapshots = 0;
  let clips = 0;
  const telegram = { sendPhoto: async () => undefined, sendVideo: async () => undefined };
  const service = new CameraService(
    { ...camera, notificationsPaused: true, recordWhilePaused: false },
    makeConfig(dataDir),
    telegram,
    "h264",
    {
      captureSnapshot: async () => {
        snapshots += 1;
        return Buffer.from("jpg");
      },
      probeStreamCodec: async () => "h264",
      recordClip: async () => {
        clips += 1;
        return 5;
      },
      prepareForTelegram: async (p) => p,
    },
  );

  service.handleMotion(true);
  await service.waitIdle();

  assert.equal(snapshots, 0);
  assert.equal(clips, 0);
});

test("CameraService skips capture entirely when paused and keepFiles is false", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rtsp-app-"));
  let snapshots = 0;
  let clips = 0;
  const telegram = { sendPhoto: async () => undefined, sendVideo: async () => undefined };
  const service = new CameraService(
    { ...camera, notificationsPaused: true },
    makeConfig(dataDir, { local: { keepFiles: false, retentionDays: 3, maxStorageGb: 0 } }),
    telegram,
    "h264",
    {
      captureSnapshot: async () => {
        snapshots += 1;
        return Buffer.from("jpg");
      },
      probeStreamCodec: async () => "h264",
      recordClip: async () => {
        clips += 1;
        return 5;
      },
      prepareForTelegram: async (p) => p,
    },
  );

  service.handleMotion(true);
  await service.waitIdle();

  assert.equal(snapshots, 0);
  assert.equal(clips, 0);
});

test("CameraService resetMotion allows next MOTION START after reconnect", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rtsp-app-"));
  let records = 0;
  const service = new CameraService(camera, makeConfig(dataDir), null, "h264", {
    captureSnapshot: async () => Buffer.from("jpg"),
    probeStreamCodec: async () => "h264",
    recordClip: async () => {
      records += 1;
      return 5;
    },
    prepareForTelegram: async (p) => p,
  });

  service.handleMotion(true);
  await service.waitIdle();
  service.handleMotion(true);
  await service.waitIdle();
  assert.equal(records, 1);

  service.resetMotion();
  service.handleMotion(true);
  await service.waitIdle();
  assert.equal(records, 2);
});
