import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LoginLimiter, parseCookies, safeEqual, signSession, verifySession } from "./auth.js";
import type { CameraState } from "./cameras.js";
import type { AppConfig, CameraConfig } from "./config.js";
import { DEFAULT_NOTIFY_SCHEDULE, maskRtspUrl, maskSecret } from "./config.js";
import { clearLogs, getLogs, isWebLogsEnabled, logError, setWebLogsEnabled } from "./logger.js";
import { transcodeForWeb } from "./media.js";
import type { SettingsStore, StoredSettings, TelegramSettings } from "./settings.js";
import { listMedia, resolveMediaPath, storageUsage } from "./storage.js";
import { TelegramClient } from "./telegram.js";
import { TelegramTopicStore } from "./telegram-topics.js";

const SESSION_COOKIE = "session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 1024 * 1024;
const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");

type WebManager = {
  state(): CameraState[];
  add(input: Record<string, unknown>): Promise<CameraConfig>;
  update(id: string, input: Record<string, unknown>): Promise<CameraConfig>;
  remove(id: string): Promise<void>;
  setPaused?(id: string, paused: boolean): Promise<CameraConfig>;
  snapshot?(id: string): Promise<Buffer>;
};

type WebServerDeps = {
  config: AppConfig;
  manager: WebManager;
  settings: SettingsStore;
  cleanup: () => Promise<void>;
  applyTelegram?: (telegram: TelegramSettings) => void;
};

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  });
  res.end(payload);
}

function sanitizeCamera(camera: CameraConfig): Record<string, unknown> {
  return {
    id: camera.id,
    name: camera.name,
    host: camera.host,
    port: camera.port,
    username: camera.username,
    passwordHint: maskSecret(camera.password),
    rtspUrl: maskRtspUrl(camera.rtspUrl),
    motionSource: camera.motionSource ?? "onvif",
    ...(camera.motionRtspUrl ? { motionRtspUrl: maskRtspUrl(camera.motionRtspUrl) } : {}),
    motionFps: camera.motionFps ?? 3,
    motionThreshold: camera.motionThreshold ?? 0.03,
    motionPixelDelta: camera.motionPixelDelta ?? 25,
    motionDebounceMs: camera.motionDebounceMs ?? 1500,
    notificationsPaused: camera.notificationsPaused ?? false,
    recordWhilePaused: camera.recordWhilePaused ?? true,
    notifySchedule: camera.notifySchedule ?? DEFAULT_NOTIFY_SCHEDULE,
  };
}

function sanitizeTelegram(telegram: TelegramSettings): Record<string, unknown> {
  return {
    enabled: telegram.enabled,
    chatId: telegram.chatId,
    photo: telegram.photo,
    video: telegram.video,
    monthlyTopics: telegram.monthlyTopics ?? false,
    topicRetentionMonths: telegram.topicRetentionMonths ?? 2,
    hasToken: Boolean(telegram.token),
    tokenHint: maskSecret(telegram.token),
  };
}

function sanitizeSettings(settings: StoredSettings): Record<string, number> {
  return {
    retentionDays: settings.retentionDays,
    maxStorageGb: settings.maxStorageGb,
    videoDurationSeconds: settings.videoDurationSeconds,
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "Request body too large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJsonObject(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "JSON body must be an object");
  }
  return parsed as Record<string, unknown>;
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mp4": "video/mp4",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function contentType(filePath: string): string {
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | "invalid" {
  if (!header) return null;
  if (!header.startsWith("bytes=")) return "invalid";
  const spec = header.slice("bytes=".length).split(",")[0]?.trim() ?? "";
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return "invalid";
  const [, startText, endText] = match;
  if (!startText && !endText) return "invalid";
  let start: number;
  let end: number;
  if (!startText) {
    const suffix = Number(endText);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startText);
    end = endText ? Number(endText) : size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) return "invalid";
  return { start, end: Math.min(end, size - 1) };
}

