import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadConfig, validateCamera } from "../dist/config.js";
import { SettingsStore } from "../dist/settings.js";

const baseEnv = {
  CAMERA_1_HOST: "192.168.1.15",
  CAMERA_1_PORT: "80",
  CAMERA_1_USERNAME: "admin",
  CAMERA_1_PASSWORD: "code",
  CAMERA_1_RTSP_URL: "rtsp://admin:code@192.168.1.15:554/h264/ch1/main/av_stream",
  TELEGRAM_ENABLED: "false",
  WEB_PASSWORD: "secret",
};

test("validateCamera accepts valid input", () => {
  const camera = validateCamera({
    name: "Front",
    host: "192.168.1.20",
    port: 80,
    username: "admin",
    password: "pw",
    rtspUrl: "rtsp://admin:pw@192.168.1.20:554/h264/ch1/main/av_stream",
  });
  assert.equal(camera.name, "Front");
  assert.equal(camera.host, "192.168.1.20");
  assert.ok(camera.id);
});

test("validateCamera rejects host mismatch", () => {
  assert.throws(
    () =>
      validateCamera({
        host: "192.168.1.20",
        port: 80,
        username: "admin",
        password: "pw",
        rtspUrl: "rtsp://admin:pw@192.168.1.99:554/stream",
      }),
    /match/,
  );
});

test("validateCamera rejects unsafe camera id", () => {
  assert.throws(
    () =>
      validateCamera({
        id: "../../etc",
        host: "192.168.1.20",
        port: 80,
        username: "admin",
        password: "pw",
        rtspUrl: "rtsp://admin:pw@192.168.1.20:554/stream",
      }),
    /id/,
  );
});

test("validateCamera keeps previous password when input password is empty", () => {
  const previous = {
    id: "camera-1",
    name: "Old",
    host: "192.168.1.15",
    port: 80,
    username: "admin",
    password: "oldpw",
    rtspUrl: "rtsp://admin:oldpw@192.168.1.15:554/stream",
  };
  const camera = validateCamera(
    { name: "New", host: "192.168.1.15", port: 80, username: "admin", password: "", rtspUrl: "rtsp://admin:oldpw@192.168.1.15:554/stream" },
    previous,
  );
  assert.equal(camera.id, "camera-1");
  assert.equal(camera.password, "oldpw");
  assert.equal(camera.name, "New");
});

test("validateCamera keeps previous password and RTSP URL when inputs are empty", () => {
  const previous = {
    id: "camera-1",
    name: "Old",
    host: "192.168.1.15",
    port: 80,
    username: "admin",
    password: "oldpw",
    rtspUrl: "rtsp://admin:oldpw@192.168.1.15:554/stream",
  };
  const camera = validateCamera(
    { name: "New", host: "192.168.1.15", port: 80, username: "admin", password: "", rtspUrl: "" },
    previous,
  );
  assert.equal(camera.rtspUrl, previous.rtspUrl);
});

test("validateCamera requires RTSP URL for a new camera", () => {
  assert.throws(
    () => validateCamera({ name: "New", host: "192.168.1.15", port: 80, username: "admin", password: "pw", rtspUrl: "" }),
    /rtspUrl/,
  );
});

test("loadConfig reads web settings and requires password when web enabled", () => {
  assert.throws(() => loadConfig({ ...baseEnv, WEB_PASSWORD: undefined }), /WEB_PASSWORD/);
  const ok = loadConfig(baseEnv);
  assert.equal(ok.web.enabled, true);
  assert.equal(ok.web.host, "0.0.0.0");
  assert.equal(ok.web.port, 8080);
  assert.equal(ok.web.password, "secret");
});

test("SettingsStore.load returns defaults when file is missing", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rtsp-settings-"));
  const store = new SettingsStore(path.join(dir, "settings.json"), {
    cameras: [],
    retentionDays: 3,
    maxStorageGb: 0,
    videoDurationSeconds: 5,
  });
  const loaded = await store.load();
  assert.deepEqual(loaded.cameras, []);
  assert.equal(loaded.retentionDays, 3);
});

test("SettingsStore.load keeps defaults on invalid JSON", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rtsp-settings-"));
  const file = path.join(dir, "settings.json");
  await writeFile(file, "{not json");
  const store = new SettingsStore(file, {
    cameras: [],
    retentionDays: 3,
    maxStorageGb: 0,
    videoDurationSeconds: 5,
  });
  const loaded = await store.load();
  assert.equal(loaded.retentionDays, 3);
});

test("SettingsStore.update merges patch and writes file", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rtsp-settings-"));
  const file = path.join(dir, "settings.json");
  const store = new SettingsStore(file, {
    cameras: [],
    retentionDays: 3,
    maxStorageGb: 0,
    videoDurationSeconds: 5,
  });
  await store.load();
  const updated = await store.update({ retentionDays: 7, maxStorageGb: 2 });
  assert.equal(updated.retentionDays, 7);
  assert.equal(updated.maxStorageGb, 2);
  assert.equal(updated.videoDurationSeconds, 5);
  const onDisk = JSON.parse(await readFile(file, "utf8"));
  assert.equal(onDisk.retentionDays, 7);
  assert.equal(onDisk.telegram, undefined);
});
