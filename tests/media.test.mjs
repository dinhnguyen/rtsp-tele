import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, chmod, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { prepareForTelegram, recordClip, transcodeForWeb } from "../dist/media.js";

function probeStreams(file) {
  return JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "json", file], {
      encoding: "utf8",
    }),
  ).streams;
}

test("recordClip keeps optional camera audio and removes -an", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rtsp-media-"));
  const binDir = path.join(dir, "bin");
  const logFile = path.join(dir, "args.txt");
  const originalPath = process.env.PATH;
  try {
    await mkdir(binDir);
    await writeFile(
      path.join(binDir, "ffmpeg"),
      `#!/bin/sh
printf '%s\\n' "$@" > "$FAKE_FFMPEG_LOG"
prev=""
for arg in "$@"; do prev="$arg"; done
printf x > "$prev"
`,
    );
    await chmod(path.join(binDir, "ffmpeg"), 0o755);
    process.env.FAKE_FFMPEG_LOG = logFile;
    process.env.PATH = `${binDir}:${originalPath}`;

    const out = path.join(dir, "clip.mp4");
    await recordClip({ rtspUrl: "rtsp://admin:code@192.168.1.15/stream" }, out, 5, "hevc");

    const args = (await readFile(logFile, "utf8")).trim().split("\n");
    assert.equal(args.includes("-an"), false);
    assert.equal(args.includes("0:a:0?"), true);
    assert.equal(args.includes("-use_wallclock_as_timestamps"), true);
    assert.ok(args.indexOf("-use_wallclock_as_timestamps") < args.indexOf("-i"));
    const audioCodec = args.indexOf("-c:a");
    assert.notEqual(audioCodec, -1);
    assert.equal(args[audioCodec + 1], "aac");
  } finally {
    process.env.PATH = originalPath;
    delete process.env.FAKE_FFMPEG_LOG;
  }
});

test("transcodes keep audio for web and Telegram", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "rtsp-media-"));
  const input = path.join(dir, "input.mp4");
  execFileSync("ffmpeg", [
    "-y",
    "-f", "lavfi",
    "-i", "testsrc=size=320x240:rate=10",
    "-f", "lavfi",
    "-i", "sine=frequency=440:sample_rate=16000",
    "-t", "1",
    "-c:v", "mpeg4",
    "-pix_fmt", "yuv420p",
    "-c:a", "aac",
    "-shortest",
    input,
  ]);

  const web = await transcodeForWeb(input, path.join(dir, "prepared-web"));
  assert.equal(probeStreams(web).some((stream) => stream.codec_type === "audio"), true);

  const tg = await prepareForTelegram(input, path.join(dir, "prepared-tg"), 10, 10 * 1024 * 1024);
  assert.equal(probeStreams(tg).some((stream) => stream.codec_type === "audio"), true);
});
