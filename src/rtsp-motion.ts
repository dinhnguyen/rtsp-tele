import { spawn, type ChildProcess } from "node:child_process";
import type { CameraConfig } from "./config.js";
import { log, logError } from "./logger.js";
import type { CameraStatus } from "./onvif.js";

export const MOTION_FRAME_WIDTH = 160;
export const MOTION_FRAME_HEIGHT = 90;
export const MOTION_FRAME_SIZE = MOTION_FRAME_WIDTH * MOTION_FRAME_HEIGHT;

const DEFAULT_FPS = 3;
const DEFAULT_THRESHOLD = 0.03;
const DEFAULT_PIXEL_DELTA = 25;
const DEFAULT_DEBOUNCE_MS = 1500;
const DEFAULT_MIN_ACTIVE_FRAMES = 2;
const DEFAULT_MAX_RATIO = 0.85;
const FRAME_WATCHDOG_MS = 30_000;

export function frameDiffRatio(prev: Buffer, curr: Buffer, pixelDelta = DEFAULT_PIXEL_DELTA): number {
  const length = prev.length;
  if (length === 0 || curr.length !== length) return 0;
  let changed = 0;
  for (let i = 0; i < length; i++) {
    if (Math.abs(curr[i]! - prev[i]!) >= pixelDelta) changed += 1;
  }
  return changed / length;
}

export type FrameDiffDetectorOptions = {
  threshold?: number;
  pixelDelta?: number;
  debounceMs?: number;
  minActiveFrames?: number;
  maxRatio?: number;
  onMotion: (motion: boolean, ratio: number) => void;
};

export class FrameDiffDetector {
  private prev: Buffer | null = null;
  private active = false;
  private consecutiveActive = 0;
  private lastMotionSeenAt: number | null = null;
  private readonly threshold: number;
  private readonly pixelDelta: number;
  private readonly debounceMs: number;
  private readonly minActiveFrames: number;
  private readonly maxRatio: number;
  private readonly onMotion: (motion: boolean, ratio: number) => void;

  constructor(options: FrameDiffDetectorOptions) {
    this.threshold = options.threshold ?? DEFAULT_THRESHOLD;
    this.pixelDelta = options.pixelDelta ?? DEFAULT_PIXEL_DELTA;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.minActiveFrames = options.minActiveFrames ?? DEFAULT_MIN_ACTIVE_FRAMES;
    this.maxRatio = options.maxRatio ?? DEFAULT_MAX_RATIO;
    this.onMotion = options.onMotion;
  }

  processFrame(frame: Buffer, nowMs = Date.now()): { ratio: number; motion: boolean } {
    if (!this.prev || this.prev.length !== frame.length) {
      this.prev = Buffer.from(frame);
      return { ratio: 0, motion: this.active };
    }

    const ratio = frameDiffRatio(this.prev, frame, this.pixelDelta);
    frame.copy(this.prev);

    const isSpike = ratio >= this.threshold && ratio <= this.maxRatio;
    if (isSpike) {
      this.lastMotionSeenAt = nowMs;
      this.consecutiveActive += 1;
      if (!this.active && this.consecutiveActive >= this.minActiveFrames) {
        this.active = true;
        this.onMotion(true, ratio);
      }
    } else {
      this.consecutiveActive = 0;
      if (this.active && this.lastMotionSeenAt !== null && nowMs - this.lastMotionSeenAt >= this.debounceMs) {
        this.active = false;
        this.onMotion(false, ratio);
      }
    }

    return { ratio, motion: this.active };
  }

  reset(): void {
    this.prev = null;
    this.active = false;
    this.consecutiveActive = 0;
    this.lastMotionSeenAt = null;
  }
}

export class RtspMotionEvents {
  private child: ChildProcess | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private connected = false;
  private readonly detector: FrameDiffDetector;

