import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { DateTime } from "luxon";
import type { CameraConfig } from "./config.js";

export type MediaItem = {
  path: string;
  relativePath: string;
  type: "recordings" | "snapshots";
  cameraId: string;
  date: string;
  name: string;
  size: number;
  mtimeMs: number;
  url: string;
};

export function mediaFile(
  dataDir: string,
  kind: "recordings" | "snapshots",
  camera: CameraConfig,
  startedAt: number,
  extension: string,
): string {
  const stamp = DateTime.fromMillis(startedAt);
  const dateDir = stamp.toFormat("yyyy-LL-dd");
  const fileName = `${stamp.toFormat("yyyy-LL-dd'T'HH-mm-ss")}-${randomUUID().slice(0, 8)}.${extension}`;
  return path.join(dataDir, kind, dateDir, camera.id, fileName);
}

export async function saveSnapshot(filePath: string, image: Buffer): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const partial = `${filePath}.part`;
  await writeFile(partial, image);
  await rename(partial, filePath);
}

async function walkFiles(dir: string, visit: (fullPath: string, info: { size: number; mtimeMs: number }) => Promise<void>): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(fullPath, visit);
      continue;
    }
    if (!entry.isFile()) continue;
    const info = await stat(fullPath).catch(() => null);
    if (info) await visit(fullPath, info);
  }
}

async function removeOldFiles(dir: string, cutoffMs: number): Promise<number> {
  let removed = 0;
  await walkFiles(dir, async (fullPath, info) => {
    if (fullPath.endsWith(".part")) return;
    if (info.mtimeMs < cutoffMs) {
      await unlink(fullPath).catch(() => undefined);
      removed += 1;
    }
  });
  return removed;
}

async function trimToSize(dataDir: string, maxBytes: number): Promise<number> {
  const files: Array<{ path: string; size: number; mtimeMs: number }> = [];
  let total = 0;
  for (const kind of ["recordings", "snapshots", "prepared"]) {
    await walkFiles(path.join(dataDir, kind), async (fullPath, info) => {
      if (fullPath.endsWith(".part") || fullPath.endsWith(".tmp")) return;
      files.push({ path: fullPath, size: info.size, mtimeMs: info.mtimeMs });
      total += info.size;
    });
  }
  if (total <= maxBytes) return 0;
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let removed = 0;
  for (const file of files) {
    if (total <= maxBytes) break;
    await unlink(file.path).catch(() => undefined);
    total -= file.size;
    removed += 1;
  }
  return removed;
}

async function pruneEmptyDirs(dir: string, isRoot = true): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) return;
  for (const entry of entries) {
    if (entry.isDirectory()) {
      await pruneEmptyDirs(path.join(dir, entry.name), false);
    }
  }
  if (!isRoot) {
    const remaining = await readdir(dir).catch(() => null);
    if (remaining && remaining.length === 0) {
      await rmdir(dir).catch(() => undefined);
    }
  }
}

export async function cleanupMedia(dataDir: string, retentionDays: number, maxBytes = 0): Promise<number> {
  let removed = 0;
  if (retentionDays > 0) {
    const cutoffMs = DateTime.now().minus({ days: retentionDays }).toMillis();
    for (const kind of ["recordings", "snapshots", "prepared"]) {
      removed += await removeOldFiles(path.join(dataDir, kind), cutoffMs);
    }
  }
  if (maxBytes > 0) {
    removed += await trimToSize(dataDir, maxBytes);
  }
  if (removed > 0) {
    for (const kind of ["recordings", "snapshots"]) {
      await pruneEmptyDirs(path.join(dataDir, kind), true);
    }
  }
  return removed;
}

export async function storageUsage(dataDir: string): Promise<{ usedBytes: number; files: number }> {
  let usedBytes = 0;
  let files = 0;
  for (const kind of ["recordings", "snapshots", "prepared"]) {
    await walkFiles(path.join(dataDir, kind), async (_fullPath, info) => {
      usedBytes += info.size;
      files += 1;
    });
  }
  return { usedBytes, files };
}

export async function listMedia(
  dataDir: string,
  filter?: { cameraId?: string; date?: string; type?: "recordings" | "snapshots" },
): Promise<MediaItem[]> {
  const items: MediaItem[] = [];
  const kind = filter?.type ?? "recordings";
  const types: Array<"recordings" | "snapshots"> = filter?.type ? [kind] : ["recordings", "snapshots"];
  for (const type of types) {
    const root = path.join(dataDir, type);
    const dates = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const dateEntry of dates) {
      if (!dateEntry.isDirectory()) continue;
      if (filter?.date && dateEntry.name !== filter.date) continue;
      const dateDir = path.join(root, dateEntry.name);
      const cameras = await readdir(dateDir, { withFileTypes: true }).catch(() => []);
      for (const cameraEntry of cameras) {
        if (!cameraEntry.isDirectory()) continue;
        if (filter?.cameraId && cameraEntry.name !== filter.cameraId) continue;
        const cameraDir = path.join(dateDir, cameraEntry.name);
        const files = await readdir(cameraDir, { withFileTypes: true }).catch(() => []);
        for (const fileEntry of files) {
          if (!fileEntry.isFile() || fileEntry.name.endsWith(".part")) continue;
          const fullPath = path.join(cameraDir, fileEntry.name);
          const info = await stat(fullPath).catch(() => null);
          if (!info) continue;
          const relativePath = path.relative(dataDir, fullPath).split(path.sep).join("/");
          items.push({
            path: fullPath,
            relativePath,
            type,
            cameraId: cameraEntry.name,
            date: dateEntry.name,
            name: fileEntry.name,
            size: info.size,
            mtimeMs: info.mtimeMs,
            url: `/media/${relativePath}`,
          });
        }
      }
    }
  }
  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return items;
}

export function resolveMediaPath(dataDir: string, relativePath: string): string | null {
  if (!relativePath || relativePath.startsWith("/") || relativePath.includes("\0")) return null;
  const normalized = relativePath.replace(/\\/g, "/");
  if (normalized.split("/").includes("..")) return null;
  const resolved = path.resolve(dataDir, normalized);
  for (const root of ["recordings", "snapshots"]) {
    const rootPath = path.resolve(dataDir, root);
    const rel = path.relative(rootPath, resolved);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return resolved;
    }
  }
  return null;
}
