import "dotenv/config";
import path from "node:path";

export type MotionSource = "onvif" | "rtsp";

export type NotifySchedule = {
  enabled: boolean;
  days: number[];
  start: string;
  end: string;
};

export const DEFAULT_NOTIFY_SCHEDULE: NotifySchedule = {
  enabled: false,
  days: [1, 2, 3, 4, 5, 6, 7],
  start: "08:00",
  end: "22:00",
};

export type CameraConfig = {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  password: string;
  rtspUrl: string;
  motionSource?: MotionSource;
  motionRtspUrl?: string;
  motionFps?: number;
  motionThreshold?: number;
  motionPixelDelta?: number;
  motionDebounceMs?: number;
  notificationsPaused?: boolean;
  recordWhilePaused?: boolean;
  notifySchedule?: NotifySchedule;
};

export type WebConfig = {
  enabled: boolean;
  host: string;
  port: number;
  password: string;
  sessionSecret: string;
};

export type AppConfig = {
  cameras: CameraConfig[];
  web: WebConfig;
  dataDir: string;
  recordingsDir: string;
  snapshotsDir: string;
  preparedDir: string;
  telegram: {
    enabled: boolean;
    token: string;
    chatId: string;
    photo: boolean;
    video: boolean;
    monthlyTopics: boolean;
    topicRetentionMonths: number;
    maxBytes: number;
    maxSeconds: number;
    uploadTimeoutSeconds: number;
  };
  video: {
    enabled: boolean;
    durationSeconds: number;
  };
  local: {
    keepFiles: boolean;
    retentionDays: number;
    maxStorageGb: number;
  };
  cleanupIntervalMinutes: number;
  reconnectSeconds: number;
  snapshotTimeoutSeconds: number;
};

export function maskSecret(value: string, visible = 4): string {
  if (!value) return "";
  if (value.length <= visible) return "****";
  return `****${value.slice(-visible)}`;
}

export function maskRtspUrl(rtspUrl: string): string {
  try {
    const parsed = new URL(rtspUrl);
    if (parsed.username || parsed.password) {
      parsed.username = parsed.username || "***";
      parsed.password = maskSecret(parsed.password);
      return parsed.toString();
    }
    return rtspUrl;
  } catch {
    return rtspUrl.replace(/\/\/[^/\s]+@/, "//***@");
  }
}

