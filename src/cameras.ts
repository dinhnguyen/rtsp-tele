import { randomUUID } from "node:crypto";
import type { AppConfig, CameraConfig, MotionSource, NotifySchedule } from "./config.js";
import { DEFAULT_NOTIFY_SCHEDULE, maskRtspUrl, maskSecret, validateCamera } from "./config.js";
import type { CameraStatus } from "./onvif.js";
import { CameraEvents } from "./onvif.js";
import { log } from "./logger.js";
import { captureSnapshot, probeStreamCodec } from "./media.js";
import { RtspMotionEvents } from "./rtsp-motion.js";
import { isNotificationPaused } from "./schedule.js";
import type { TelegramClient } from "./telegram.js";
import { CameraService } from "./app.js";

export type CameraState = {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  passwordHint: string;
  rtspUrl: string;
  motionSource: MotionSource;
  motionRtspUrl?: string;
  motionFps: number;
  motionThreshold: number;
  motionPixelDelta: number;
  motionDebounceMs: number;
  notificationsPaused: boolean;
  recordWhilePaused: boolean;
  notifySchedule: NotifySchedule;
  notificationsPausedNow: boolean;
  status: CameraStatus;
  codec: string | null;
  lastMotionAt: number | null;
  lastSnapshotAt: number | null;
  lastVideoAt: number | null;
  recording: boolean;
};

export type CameraRunner = {
  start(): void;
  stop(): void;
  handleMotion(motion: boolean): void;
  setTelegram?(telegram: TelegramClient | null): void;
  getState(): { recording: boolean; lastMotionAt: number | null; lastSnapshotAt: number | null; lastVideoAt: number | null };
  stopService(): Promise<void>;
  status(): CameraStatus;
  codec(): string | null;
};

type CameraFactory = (camera: CameraConfig) => CameraRunner;

type CameraManagerOptions = {
  saveCameras: (cameras: CameraConfig[]) => Promise<void>;
  create?: CameraFactory;
};

type Managed = {
  camera: CameraConfig;
  runner: CameraRunner;
};

export class CameraManager {
  private managed = new Map<string, Managed>();
  private createRunner: CameraFactory;
  private mutationChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly config: AppConfig,
    private telegram: TelegramClient | null,
    private readonly options: CameraManagerOptions,
  ) {
    this.createRunner = options.create ?? ((camera) => this.defaultRunner(camera));
  }

  setTelegram(telegram: TelegramClient | null): void {
    this.telegram = telegram;
    for (const { runner } of this.managed.values()) {
      runner.setTelegram?.(telegram);
    }
  }

  private defaultRunner(camera: CameraConfig): CameraRunner {
    let service: CameraService | null = null;
    let events: { start(): void; stop(): void } | null = null;
    let status: CameraStatus = "connecting";
    let codec: string | null = null;
    let probeAbort: AbortController | null = null;
    return {
      start: () => {
        service = new CameraService(camera, this.config, this.telegram, codec);
        const onMotion = (motion: boolean) => service?.handleMotion(motion);
        const onStatus = (next: CameraStatus) => { status = next; };
        const onReset = () => service?.resetMotion();
        events =
          camera.motionSource === "rtsp"
            ? new RtspMotionEvents(camera, this.config.reconnectSeconds, onMotion, onStatus, onReset)
            : new CameraEvents(camera, this.config.reconnectSeconds, onMotion, onStatus, onReset);
        events.start();
        probeAbort = new AbortController();
        void probeStreamCodec(camera.rtspUrl, probeAbort.signal)
          .then((value) => {
            codec = value || null;
            service?.setCodec(codec);
          })
          .catch(() => undefined);
      },
      stop: () => {
        probeAbort?.abort();
        events?.stop();
      },
      handleMotion: (motion) => service?.handleMotion(motion),
      setTelegram: (telegram) => service?.setTelegram(telegram),
      getState: () => service?.getState() ?? { recording: false, lastMotionAt: null, lastSnapshotAt: null, lastVideoAt: null },
      stopService: async () => {
        probeAbort?.abort();
        events?.stop();
        await service?.stop();
      },
      status: () => status,
      codec: () => service?.getCodec() ?? codec,
    };
  }

  async startAll(): Promise<void> {
    for (const camera of this.config.cameras) {
      this.startCamera(camera);
    }
  }

  private runMutation<T>(task: () => Promise<T>): Promise<T> {
    const run = this.mutationChain.then(task, task);
    this.mutationChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private startCamera(camera: CameraConfig): void {
    const runner = this.createRunner(camera);
    this.managed.set(camera.id, { camera, runner });
    runner.start();
  }

  private async stopCamera(id: string): Promise<void> {
    const managed = this.managed.get(id);
    if (!managed) return;
    this.managed.delete(id);
    managed.runner.stop();
    await managed.runner.stopService();
  }

  add(input: Record<string, unknown>): Promise<CameraConfig> {
    return this.runMutation(async () => {
      const camera = validateCamera(input);
      if (this.managed.has(camera.id)) camera.id = `camera-${randomUUID().slice(0, 8)}`;
      await this.options.saveCameras([...this.cameras(), camera]);
      this.startCamera(camera);
      log(`Camera added: ${camera.name} (${camera.host})`);
      return camera;
    });
  }

  update(id: string, input: Record<string, unknown>): Promise<CameraConfig> {
    return this.runMutation(async () => {
      const existing = this.managed.get(id);
      if (!existing) throw new Error(`Camera ${id} not found`);
      const camera = validateCamera(input, existing.camera);
      const nextList = this.cameras().map((item) => (item.id === id ? camera : item));
      await this.options.saveCameras(nextList);
      await this.stopCamera(id);
      this.startCamera(camera);
      log(`Camera updated: ${camera.name} (${camera.host})`);
      return camera;
    });
  }

  remove(id: string): Promise<void> {
    return this.runMutation(async () => {
      if (!this.managed.has(id)) throw new Error(`Camera ${id} not found`);
      await this.stopCamera(id);
      await this.save();
      log(`Camera removed: ${id}`);
    });
  }

  setPaused(id: string, paused: boolean): Promise<CameraConfig> {
    return this.runMutation(async () => {
      const existing = this.managed.get(id);
      if (!existing) throw new Error(`Camera ${id} not found`);
      existing.camera.notificationsPaused = paused;
      await this.save();
      log(`Camera notifications ${paused ? "paused" : "resumed"}: ${existing.camera.name}`);
      return existing.camera;
    });
  }

  state(): CameraState[] {
    return [...this.managed.values()].map(({ camera, runner }) => {
      const runtime = runner.getState();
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
        notificationsPausedNow: isNotificationPaused(camera),
        status: runner.status(),
        codec: runner.codec(),
        lastMotionAt: runtime.lastMotionAt,
        lastSnapshotAt: runtime.lastSnapshotAt,
        lastVideoAt: runtime.lastVideoAt,
        recording: runtime.recording,
      };
    });
  }

  async snapshot(id: string): Promise<Buffer> {
    const existing = this.managed.get(id);
    if (!existing) throw new Error(`Camera ${id} not found`);
    return captureSnapshot(existing.camera, this.config.snapshotTimeoutSeconds * 1000);
  }

  cameras(): CameraConfig[] {
    return [...this.managed.values()].map(({ camera }) => camera);
  }

  private async save(): Promise<void> {
    await this.options.saveCameras(this.cameras());
  }

  async stopAll(): Promise<void> {
    for (const id of [...this.managed.keys()]) {
      await this.stopCamera(id);
    }
  }
}