  constructor(
    private readonly settings: CameraConfig,
    private readonly reconnectSeconds: number,
    private readonly onMotion: (motion: boolean) => void,
    private readonly onStatus: (status: CameraStatus) => void = () => undefined,
    private readonly onReset: () => void = () => undefined,
  ) {
    this.detector = new FrameDiffDetector({
      threshold: settings.motionThreshold ?? DEFAULT_THRESHOLD,
      pixelDelta: settings.motionPixelDelta ?? DEFAULT_PIXEL_DELTA,
      debounceMs: settings.motionDebounceMs ?? DEFAULT_DEBOUNCE_MS,
      onMotion: (motion, ratio) => {
        if (motion) {
          log(`${this.settings.name}: RTSP motion detected (diff=${(ratio * 100).toFixed(1)}%)`);
        }
        this.onMotion(motion);
      },
    });
  }

  start(): void {
    this.stopped = false;
    this.onStatus("connecting");
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    this.killChild();
    this.detector.reset();
    this.connected = false;
    this.onStatus("stopped");
  }

  private clearTimers(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.watchdogTimer) clearTimeout(this.watchdogTimer);
    this.watchdogTimer = null;
  }

  private killChild(): void {
    const child = this.child;
    this.child = null;
    if (child && !child.killed) {
      child.kill("SIGKILL");
    }
  }

  private bumpWatchdog(): void {
    if (this.watchdogTimer) clearTimeout(this.watchdogTimer);
    this.watchdogTimer = setTimeout(() => {
      if (this.stopped) return;
      logError(`${this.settings.name}: RTSP motion stream stalled`, new Error("No frame received"));
      this.killChild();
      this.handleDisconnect();
    }, FRAME_WATCHDOG_MS);
  }

  private handleDisconnect(): void {
    if (this.stopped) return;
    if (this.watchdogTimer) clearTimeout(this.watchdogTimer);
    this.watchdogTimer = null;
    this.connected = false;
    this.detector.reset();
    this.onReset();
    this.scheduleReconnect();
  }

  private connect(): void {
    if (this.stopped) return;
    const rtspUrl = this.settings.motionRtspUrl || this.settings.rtspUrl;
    const fps = this.settings.motionFps ?? DEFAULT_FPS;
    const source = this.settings.motionRtspUrl ? "substream" : "main stream";
    log(`${this.settings.name}: starting RTSP motion detector (${source}, ${MOTION_FRAME_WIDTH}x${MOTION_FRAME_HEIGHT} @ ${fps}fps)`);

    const child = spawn(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel", "error",
        "-rtsp_transport", "tcp",
        "-timeout", "10000000",
        "-i", rtspUrl,
        "-vf", `fps=${fps},scale=${MOTION_FRAME_WIDTH}:${MOTION_FRAME_HEIGHT}`,
        "-pix_fmt", "gray",
        "-f", "rawvideo",
        "pipe:1",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    this.child = child;
    this.connected = false;
    this.detector.reset();
    this.bumpWatchdog();

    let pending: Buffer = Buffer.alloc(0);
    let stderr = "";

    child.stdout?.on("data", (chunk: Buffer) => {
      if (this.stopped || this.child !== child) return;
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      while (pending.length >= MOTION_FRAME_SIZE) {
        const frame = pending.subarray(0, MOTION_FRAME_SIZE);
        pending = pending.subarray(MOTION_FRAME_SIZE);
        this.bumpWatchdog();
        if (!this.connected) {
          this.connected = true;
          this.onReset();
          this.onStatus("connected");
          log(`${this.settings.name}: RTSP motion detector connected`);
        }
        this.detector.processFrame(frame);
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });

    child.once("error", (error) => {
      if (this.stopped || this.child !== child) return;
      this.child = null;
      logError(`${this.settings.name}: RTSP motion detector error`, error);
      this.handleDisconnect();
    });

    child.once("close", (code) => {
      if (this.stopped || this.child !== child) return;
      this.child = null;
      const detail = stderr.trim();
      logError(
        `${this.settings.name}: RTSP motion detector exited (code=${code ?? "null"})`,
        new Error(detail || "stream closed"),
      );
      this.handleDisconnect();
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