const CAMERA_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const HHMM_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateCamera(input: Record<string, unknown>, previous?: CameraConfig): CameraConfig {
  const text = (key: string, fallback = "") => {
    const raw = input[key];
    const result = raw === undefined || raw === null ? "" : String(raw).trim();
    return result || fallback;
  };
  const requireText = (key: string): string => {
    const result = text(key);
    if (!result) throw new Error(`Missing ${key}`);
    return result;
  };
  const host = requireText("host");
  const rtspUrl = text("rtspUrl", previous?.rtspUrl ?? "");
  if (!rtspUrl) throw new Error("Missing rtspUrl");
  let parsed: URL;
  try {
    parsed = new URL(rtspUrl);
  } catch {
    throw new Error("RTSP_URL is invalid");
  }
  if (parsed.protocol !== "rtsp:" || parsed.hostname !== host) {
    throw new Error("RTSP_URL must match camera host");
  }
  const rawPort = text("port", "80");
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port must be an integer from 1 to 65535");
  const password = text("password") || previous?.password || "";
  if (!password) throw new Error("Missing password");
  const rawId = text("id");
  if (!previous && rawId && !CAMERA_ID_PATTERN.test(rawId)) {
    throw new Error("id must contain only letters, numbers, hyphens, or underscores");
  }
  const rawMotionSource = text("motionSource", previous?.motionSource ?? "onvif").toLowerCase();
  if (rawMotionSource !== "onvif" && rawMotionSource !== "rtsp") {
    throw new Error("motionSource must be onvif or rtsp");
  }
  const motionRtspInput = input.motionRtspUrl === undefined ? previous?.motionRtspUrl ?? "" : text("motionRtspUrl");
  if (motionRtspInput) {
    let motionParsed: URL;
    try {
      motionParsed = new URL(motionRtspInput);
    } catch {
      throw new Error("motionRtspUrl is invalid");
    }
    if (motionParsed.protocol !== "rtsp:" || motionParsed.hostname !== host) {
      throw new Error("motionRtspUrl must match camera host");
    }
  }
  const parseRangeNum = (key: string, fallback: number, min: number, max: number, integer: boolean): number => {
    const raw = text(key, String(fallback));
    const value = Number(raw);
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      throw new Error(`${key} must be a ${integer ? "integer" : "number"} from ${min} to ${max}`);
    }
    return value;
  };
  const notificationsPaused =
    typeof input.notificationsPaused === "boolean" ? input.notificationsPaused : previous?.notificationsPaused ?? false;
  const recordWhilePaused =
    typeof input.recordWhilePaused === "boolean" ? input.recordWhilePaused : previous?.recordWhilePaused ?? true;
  const notifySchedule = ((): NotifySchedule => {
    const raw = input.notifySchedule !== undefined ? input.notifySchedule : previous?.notifySchedule;
    if (raw === undefined) return { ...DEFAULT_NOTIFY_SCHEDULE, days: [...DEFAULT_NOTIFY_SCHEDULE.days] };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("notifySchedule must be an object");
    const value = raw as Record<string, unknown>;
    const enabled = typeof value.enabled === "boolean" ? value.enabled : previous?.notifySchedule?.enabled ?? false;
    const rawDays = value.days !== undefined ? value.days : previous?.notifySchedule?.days ?? DEFAULT_NOTIFY_SCHEDULE.days;
    if (
      !Array.isArray(rawDays) ||
      !rawDays.every((day) => typeof day === "number" && Number.isInteger(day) && day >= 1 && day <= 7)
    ) {
      throw new Error("notifySchedule.days must contain integers 1-7");
    }
    const days = [...new Set(rawDays)].sort((a, b) => a - b);
    const start =
      typeof value.start === "string" ? value.start.trim() : previous?.notifySchedule?.start ?? DEFAULT_NOTIFY_SCHEDULE.start;
    const end =
      typeof value.end === "string" ? value.end.trim() : previous?.notifySchedule?.end ?? DEFAULT_NOTIFY_SCHEDULE.end;
    if (!HHMM_PATTERN.test(start)) throw new Error("notifySchedule.start must be HH:MM");
    if (!HHMM_PATTERN.test(end)) throw new Error("notifySchedule.end must be HH:MM");
    if (enabled) {
      if (days.length === 0) throw new Error("notifySchedule.days must include at least one day");
      if (start === end) throw new Error("notifySchedule.start and end must differ");
    }
    return { enabled, days, start, end };
  })();
  return {
    id: previous?.id || rawId || `camera-${Date.now()}`,
    name: text("name", previous?.name || `Camera ${host}`),
    host,
    port,
    username: requireText("username"),
    password,
    rtspUrl,
    motionSource: rawMotionSource,
    ...(motionRtspInput ? { motionRtspUrl: motionRtspInput } : {}),
    motionFps: parseRangeNum("motionFps", previous?.motionFps ?? 3, 1, 10, true),
    motionThreshold: parseRangeNum("motionThreshold", previous?.motionThreshold ?? 0.03, 0.001, 1, false),
    motionPixelDelta: parseRangeNum("motionPixelDelta", previous?.motionPixelDelta ?? 25, 5, 120, true),
    motionDebounceMs: parseRangeNum("motionDebounceMs", previous?.motionDebounceMs ?? 1500, 500, 10_000, true),
    notificationsPaused,
    recordWhilePaused,
    notifySchedule,
  };
}

