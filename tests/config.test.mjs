import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig, maskRtspUrl, maskSecret, validateCamera } from "../dist/config.js";

const baseEnv = {
  CAMERA_1_HOST: "192.168.1.15",
  CAMERA_1_PORT: "80",
  CAMERA_1_USERNAME: "admin",
  CAMERA_1_PASSWORD: "code",
  CAMERA_1_RTSP_URL: "rtsp://admin:code@192.168.1.15:554/h264/ch1/main/av_stream",
  TELEGRAM_ENABLED: "false",
  WEB_PASSWORD: "secret",
};

test("loads one camera with defaults", () => {
  const config = loadConfig(baseEnv);
  assert.equal(config.cameras.length, 1);
  assert.equal(config.cameras[0].name, "Camera 1");
  assert.equal(config.video.enabled, true);
  assert.equal(config.video.durationSeconds, 10);
  assert.equal(config.telegram.enabled, false);
  assert.equal(config.local.keepFiles, true);
});

test("loads multiple cameras", () => {
  const config = loadConfig({
    ...baseEnv,
    CAMERA_COUNT: "2",
    CAMERA_2_HOST: "192.168.1.218",
    CAMERA_2_USERNAME: "admin",
    CAMERA_2_PASSWORD: "code2",
    CAMERA_2_RTSP_URL: "rtsp://admin:code2@192.168.1.218:554/h264/ch1/main/av_stream",
    CAMERA_2_NAME: "Second",
  });
  assert.equal(config.cameras.length, 2);
  assert.equal(config.cameras[1].name, "Second");
  assert.equal(config.cameras[1].port, 80);
});

test("allows zero env cameras for UI-managed setup", () => {
  const config = loadConfig({ CAMERA_COUNT: "0", TELEGRAM_ENABLED: "false", WEB_PASSWORD: "secret" });
  assert.equal(config.cameras.length, 0);
  assert.equal(config.web.enabled, true);
});

test("rejects RTSP URL host mismatch", () => {
  assert.throws(
    () => loadConfig({ ...baseEnv, CAMERA_1_RTSP_URL: "rtsp://admin:code@192.168.1.99:554/stream" }),
    /must match CAMERA_1_HOST/,
  );
});

test("requires Telegram credentials when Telegram is enabled", () => {
  assert.throws(
    () => loadConfig({ ...baseEnv, TELEGRAM_ENABLED: "true" }),
    /Missing TELEGRAM_BOT_TOKEN/,
  );
});

test("maskSecret keeps only the last four characters", () => {
  assert.equal(maskSecret("S3CRET"), "****CRET");
  assert.equal(maskSecret("123456:ABCD"), "****ABCD");
  assert.equal(maskSecret("1234"), "****");
  assert.equal(maskSecret("abc"), "****");
  assert.equal(maskSecret(""), "");
});

test("maskRtspUrl keeps only the last four password characters", () => {
  assert.equal(
    maskRtspUrl("rtsp://admin:S3CRET@192.168.1.15:554/h264/ch1/main/av_stream"),
    "rtsp://admin:****CRET@192.168.1.15:554/h264/ch1/main/av_stream",
  );
  assert.equal(maskRtspUrl("rtsp://192.168.1.15:554/live"), "rtsp://192.168.1.15:554/live");
});

test("validateCamera parses and validates the notification schedule", () => {
  const base = {
    name: "Cam",
    host: "192.168.1.15",
    port: 80,
    username: "admin",
    password: "code",
    rtspUrl: "rtsp://admin:code@192.168.1.15:554/stream",
  };
  const defaults = validateCamera(base);
  assert.equal(defaults.notificationsPaused, false);
  assert.equal(defaults.recordWhilePaused, true);
  assert.deepEqual(defaults.notifySchedule, { enabled: false, days: [1, 2, 3, 4, 5, 6, 7], start: "08:00", end: "22:00" });

  const camera = validateCamera({
    ...base,
    notificationsPaused: true,
    recordWhilePaused: false,
    notifySchedule: { enabled: true, days: [1, 3, 5], start: "22:00", end: "06:00" },
  });
  assert.equal(camera.notificationsPaused, true);
  assert.equal(camera.recordWhilePaused, false);
  assert.deepEqual(camera.notifySchedule, { enabled: true, days: [1, 3, 5], start: "22:00", end: "06:00" });

  assert.throws(
    () => validateCamera({ ...base, notifySchedule: { enabled: true, days: [], start: "22:00", end: "06:00" } }),
    /at least one day/,
  );
  assert.throws(
    () => validateCamera({ ...base, notifySchedule: { enabled: true, days: [8], start: "22:00", end: "06:00" } }),
    /integers 1-7/,
  );
  assert.throws(
    () => validateCamera({ ...base, notifySchedule: { enabled: true, days: [1], start: "25:00", end: "06:00" } }),
    /HH:MM/,
  );
  assert.throws(
    () => validateCamera({ ...base, notifySchedule: { enabled: true, days: [1], start: "22:00", end: "22:00" } }),
    /must differ/,
  );
});

test("rejects invalid booleans", () => {
  assert.throws(
    () => loadConfig({ ...baseEnv, VIDEO_ENABLED: "yes" }),
    /VIDEO_ENABLED must be true or false/,
  );
});
