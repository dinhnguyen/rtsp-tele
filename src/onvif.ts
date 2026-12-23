import { Cam } from "onvif";
import type { CameraConfig } from "./config.js";
import { log, logError } from "./logger.js";

type MotionHandler = (motion: boolean) => void;
export type CameraStatus = "connecting" | "connected" | "reconnecting" | "stopped";
type StatusHandler = (status: CameraStatus) => void;

let unsubscribePatched = false;

type UnsubscribeCallback = (error: Error | null, data: unknown, xml: string) => void;

// onvif 0.6.9 has three bugs in unsubscribe: pull errors call unsubscribe({}, cb) and invoke
// the object as a callback, the no-listener path calls unsubscribe() without a subscription,
// and the success path removes all 'event' listeners, which stops the event loop after a
// transient pull error.
function patchOnvifUnsubscribe(): void {
  if (unsubscribePatched) return;
  unsubscribePatched = true;
  const proto = Cam.prototype as unknown as {
    unsubscribe: (callback?: unknown, next?: unknown) => void;
  };
  const original = proto.unsubscribe;
  if (typeof original !== "function") return;
  proto.unsubscribe = function (this: Cam, callback?: unknown, next?: unknown) {
    const target = typeof callback === "function" ? callback : typeof next === "function" ? next : undefined;
    const cam = this as unknown as {
      events?: { subscription?: unknown };
      listeners(name: string): unknown[];
      removeListener(name: string, listener: (...args: unknown[]) => void): void;
      on(name: string, listener: (...args: unknown[]) => void): void;
    };
    if (!cam.events?.subscription) {
      if (target) target.call(this, null, undefined, "");
      return;
    }
    const eventListeners = cam.listeners("event");
    const resume = (error: Error | null, data: unknown, xml: string) => {
      for (const listener of eventListeners) {
        if (!cam.listeners("event").includes(listener)) cam.on("event", listener as (...args: unknown[]) => void);
      }
      target?.call(this, error, data, xml);
    };
    (original as (this: Cam, cb?: UnsubscribeCallback) => void).call(this, resume);
  };
}

patchOnvifUnsubscribe();

function topicText(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const topic = (value as Record<string, unknown>).topic;
  if (typeof topic === "string") return topic;
  if (topic && typeof topic === "object") {
    const text = (topic as Record<string, unknown>)._;
    if (typeof text === "string") return text;
  }
  return null;
}

function isMotionTopic(value: unknown): boolean {
  const topic = topicText(value);
  if (!topic) return true;
  return /motion/i.test(topic);
}

export function extractMotion(value: unknown): boolean | null {
  if (!isMotionTopic(value)) return null;
  return extractMotionValue(value);
}

function extractMotionValue(value: unknown): boolean | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractMotionValue(item);
      if (found !== null) return found;
    }
    return null;
  }
  if (!value || typeof value !== "object") return null;

  const record = value as Record<string, unknown>;
  const attributes =
    record.$ && typeof record.$ === "object"
      ? (record.$ as Record<string, unknown>)
      : {};
  const name = String(record.Name ?? record.name ?? attributes.Name ?? attributes.name ?? "");
  const raw = record.Value ?? record.value ?? attributes.Value ?? attributes.value;

  if (/^(IsMotion|State)$/i.test(name) && raw !== undefined) {
    const normalized = String(raw).toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }

  for (const nested of Object.values(record)) {
    const found = extractMotionValue(nested);
    if (found !== null) return found;
  }
  return null;
}

function detachCamera(camera: Cam | null): void {
  if (!camera) return;
  camera.removeAllListeners();
  camera.on("error", () => undefined);
}

export class CameraEvents {
  private camera: Cam | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly settings: CameraConfig,
    private readonly reconnectSeconds: number,
    private readonly onMotion: MotionHandler,
    private readonly onStatus: StatusHandler = () => undefined,
    private readonly onReset: () => void = () => undefined,
  ) {
    patchOnvifUnsubscribe();
  }

  start(): void {
    this.stopped = false;
    this.onStatus("connecting");
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    detachCamera(this.camera);
    this.camera = null;
    this.onStatus("stopped");
  }

  private connect(): void {
    if (this.stopped) return;
    log(`${this.settings.name}: connecting to ${this.settings.host}:${this.settings.port}`);

    const camera = new Cam(
      {
        hostname: this.settings.host,
        port: this.settings.port,
        username: this.settings.username,
        password: this.settings.password,
        timeout: 10_000,
        preserveAddress: true,
        autoconnect: false,
      },
      () => undefined,
    );

    camera.getSystemDateAndTime((timeError?: Error) => {
      if (this.stopped) return;
      if (timeError) {
        logError(`${this.settings.name}: camera time query failed`, timeError);
        this.scheduleReconnect();
        return;
      }

      camera.getCapabilities((error?: Error) => {
        if (this.stopped) return;
        if (error) {
          logError(`${this.settings.name}: camera connection failed`, error);
          this.scheduleReconnect();
          return;
        }

        this.camera = camera;
        this.onReset();
        this.onStatus("connected");
        log(`${this.settings.name}: connected; waiting for ONVIF events`);
        camera.on("event", (message: unknown) => {
          const motion = extractMotion(message);
          if (motion !== null) this.onMotion(motion);
        });
        camera.on("error", (eventError: unknown) => {
          if (this.stopped) return;
          logError(`${this.settings.name}: camera event connection error`, eventError);
          detachCamera(camera);
          if (this.camera === camera) this.camera = null;
          this.onReset();
          this.scheduleReconnect();
        });
      });
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.onStatus("reconnecting");
    log(`${this.settings.name}: reconnect scheduled in ${this.reconnectSeconds}s`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.reconnectSeconds * 1000);
  }
}
