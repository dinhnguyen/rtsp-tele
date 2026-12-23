import { spawn } from "node:child_process";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import type { CameraConfig } from "./config.js";
import { runProcess } from "./process.js";

const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024;
const H264_TRANSCODE_ARGS = [
  "-map", "0:v:0",
  "-map", "0:a:0?",
  "-vf", "scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2",
  "-r", "15",
  "-c:v", "libx264",
  "-preset", "veryfast",
  "-crf", "26",
  "-maxrate", "1500k",
  "-bufsize", "3000k",
  "-pix_fmt", "yuv420p",
  "-c:a", "aac",
  "-b:a", "96k",
  "-movflags", "+faststart",
  "-f", "mp4",
];

let webTranscodeChain: Promise<unknown> = Promise.resolve();
const inflightWebTranscodes = new Map<string, Promise<string>>();

export function captureSnapshot(camera: CameraConfig, timeoutMs: number, signal?: AbortSignal): Promise<Buffer> {
  const args = [
    "-hide_banner",
    "-loglevel", "error",
    "-rtsp_transport", "tcp",
    "-timeout", "10000000",
    "-i", camera.rtspUrl,
    "-frames:v", "1",
    "-q:v", "2",
    "-f", "image2pipe",
    "-vcodec", "mjpeg",
    "pipe:1",
  ];

  return new Promise<Buffer>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Snapshot aborted"));
      return;
    }
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let stderr = "";
    let bytes = 0;
    let settled = false;

    const onAbort = () => {
      child.kill("SIGKILL");
      finish(new Error("Snapshot aborted"));
    };

    const finish = (error?: Error, image?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve(image!);
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error("Snapshot timed out"));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_SNAPSHOT_BYTES) {
        child.kill("SIGKILL");
        finish(new Error("Snapshot exceeded 10 MiB"));
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    child.once("error", (error) => finish(error));
    child.once("close", (code) => {
      if (code !== 0 || bytes === 0) {
        const detail = stderr.trim();
        finish(new Error(`FFmpeg snapshot failed (code=${code ?? "null"})${detail ? `: ${detail}` : ""}`));
        return;
      }
      finish(undefined, Buffer.concat(chunks, bytes));
    });
  });
}

export async function probeStreamCodec(rtspUrl: string, signal?: AbortSignal): Promise<string> {
  const codec = await runProcess(
    "ffprobe",
    [
      "-v", "error",
      "-rtsp_transport", "tcp",
      "-timeout", "10000000",
      "-select_streams", "v:0",
      "-show_entries", "stream=codec_name",
      "-of", "default=nw=1:nk=1",
      rtspUrl,
    ],
    20_000,
    signal,
  );
  return codec.trim().toLowerCase();
}

export async function recordClip(
  camera: CameraConfig,
  output: string,
  durationSeconds: number,
  codec: string | null,
  signal?: AbortSignal,
): Promise<number> {
  if (signal?.aborted) throw new Error("Recording aborted");
  const partial = `${output}.part`;
  await mkdir(path.dirname(output), { recursive: true });
  const args = [
    "-hide_banner",
    "-loglevel", "warning",
    "-rtsp_transport", "tcp",
    "-timeout", "15000000",
    "-use_wallclock_as_timestamps", "1",
    "-i", camera.rtspUrl,
    "-map", "0:v:0",
    "-map", "0:a:0?",
    "-c:v", "copy",
    "-c:a", "aac",
    "-b:a", "96k",
    "-t", String(durationSeconds),
    ...(codec === "hevc" ? ["-tag:v", "hvc1"] : []),
    "-movflags", "+faststart",
    "-f", "mp4",
    partial,
  ];

  return new Promise<number>((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    let settled = false;

    const onAbort = () => {
      child.kill("SIGKILL");
      void finish(new Error("Recording aborted"));
    };

    const finish = async (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      signal?.removeEventListener("abort", onAbort);
      if (error) {
        await unlink(partial).catch(() => undefined);
        reject(error);
        return;
      }
      try {
        const info = await stat(partial);
        if (!info.size) throw new Error("Recorded clip is empty");
        await rename(partial, output);
        resolve(info.size);
      } catch (renameError) {
        await unlink(partial).catch(() => undefined);
        reject(renameError);
      }
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    const watchdog = setTimeout(() => {
      child.kill("SIGKILL");
      void finish(new Error("Recording timed out"));
    }, (durationSeconds + 45) * 1000);

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-3000);
    });
    child.once("error", (error) => void finish(error));
    child.once("close", (code) => {
      if (code !== 0) {
        void finish(new Error(`FFmpeg recording exited ${code}: ${stderr.trim()}`));
        return;
      }
      void finish();
    });
  });
}

export async function transcodeForWeb(inputPath: string, preparedDir: string): Promise<string> {
  await mkdir(preparedDir, { recursive: true });
  const output = path.join(preparedDir, `${path.basename(inputPath, path.extname(inputPath))}.web.mp4`);
  const existing = await stat(output).catch(() => null);
  if (existing && existing.size > 0) return output;

  const pending = inflightWebTranscodes.get(output);
  if (pending) return pending;

  const run = webTranscodeChain.then(async () => {
    const cached = await stat(output).catch(() => null);
    if (cached && cached.size > 0) return output;
    const partial = `${output}.part`;
    try {
      await runProcess(
        "ffmpeg",
        ["-hide_banner", "-loglevel", "error", "-y", "-i", inputPath, ...H264_TRANSCODE_ARGS, partial],
        300_000,
      );
      await rename(partial, output);
      return output;
    } catch (error) {
      await unlink(partial).catch(() => undefined);
      throw error;
    }
  });
  webTranscodeChain = run.then(
    () => undefined,
    () => undefined,
  );
  inflightWebTranscodes.set(output, run);
  return run.finally(() => {
    inflightWebTranscodes.delete(output);
  });
}

type ProbeResult = {
  streams?: Array<{ codec_name?: string; codec_type?: string }>;
  format?: { duration?: string };
};

export async function prepareForTelegram(
  inputPath: string,
  preparedDir: string,
  maxSeconds: number,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<string> {
  const inputInfo = await stat(inputPath);
  const probe = JSON.parse(
    await runProcess(
      "ffprobe",
      ["-v", "error", "-show_entries", "stream=codec_name,codec_type:format=duration", "-of", "json", inputPath],
      30_000,
      signal,
    ),
  ) as ProbeResult;
  const video = probe.streams?.find((stream) => stream.codec_type === "video");
  const duration = Number(probe.format?.duration);
  if (!video || !Number.isFinite(duration) || duration <= 0) throw new Error("Video metadata is invalid");

  if (video.codec_name === "h264" && inputInfo.size <= maxBytes && duration <= maxSeconds + 1) return inputPath;

  await mkdir(preparedDir, { recursive: true });
  const output = path.join(preparedDir, `${path.basename(inputPath, path.extname(inputPath))}.tg.mp4`);
  const partial = `${output}.part`;
  try {
    await runProcess(
      "ffmpeg",
      ["-hide_banner", "-loglevel", "error", "-y", "-i", inputPath, "-t", String(maxSeconds), ...H264_TRANSCODE_ARGS, partial],
      300_000,
      signal,
    );
    await rename(partial, output);
    if ((await stat(output)).size > maxBytes) throw new Error("Prepared video exceeds TELEGRAM_VIDEO_MAX_BYTES");
    return output;
  } catch (error) {
    await unlink(partial).catch(() => undefined);
    await unlink(output).catch(() => undefined);
    throw error;
  }
}