function parseMaxStorage(raw: string): number {
  if (!raw) return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error("MAX_STORAGE_GB must be a number >= 0");
  return parsed;
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const value = (key: string, fallback = "") => env[key]?.trim() || fallback;

  const required = (key: string): string => {
    const result = value(key);
    if (!result) throw new Error(`Missing ${key}`);
    return result;
  };

  const number = (key: string, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER): number => {
    const parsed = Number(value(key, String(fallback)));
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min || parsed > max) {
      throw new Error(`${key} must be an integer from ${min} to ${max}`);
    }
    return parsed;
  };

  const bool = (key: string, fallback: boolean): boolean => {
    const raw = value(key, String(fallback)).toLowerCase();
    if (raw !== "true" && raw !== "false") throw new Error(`${key} must be true or false`);
    return raw === "true";
  };

  const count = number("CAMERA_COUNT", 1, 0, 32);

  const cameras: CameraConfig[] = Array.from({ length: count }, (_, index) => {
    const prefix = `CAMERA_${index + 1}_`;
    const host = required(`${prefix}HOST`);
    const rtspUrl = required(`${prefix}RTSP_URL`);
    let parsed: URL;
    try {
      parsed = new URL(rtspUrl);
    } catch {
      throw new Error(`${prefix}RTSP_URL is invalid`);
    }
    if (parsed.protocol !== "rtsp:" || parsed.hostname !== host) {
      throw new Error(`${prefix}RTSP_URL must match ${prefix}HOST`);
    }
    return {
      id: `camera-${index + 1}`,
      name: value(`${prefix}NAME`, `Camera ${index + 1}`),
      host,
      port: number(`${prefix}PORT`, 80, 1, 65535),
      username: required(`${prefix}USERNAME`),
      password: required(`${prefix}PASSWORD`),
      rtspUrl,
    };
  });

  const telegramEnabled = bool("TELEGRAM_ENABLED", true);
  const telegramPhoto = bool("TELEGRAM_PHOTO_ENABLED", true);
  const telegramVideo = bool("TELEGRAM_VIDEO_ENABLED", true);
  const needsTelegram = telegramEnabled && (telegramPhoto || telegramVideo);

  const dataDir = path.resolve(value("DATA_DIR", "./data"));
  const webEnabled = bool("WEB_ENABLED", true);
  const webPassword = webEnabled ? required("WEB_PASSWORD") : value("WEB_PASSWORD");

  return {
    cameras,
    web: {
      enabled: webEnabled,
      host: value("WEB_HOST", "0.0.0.0"),
      port: number("WEB_PORT", 8080, 1, 65535),
      password: webPassword,
      sessionSecret: value("WEB_SESSION_SECRET"),
    },
    dataDir,
    recordingsDir: path.join(dataDir, "recordings"),
    snapshotsDir: path.join(dataDir, "snapshots"),
    preparedDir: path.join(dataDir, "prepared"),
    telegram: {
      enabled: telegramEnabled,
      token: needsTelegram ? required("TELEGRAM_BOT_TOKEN") : value("TELEGRAM_BOT_TOKEN"),
      chatId: needsTelegram ? required("TELEGRAM_CHAT_ID") : value("TELEGRAM_CHAT_ID"),
      photo: telegramPhoto,
      video: telegramVideo,
      monthlyTopics: bool("TELEGRAM_MONTHLY_TOPICS", false),
      topicRetentionMonths: number("TELEGRAM_TOPIC_RETENTION_MONTHS", 2, 0, 120),
      maxBytes: number("TELEGRAM_VIDEO_MAX_BYTES", 50 * 1024 * 1024),
      maxSeconds: number("TELEGRAM_VIDEO_MAX_SECONDS", 60, 1, 3600),
      uploadTimeoutSeconds: number("TELEGRAM_UPLOAD_TIMEOUT_SECONDS", 180, 1, 3600),
    },
    video: {
      enabled: bool("VIDEO_ENABLED", true),
      durationSeconds: number("VIDEO_DURATION_SECONDS", 10, 1, 300),
    },
    local: {
      keepFiles: bool("KEEP_LOCAL_FILES", true),
      retentionDays: number("LOCAL_RETENTION_DAYS", 3, 0),
      maxStorageGb: parseMaxStorage(value("MAX_STORAGE_GB", "0")),
    },
    cleanupIntervalMinutes: number("CLEANUP_INTERVAL_MINUTES", 60),
    reconnectSeconds: number("RECONNECT_SECONDS", 10),
    snapshotTimeoutSeconds: number("SNAPSHOT_TIMEOUT_SECONDS", 20),
  };
}
