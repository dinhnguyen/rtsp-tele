import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createWebServer } from "../dist/web.js";
import { SettingsStore } from "../dist/settings.js";

const camera = {
  id: "camera-1",
  name: "Front",
  host: "192.168.1.15",
  port: 80,
  username: "admin",
  password: "code",
  rtspUrl: "rtsp://admin:code@192.168.1.15:554/stream",
};

async function setup() {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "rtsp-web-"));
  await mkdir(path.join(dataDir, "recordings/2026-12-01/camera-1"), { recursive: true });
  await writeFile(path.join(dataDir, "recordings/2026-12-01/camera-1/a.mp4"), Buffer.from("0123456789"));
  const config = {
    cameras: [camera],
    web: { enabled: true, host: "127.0.0.1", port: 0, password: "secret", sessionSecret: "session-secret" },
    dataDir,
    recordingsDir: path.join(dataDir, "recordings"),
    snapshotsDir: path.join(dataDir, "snapshots"),
    preparedDir: path.join(dataDir, "prepared"),
    telegram: { enabled: false, token: "", chatId: "", photo: true, video: true, maxBytes: 1, maxSeconds: 1, uploadTimeoutSeconds: 1 },
    video: { enabled: true, durationSeconds: 5 },
    local: { keepFiles: true, retentionDays: 3 },
    cleanupIntervalMinutes: 60,
    reconnectSeconds: 10,
    snapshotTimeoutSeconds: 20,
  };
  const settings = new SettingsStore(path.join(dataDir, "settings.json"), {
    cameras: [camera],
    retentionDays: 3,
    maxStorageGb: 0,
    videoDurationSeconds: 5,
    telegram: config.telegram,
  });
  await settings.load();
  const saved = [];
  const cameras = new Map([[camera.id, camera]]);
  const manager = {
    state: () => [...cameras.values()].map((item) => ({ id: item.id, name: item.name, host: item.host, port: item.port, username: item.username, rtspUrl: "rtsp://***@host/stream", status: "connected", codec: "h264", lastMotionAt: null, lastSnapshotAt: null, lastVideoAt: null, recording: false })),
    add: async (input) => {
      const created = { ...input, id: `camera-${Date.now()}`, password: input.password || "pw" };
      cameras.set(created.id, created);
      saved.push([...cameras.values()]);
      return created;
    },
    update: async (id, input) => {
      if (!cameras.has(id)) throw new Error(`Camera ${id} not found`);
      const updated = { ...cameras.get(id), ...input, password: input.password || cameras.get(id).password };
      cameras.set(id, updated);
      saved.push([...cameras.values()]);
      return updated;
    },
    remove: async (id) => {
      if (!cameras.has(id)) throw new Error(`Camera ${id} not found`);
      cameras.delete(id);
      saved.push([...cameras.values()]);
    },
    setPaused: async (id, paused) => {
      if (!cameras.has(id)) throw new Error(`Camera ${id} not found`);
      const updated = { ...cameras.get(id), notificationsPaused: paused };
      cameras.set(id, updated);
      return updated;
    },
  };
  let cleanups = 0;
  const cleanup = async () => {
    cleanups += 1;
    await settings.update({ ...settings.get(), retentionDays: settings.get().retentionDays });
  };
  const appliedTelegram = [];
  const applyTelegram = (telegram) => {
    appliedTelegram.push(telegram);
  };
  const server = createWebServer({ config, manager, settings, cleanup, applyTelegram });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  return { server, base, dataDir, settings, saved, appliedTelegram, cleanups: () => cleanups, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function login(base) {
  const response = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "secret" }),
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie").split(";")[0];
  return cookie;
}

test("login rejects wrong password, rate limits after 5 failures, accepts correct", async () => {
  const ctx = await setup();
  try {
    for (let i = 0; i < 5; i++) {
      const bad = await fetch(`${ctx.base}/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "nope" }) });
      assert.equal(bad.status, 401);
    }
    const blocked = await fetch(`${ctx.base}/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: "secret" }) });
    assert.equal(blocked.status, 429);
  } finally {
    await ctx.close();
  }
});

