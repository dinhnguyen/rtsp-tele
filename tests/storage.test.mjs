import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cleanupMedia, listMedia, resolveMediaPath, storageUsage } from "../dist/storage.js";

async function makeFile(root, rel, size, ageMs) {
  const full = path.join(root, rel);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, Buffer.alloc(size, 1));
  const time = new Date(Date.now() - ageMs);
  await utimes(full, time, time);
}

test("listMedia filters by camera, date and type", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rtsp-store-"));
  await makeFile(root, "recordings/2026-12-01/camera-1/a.mp4", 10, 0);
  await makeFile(root, "recordings/2026-12-02/camera-2/b.mp4", 20, 0);
  await makeFile(root, "snapshots/2026-12-01/camera-1/c.jpg", 30, 0);
  await makeFile(root, "recordings/2026-12-01/camera-1/a.mp4.part", 5, 0);

  const all = await listMedia(root);
  assert.equal(all.length, 3);
  assert.equal((await listMedia(root, { cameraId: "camera-2" })).length, 1);
  assert.equal((await listMedia(root, { date: "2026-12-01" })).length, 2);
  assert.equal((await listMedia(root, { type: "snapshots" })).length, 1);
  const item = all.find((entry) => entry.name === "c.jpg");
  assert.equal(item.cameraId, "camera-1");
  assert.equal(item.date, "2026-12-01");
  assert.equal(item.size, 30);
  assert.match(item.url, /^\/media\//);
});

test("storageUsage sums files under recordings, snapshots and prepared", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rtsp-store-"));
  await makeFile(root, "recordings/2026-12-01/camera-1/a.mp4", 10, 0);
  await makeFile(root, "snapshots/2026-12-01/camera-1/c.jpg", 30, 0);
  await makeFile(root, "prepared/x.web.mp4", 5, 0);
  const usage = await storageUsage(root);
  assert.equal(usage.usedBytes, 45);
  assert.equal(usage.files, 3);
});

test("cleanupMedia removes old files by age and keeps recent", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rtsp-store-"));
  await makeFile(root, "recordings/2026-11-01/camera-1/old.mp4", 10, 10 * 24 * 3600 * 1000);
  await makeFile(root, "recordings/2026-12-01/camera-1/new.mp4", 10, 0);
  const removed = await cleanupMedia(root, 3, 0);
  assert.equal(removed, 1);
  assert.equal((await listMedia(root)).length, 1);
});

test("cleanupMedia removes oldest files until under size limit and skips .part", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rtsp-store-"));
  await makeFile(root, "recordings/2026-12-01/camera-1/old.mp4", 40, 5000);
  await makeFile(root, "recordings/2026-12-01/camera-1/mid.mp4", 40, 3000);
  await makeFile(root, "recordings/2026-12-01/camera-1/new.mp4", 40, 1000);
  await makeFile(root, "recordings/2026-12-01/camera-1/active.mp4.part", 40, 10_000);
  const removed = await cleanupMedia(root, 0, 70);
  assert.equal(removed, 2);
  const remaining = await listMedia(root);
  assert.deepEqual(remaining.map((entry) => entry.name), ["new.mp4"]);
});

test("resolveMediaPath allows recordings/snapshots and blocks traversal and prepared", () => {
  const root = "/tmp/rtsp-data";
  assert.equal(resolveMediaPath(root, "recordings/2026-12-01/camera-1/a.mp4"), path.join(root, "recordings/2026-12-01/camera-1/a.mp4"));
  assert.equal(resolveMediaPath(root, "snapshots/2026-12-01/camera-1/a.jpg"), path.join(root, "snapshots/2026-12-01/camera-1/a.jpg"));
  assert.equal(resolveMediaPath(root, "prepared/a.web.mp4"), null);
  assert.equal(resolveMediaPath(root, "../secret"), null);
  assert.equal(resolveMediaPath(root, "recordings/../../etc/passwd"), null);
  assert.equal(resolveMediaPath(root, "/etc/passwd"), null);
  assert.equal(resolveMediaPath(root, "recordings/a\0b.mp4"), null);
});
