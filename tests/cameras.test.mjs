import test from "node:test";
import assert from "node:assert/strict";
import { CameraManager } from "../dist/cameras.js";

function makeConfig(cameras = []) {
  return {
    cameras,
    web: { enabled: false, host: "0.0.0.0", port: 8080, password: "", sessionSecret: "" },
    dataDir: "/tmp/rtsp-cm-test",
    recordingsDir: "/tmp/rtsp-cm-test/recordings",
    snapshotsDir: "/tmp/rtsp-cm-test/snapshots",
    preparedDir: "/tmp/rtsp-cm-test/prepared",
    telegram: { enabled: false, token: "", chatId: "", photo: true, video: true, maxBytes: 1, maxSeconds: 1, uploadTimeoutSeconds: 1 },
    video: { enabled: true, durationSeconds: 5 },
    local: { keepFiles: true, retentionDays: 3 },
    cleanupIntervalMinutes: 60,
    reconnectSeconds: 10,
    snapshotTimeoutSeconds: 20,
  };
}

const baseCamera = {
  id: "camera-1",
  name: "Cam",
  host: "192.168.1.15",
  port: 80,
  username: "admin",
  password: "code",
  rtspUrl: "rtsp://admin:code@192.168.1.15:554/stream",
};

function makeManager(initialCameras = []) {
  const saved = [];
  const manager = new CameraManager(makeConfig(initialCameras), null, {
    saveCameras: async (cameras) => { saved.push(cameras); },
    create: () => ({ start() {}, stop() {}, handleMotion() {}, getState: () => ({ recording: false, lastMotionAt: null, lastSnapshotAt: null, lastVideoAt: null }), stopService: async () => {}, status: () => "connecting", codec: () => null }),
  });
  return { manager, saved };
}

async function startedManager(initialCameras = []) {
  const result = makeManager(initialCameras);
  await result.manager.startAll();
  return result;
}

test("add adds a camera and state includes expected fields without password", async () => {
  const { manager, saved } = makeManager();
  const camera = await manager.add({ name: "Front", host: "192.168.1.20", port: 80, username: "admin", password: "pw", rtspUrl: "rtsp://admin:pw@192.168.1.20:554/stream" });
  assert.equal(camera.name, "Front");
  assert.equal(saved.length, 1);
  const state = manager.state();
  assert.equal(state.length, 1);
  assert.equal(state[0].name, "Front");
  assert.equal(state[0].password, undefined);
  assert.equal(state[0].status, "connecting");
});

test("update with empty password keeps previous password", async () => {
  const { manager } = await startedManager([baseCamera]);
  const updated = await manager.update("camera-1", { name: "Renamed", host: "192.168.1.15", port: 80, username: "admin", password: "", rtspUrl: "rtsp://admin:code@192.168.1.15:554/stream" });
  assert.equal(updated.name, "Renamed");
  assert.equal(updated.password, "code");
  assert.equal(manager.state()[0].name, "Renamed");
});

test("setPaused toggles notification pause and saves state", async () => {
  const { manager, saved } = await startedManager([baseCamera]);
  const updated = await manager.setPaused("camera-1", true);
  assert.equal(updated.notificationsPaused, true);
  assert.equal(saved.at(-1)[0].notificationsPaused, true);
  const state = manager.state()[0];
  assert.equal(state.notificationsPaused, true);
  assert.equal(state.notificationsPausedNow, true);
  assert.equal(state.recordWhilePaused, true);
  assert.deepEqual(state.notifySchedule, { enabled: false, days: [1, 2, 3, 4, 5, 6, 7], start: "08:00", end: "22:00" });
  await assert.rejects(() => manager.setPaused("missing", true), /not found/i);
});

test("update/remove unknown id throws", async () => {
  const { manager } = await startedManager([baseCamera]);
  await assert.rejects(() => manager.update("missing", { ...baseCamera }), /not found/i);
  await assert.rejects(() => manager.remove("missing"), /not found/i);
});

test("remove deletes camera from state and saves", async () => {
  const { manager, saved } = await startedManager([baseCamera]);
  await manager.remove("camera-1");
  assert.equal(manager.state().length, 0);
  assert.equal(saved.at(-1).length, 0);
});