async function serveFile(req: IncomingMessage, res: ServerResponse, filePath: string): Promise<void> {
  const info = await stat(filePath).catch(() => null);
  if (!info || !info.isFile()) {
    sendJson(res, 404, { error: "File not found" });
    return;
  }
  const range = parseRange(req.headers.range, info.size);
  if (range === "invalid") {
    res.writeHead(416, { "Content-Range": `bytes */${info.size}` });
    res.end();
    return;
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? info.size - 1;
  const length = info.size === 0 ? 0 : end - start + 1;
  const headers: Record<string, string | number> = {
    "Content-Type": contentType(filePath),
    "Content-Length": length,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=60",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  };
  if (range) headers["Content-Range"] = `bytes ${start}-${end}/${info.size}`;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === "HEAD" || length === 0) {
    res.end();
    return;
  }
  await new Promise<void>((resolve) => {
    const stream = createReadStream(filePath, { start, end });
    stream.on("error", () => {
      res.destroy();
      resolve();
    });
    stream.on("end", () => resolve());
    stream.pipe(res);
  });
}

function parseNonNegativeInt(value: unknown, field: string, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > max) {
    throw new HttpError(400, `${field} must be an integer from 0 to ${max}`);
  }
  return parsed;
}

export function createWebServer(deps: WebServerDeps): http.Server {
  const { config, manager, settings, cleanup, applyTelegram } = deps;
  const sessionSecret = config.web.sessionSecret || randomBytes(32).toString("hex");
  const limiter = new LoginLimiter();

  const isAuthenticated = (req: IncomingMessage): boolean => {
    const cookies = parseCookies(req.headers.cookie);
    return verifySession(sessionSecret, cookies[SESSION_COOKIE], Date.now());
  };

  const handleApi = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    const method = req.method ?? "GET";
    const pathname = url.pathname;

    if (pathname === "/api/login" && method === "POST") {
      const ip = req.socket.remoteAddress ?? "unknown";
      if (limiter.isBlocked(ip)) {
        sendJson(res, 429, { error: "Too many attempts, try again later" });
        return;
      }
      const body = await readJsonObject(req);
      const password = typeof body.password === "string" ? body.password : "";
      if (!safeEqual(password, config.web.password)) {
        limiter.recordFailure(ip);
        sendJson(res, 401, { error: "Invalid password" });
        return;
      }
      limiter.reset(ip);
      const token = signSession(sessionSecret, Date.now() + SESSION_TTL_MS);
      res.setHeader(
        "Set-Cookie",
        `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
      );
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === "/api/logout" && method === "POST") {
      res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
      res.writeHead(204);
      res.end();
      return;
    }

    if (!isAuthenticated(req)) {
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }

    if (pathname === "/api/state" && method === "GET") {
      const current = settings.get();
      const usage = await storageUsage(config.dataDir);
      sendJson(res, 200, {
        cameras: manager.state(),
        settings: sanitizeSettings(current),
        telegram: sanitizeTelegram(config.telegram),
        storage: {
          usedBytes: usage.usedBytes,
          files: usage.files,
          maxBytes: Math.round(current.maxStorageGb * 1024 ** 3),
        },
      });
      return;
    }

    if (pathname === "/api/cameras" && method === "POST") {
      const body = await readJsonObject(req);
      try {
        const camera = await manager.add(body);
        sendJson(res, 201, sanitizeCamera(camera));
      } catch (error) {
        throw new HttpError(400, (error as Error).message);
      }
      return;
    }

    const snapshotMatch = /^\/api\/cameras\/([^/]+)\/snapshot$/.exec(pathname);
    if (snapshotMatch && method === "GET") {
      const id = decodeURIComponent(snapshotMatch[1]!);
      if (!manager.snapshot) {
        throw new HttpError(501, "Snapshot not available");
      }
      try {
        const image = await manager.snapshot(id);
        res.writeHead(200, {
          "Content-Type": "image/jpeg",
          "Content-Length": image.length,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "DENY",
        });
        res.end(image);
      } catch (error) {
        const message = (error as Error).message;
        throw new HttpError(message.includes("not found") ? 404 : 502, message);
      }
      return;
    }

    const pauseMatch = /^\/api\/cameras\/([^/]+)\/pause$/.exec(pathname);
    if (pauseMatch && method === "POST") {
      const id = decodeURIComponent(pauseMatch[1]!);
      if (!manager.setPaused) throw new HttpError(501, "Pause not available");
      const body = await readJsonObject(req);
      if (typeof body.paused !== "boolean") throw new HttpError(400, "paused must be a boolean");
      try {
        const camera = await manager.setPaused(id, body.paused);
        sendJson(res, 200, sanitizeCamera(camera));
      } catch (error) {
        const message = (error as Error).message;
        throw new HttpError(message.includes("not found") ? 404 : 400, message);
      }
      return;
    }

    const cameraMatch = /^\/api\/cameras\/([^/]+)$/.exec(pathname);
    if (cameraMatch) {
      const id = decodeURIComponent(cameraMatch[1]!);
      try {
        if (method === "PUT") {
          const body = await readJsonObject(req);
          const camera = await manager.update(id, body);
          sendJson(res, 200, sanitizeCamera(camera));
          return;
        }
        if (method === "DELETE") {
          await manager.remove(id);
          res.writeHead(204);
          res.end();
          return;
        }
      } catch (error) {
        const message = (error as Error).message;
        throw new HttpError(message.includes("not found") ? 404 : 400, message);
      }
    }

    if (pathname === "/api/telegram" && method === "PUT") {
      const body = await readJsonObject(req);
      const current = settings.get().telegram ?? {
        enabled: config.telegram.enabled,
        token: config.telegram.token,
        chatId: config.telegram.chatId,
        photo: config.telegram.photo,
        video: config.telegram.video,
        monthlyTopics: config.telegram.monthlyTopics ?? false,
        topicRetentionMonths: config.telegram.topicRetentionMonths ?? 2,
      };
      const enabled = typeof body.enabled === "boolean" ? body.enabled : current.enabled;
      const photo = typeof body.photo === "boolean" ? body.photo : current.photo;
      const video = typeof body.video === "boolean" ? body.video : current.video;
      const monthlyTopics = typeof body.monthlyTopics === "boolean" ? body.monthlyTopics : (current.monthlyTopics ?? false);
      const topicRetentionMonths =
        body.topicRetentionMonths !== undefined
          ? parseNonNegativeInt(body.topicRetentionMonths, "topicRetentionMonths", 120)
          : (current.topicRetentionMonths ?? 2);
      const chatId = typeof body.chatId === "string" ? body.chatId.trim() : current.chatId;
      const tokenInput = typeof body.token === "string" ? body.token.trim() : "";
      const token = tokenInput || current.token;

      if (enabled && (photo || video)) {
        if (!token) throw new HttpError(400, "Bot token is required when Telegram is enabled");
        if (!chatId) throw new HttpError(400, "Chat ID is required when Telegram is enabled");
      }

      const next: TelegramSettings = { enabled, token, chatId, photo, video, monthlyTopics, topicRetentionMonths };
      await settings.update({ telegram: next });
      config.telegram.enabled = next.enabled;
      config.telegram.token = next.token;
      config.telegram.chatId = next.chatId;
      config.telegram.photo = next.photo;
      config.telegram.video = next.video;
      config.telegram.monthlyTopics = next.monthlyTopics;
      config.telegram.topicRetentionMonths = next.topicRetentionMonths;
      applyTelegram?.(next);
      sendJson(res, 200, sanitizeTelegram(next));
      return;
    }

    if (pathname === "/api/telegram/test" && method === "POST") {
      const body = await readJsonObject(req);
      const current = settings.get().telegram ?? config.telegram;
      const tokenInput = typeof body.token === "string" ? body.token.trim() : "";
      const chatIdInput = typeof body.chatId === "string" ? body.chatId.trim() : "";
      const token = tokenInput || current.token;
      const chatId = chatIdInput || current.chatId;
      if (!token) throw new HttpError(400, "Bot token is required");
      if (!chatId) throw new HttpError(400, "Chat ID is required");
      try {
        const topics =
          current.monthlyTopics === true && !chatIdInput
            ? {
                store: new TelegramTopicStore(path.join(config.dataDir, "telegram-topics.json"), chatId),
                retentionMonths: current.topicRetentionMonths ?? 2,
              }
            : undefined;
        const client = new TelegramClient(token, chatId, 15, topics ? { topics } : {});
        await client.sendTestMessage("rtsp-tele: Telegram test OK");
        sendJson(res, 200, { ok: true });
      } catch (error) {
        throw new HttpError(502, (error as Error).message);
      }
      return;
    }

    if (pathname === "/api/settings" && method === "PUT") {
      const body = await readJsonObject(req);
      const current = settings.get();
      const patch: Partial<StoredSettings> = {};
      if (body.retentionDays !== undefined) {
        patch.retentionDays = parseNonNegativeInt(body.retentionDays, "retentionDays", 3650);
      }
      if (body.maxStorageGb !== undefined) {
        const value = Number(body.maxStorageGb);
        if (!Number.isFinite(value) || value < 0 || value > 100000) {
          throw new HttpError(400, "maxStorageGb must be a number from 0 to 100000");
        }
        patch.maxStorageGb = value;
      }
      if (body.videoDurationSeconds !== undefined) {
        const value = Number(body.videoDurationSeconds);
        if (!Number.isInteger(value) || value < 1 || value > 300) {
          throw new HttpError(400, "videoDurationSeconds must be an integer from 1 to 300");
        }
        patch.videoDurationSeconds = value;
      }
      const updated = await settings.update(patch);
      await cleanup();
      sendJson(res, 200, sanitizeSettings(updated));
      return;
    }

    if (pathname === "/api/logs") {
      if (method === "GET") {
        const afterParam = Number(url.searchParams.get("after") ?? "0");
        const afterId = Number.isInteger(afterParam) && afterParam > 0 ? afterParam : 0;
        sendJson(res, 200, {
          enabled: isWebLogsEnabled(),
          logs: getLogs(afterId),
        });
        return;
      }
      if (method === "PUT") {
        const body = await readJsonObject(req);
        if (typeof body.enabled !== "boolean") {
          throw new HttpError(400, "enabled must be a boolean");
        }
        setWebLogsEnabled(body.enabled);
        sendJson(res, 200, { enabled: isWebLogsEnabled() });
        return;
      }
      if (method === "DELETE") {
        clearLogs();
        res.writeHead(204);
        res.end();
        return;
      }
    }

    if (pathname === "/api/media" && method === "GET") {
      const type = url.searchParams.get("type");
      const filter: { cameraId?: string; date?: string; type?: "recordings" | "snapshots" } = {
        cameraId: url.searchParams.get("camera") || undefined,
        date: url.searchParams.get("date") || undefined,
      };
      if (type === "recordings" || type === "snapshots") filter.type = type;
      const items = await listMedia(config.dataDir, filter);
      sendJson(
        res,
        200,
        items.map(({ path: _path, ...item }) => item),
      );
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  };

  const handleMedia = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    if ((req.method ?? "GET") !== "GET" && req.method !== "HEAD") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }
    if (!isAuthenticated(req)) {
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }
    let relative: string;
    try {
      relative = decodeURIComponent(url.pathname.slice("/media/".length));
    } catch {
      sendJson(res, 400, { error: "Invalid path" });
      return;
    }
    const filePath = resolveMediaPath(config.dataDir, relative);
    if (!filePath) {
      sendJson(res, 404, { error: "File not found" });
      return;
    }
    if (url.searchParams.get("transcode") === "1") {
      if (path.extname(filePath).toLowerCase() !== ".mp4") {
        sendJson(res, 400, { error: "Only MP4 videos can be transcoded" });
        return;
      }
      try {
        const output = await transcodeForWeb(filePath, config.preparedDir);
        await serveFile(req, res, output);
      } catch (error) {
        logError("Transcode failed", error);
        sendJson(res, 500, { error: "Transcode failed" });
      }
      return;
    }
    await serveFile(req, res, filePath);
  };

  const handleStatic = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    if ((req.method ?? "GET") !== "GET" && req.method !== "HEAD") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }
    let relative: string;
    try {
      relative = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    } catch {
      sendJson(res, 400, { error: "Invalid path" });
      return;
    }
    const resolved = path.resolve(PUBLIC_DIR, `.${relative}`);
    const rel = path.relative(PUBLIC_DIR, resolved);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }
    await serveFile(req, res, resolved);
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }
    if (url.pathname.startsWith("/media/")) {
      await handleMedia(req, res, url);
      return;
    }
    await handleStatic(req, res, url);
  };

  return http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof HttpError) {
        sendJson(res, error.statusCode, { error: error.message });
        return;
      }
      logError("Web request failed", error);
      sendJson(res, 500, { error: "Internal server error" });
    });
  });
}
