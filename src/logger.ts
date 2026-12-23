import { DateTime } from "luxon";

export type LogEntry = {
  id: number;
  ts: string;
  level: "info" | "error";
  message: string;
};

const MAX_LOG_ENTRIES = 300;
let nextLogId = 1;
let webLogsEnabled = true;
const logBuffer: LogEntry[] = [];

function formatError(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function redact(message: string): string {
  return message
    .replace(/rtsp:\/\/[^/\s]+@/gi, "rtsp://[credentials]@")
    .replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot[redacted]");
}

function record(level: "info" | "error", ts: string, message: string): void {
  if (!webLogsEnabled) return;
  logBuffer.push({ id: nextLogId++, ts, level, message });
  if (logBuffer.length > MAX_LOG_ENTRIES) {
    logBuffer.splice(0, logBuffer.length - MAX_LOG_ENTRIES);
  }
}

export function isWebLogsEnabled(): boolean {
  return webLogsEnabled;
}

export function setWebLogsEnabled(enabled: boolean): void {
  webLogsEnabled = enabled;
}

export function getLogs(afterId = 0): LogEntry[] {
  if (!afterId) return [...logBuffer];
  return logBuffer.filter((entry) => entry.id > afterId);
}

export function clearLogs(): void {
  logBuffer.length = 0;
}

export function log(message: string): void {
  const ts = DateTime.now().toISO() ?? new Date().toISOString();
  const safe = redact(message);
  record("info", ts, safe);
  console.log(`[${ts}] ${safe}`);
}

export function logError(context: string, error: unknown): void {
  const ts = DateTime.now().toISO() ?? new Date().toISOString();
  const safe = `${context}: ${redact(formatError(error))}`;
  record("error", ts, safe);
  console.error(`[${ts}] ${safe}`);
}