test("login with correct password sets cookie and authorizes API", async () => {
  const ctx = await setup();
  try {
    const unauth = await fetch(`${ctx.base}/api/state`);
    assert.equal(unauth.status, 401);
    const cookie = await login(ctx.base);
    const state = await fetch(`${ctx.base}/api/state`, { headers: { Cookie: cookie } });
    assert.equal(state.status, 200);
    const body = await state.json();
    assert.equal(body.settings.retentionDays, 3);
    assert.equal(body.cameras.length, 1);
    assert.equal(body.cameras[0].password, undefined);
  } finally {
    await ctx.close();
  }
});

test("camera CRUD over API", async () => {
  const ctx = await setup();
  try {
    const cookie = await login(ctx.base);
    const headers = { Cookie: cookie, "Content-Type": "application/json" };
    const created = await fetch(`${ctx.base}/api/cameras`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "New", host: "192.168.1.30", port: 80, username: "admin", password: "pw", rtspUrl: "rtsp://admin:pw@192.168.1.30:554/stream" }),
    });
    assert.equal(created.status, 201);
    const createdBody = await created.json();
    assert.equal(createdBody.password, undefined);
    assert.equal(createdBody.passwordHint, "****");
    const updated = await fetch(`${ctx.base}/api/cameras/${createdBody.id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ name: "Newer", host: "192.168.1.30", port: 80, username: "admin", password: "", rtspUrl: "rtsp://admin:pw@192.168.1.30:554/stream" }),
    });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).name, "Newer");
    const removed = await fetch(`${ctx.base}/api/cameras/${createdBody.id}`, { method: "DELETE", headers: { Cookie: cookie } });
    assert.equal(removed.status, 204);
  } finally {
    await ctx.close();
  }
});

test("POST camera pause toggles notifications", async () => {
  const ctx = await setup();
  try {
    const cookie = await login(ctx.base);
    const headers = { Cookie: cookie, "Content-Type": "application/json" };
    const paused = await fetch(`${ctx.base}/api/cameras/camera-1/pause`, {
      method: "POST",
      headers,
      body: JSON.stringify({ paused: true }),
    });
    assert.equal(paused.status, 200);
    assert.equal((await paused.json()).notificationsPaused, true);

    const invalid = await fetch(`${ctx.base}/api/cameras/camera-1/pause`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(invalid.status, 400);

    const missing = await fetch(`${ctx.base}/api/cameras/missing/pause`, {
      method: "POST",
      headers,
      body: JSON.stringify({ paused: true }),
    });
    assert.equal(missing.status, 404);
  } finally {
    await ctx.close();
  }
});

test("PUT settings updates retention and runs cleanup", async () => {
  const ctx = await setup();
  try {
    const cookie = await login(ctx.base);
    const response = await fetch(`${ctx.base}/api/settings`, {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ retentionDays: 7, maxStorageGb: 2, videoDurationSeconds: 8 }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.retentionDays, 7);
    assert.equal(body.maxStorageGb, 2);
    assert.equal(body.videoDurationSeconds, 8);
    assert.equal(ctx.cleanups(), 1);
  } finally {
    await ctx.close();
  }
});

test("GET media lists files and blocks traversal", async () => {
  const ctx = await setup();
  try {
    const cookie = await login(ctx.base);
    const list = await fetch(`${ctx.base}/api/media`, { headers: { Cookie: cookie } });
    assert.equal(list.status, 200);
    const items = await list.json();
    assert.equal(items.length, 1);
    assert.equal(items[0].name, "a.mp4");

    const traversal = await fetch(`${ctx.base}/media/..%2F..%2Fetc%2Fpasswd`, { headers: { Cookie: cookie } });
    assert.ok(traversal.status === 400 || traversal.status === 404);

    const file = await fetch(`${ctx.base}/media/recordings/2026-12-01/camera-1/a.mp4`, { headers: { Cookie: cookie, Range: "bytes=2-5" } });
    assert.equal(file.status, 206);
    assert.equal(await file.text(), "2345");
  } finally {
    await ctx.close();
  }
});

test("static index is served", async () => {
  const ctx = await setup();
  try {
    const response = await fetch(`${ctx.base}/`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<html/i);
  } finally {
    await ctx.close();
  }
});

test("Telegram settings API saves, applies, keeps token, and hides it from state", async () => {
  const ctx = await setup();
  try {
    const cookie = await login(ctx.base);
    const headers = { Cookie: cookie, "Content-Type": "application/json" };

    const missing = await fetch(`${ctx.base}/api/telegram`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabled: true, photo: true, video: false, chatId: "" }),
    });
    assert.equal(missing.status, 400);

    const saved = await fetch(`${ctx.base}/api/telegram`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabled: true, photo: true, video: false, chatId: "123", token: "123456:ABCD" }),
    });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json();
    assert.equal(savedBody.hasToken, true);
    assert.equal(savedBody.token, undefined);
    assert.equal(savedBody.tokenHint, "****ABCD");
    assert.equal(savedBody.monthlyTopics, false);
    assert.equal(savedBody.topicRetentionMonths, 2);
    assert.equal(ctx.settings.get().telegram.token, "123456:ABCD");
    assert.equal(ctx.settings.get().telegram.video, false);
    assert.equal(ctx.appliedTelegram.length, 1);
    assert.equal(ctx.appliedTelegram[0].token, "123456:ABCD");

    const updated = await fetch(`${ctx.base}/api/telegram`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabled: true, photo: true, video: true, chatId: "456", monthlyTopics: true, topicRetentionMonths: 6 }),
    });
    assert.equal(updated.status, 200);
    assert.equal(ctx.settings.get().telegram.token, "123456:ABCD");
    assert.equal(ctx.settings.get().telegram.chatId, "456");
    assert.equal(ctx.settings.get().telegram.video, true);
    assert.equal(ctx.settings.get().telegram.monthlyTopics, true);
    assert.equal(ctx.settings.get().telegram.topicRetentionMonths, 6);
    assert.equal(ctx.appliedTelegram.length, 2);

    const state = await fetch(`${ctx.base}/api/state`, { headers: { Cookie: cookie } });
    const stateBody = await state.json();
    assert.equal(stateBody.telegram.enabled, true);
    assert.equal(stateBody.telegram.chatId, "456");
    assert.equal(stateBody.telegram.hasToken, true);
    assert.equal(stateBody.telegram.tokenHint, "****ABCD");
    assert.equal(stateBody.telegram.monthlyTopics, true);
    assert.equal(stateBody.telegram.topicRetentionMonths, 6);
    assert.equal(stateBody.telegram.token, undefined);
  } finally {
    await ctx.close();
  }
});

test("Telegram test endpoint validates missing token and chat ID", async () => {
  const ctx = await setup();
  try {
    const cookie = await login(ctx.base);
    const response = await fetch(`${ctx.base}/api/telegram/test`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 400);
  } finally {
    await ctx.close();
  }
});

test("logs API reads, toggles and clears web log buffer", async () => {
  const ctx = await setup();
  try {
    const unauth = await fetch(`${ctx.base}/api/logs`);
    assert.equal(unauth.status, 401);
    const cookie = await login(ctx.base);
    const headers = { Cookie: cookie, "Content-Type": "application/json" };

    const toggledOff = await fetch(`${ctx.base}/api/logs`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(toggledOff.status, 200);
    assert.equal((await toggledOff.json()).enabled, false);

    const toggledOn = await fetch(`${ctx.base}/api/logs`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(toggledOn.status, 200);
    assert.equal((await toggledOn.json()).enabled, true);

    const cleared = await fetch(`${ctx.base}/api/logs`, { method: "DELETE", headers: { Cookie: cookie } });
    assert.equal(cleared.status, 204);

    const after = await fetch(`${ctx.base}/api/logs`, { headers: { Cookie: cookie } });
    assert.equal(after.status, 200);
    const body = await after.json();
    assert.equal(body.enabled, true);
    assert.deepEqual(body.logs, []);
  } finally {
    await ctx.close();
  }
});
