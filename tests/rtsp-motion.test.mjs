import test from "node:test";
import assert from "node:assert/strict";
import { validateCamera } from "../dist/config.js";
import { FrameDiffDetector, frameDiffRatio, MOTION_FRAME_SIZE } from "../dist/rtsp-motion.js";

function makeFrame(fill = 100, changedCount = 0, changedValue = 200) {
  const buf = Buffer.alloc(MOTION_FRAME_SIZE, fill);
  for (let i = 0; i < changedCount; i++) buf[i] = changedValue;
  return buf;
}

test("frameDiffRatio returns 0 for identical frames and ignores sub-threshold noise", () => {
  const a = makeFrame(100);
  const b = makeFrame(110);
  assert.equal(frameDiffRatio(a, a, 25), 0);
  assert.equal(frameDiffRatio(a, b, 25), 0);
});

test("frameDiffRatio computes fraction of changed pixels", () => {
  const a = makeFrame(100);
  const changed = Math.floor(MOTION_FRAME_SIZE * 0.1);
  const b = makeFrame(100, changed, 160);
  const ratio = frameDiffRatio(a, b, 25);
  assert.ok(Math.abs(ratio - changed / MOTION_FRAME_SIZE) < 1e-9);
});

test("FrameDiffDetector triggers after consecutive spikes and debounces end", () => {
  const events = [];
  const detector = new FrameDiffDetector({
    threshold: 0.05,
    pixelDelta: 25,
    debounceMs: 1500,
    minActiveFrames: 2,
    onMotion: (motion) => events.push(motion),
  });

  const base = makeFrame(100);
  const spikeA = makeFrame(100, Math.floor(MOTION_FRAME_SIZE * 0.1), 180);
  const spikeB = makeFrame(100, Math.floor(MOTION_FRAME_SIZE * 0.2), 180);

  detector.processFrame(base, 0);
  detector.processFrame(spikeA, 300);
  assert.deepEqual(events, [], "single spike should not trigger");

  detector.processFrame(spikeB, 600);
  assert.deepEqual(events, [true], "two consecutive spikes should trigger MOTION START");

  // Object leaves frame at t=900 (diff spikeB->base refreshes lastMotionSeenAt=900)
  detector.processFrame(base, 900);
  detector.processFrame(base, 2000);
  assert.deepEqual(events, [true], "should not emit MOTION END before debounceMs");

  // Quiet frame after debounceMs since last spike (900 + 1500 = 2400)
  detector.processFrame(base, 2500);
  assert.deepEqual(events, [true, false], "should emit MOTION END after debounceMs");
});

test("FrameDiffDetector ignores global light/IR flashes above maxRatio", () => {
  const events = [];
  const detector = new FrameDiffDetector({
    threshold: 0.05,
    pixelDelta: 25,
    maxRatio: 0.85,
    onMotion: (motion) => events.push(motion),
  });

  detector.processFrame(makeFrame(20), 0);
  detector.processFrame(makeFrame(200), 300);
  detector.processFrame(makeFrame(20), 600);
  assert.deepEqual(events, []);
});

test("validateCamera accepts RTSP motion config and validates motionRtspUrl host", () => {
  const cam = validateCamera({
    name: "Cam218",
    host: "192.168.1.218",
    port: 80,
    username: "admin",
    password: "code",
    rtspUrl: "rtsp://admin:code@192.168.1.218:554/h264/ch1/main/av_stream",
    motionSource: "rtsp",
    motionRtspUrl: "rtsp://admin:code@192.168.1.218:554/h264/ch1/sub/av_stream",
    motionFps: 4,
    motionThreshold: 0.04,
    motionPixelDelta: 30,
    motionDebounceMs: 2000,
  });
  assert.equal(cam.motionSource, "rtsp");
  assert.equal(cam.motionFps, 4);
  assert.equal(cam.motionThreshold, 0.04);
  assert.equal(cam.motionPixelDelta, 30);
  assert.equal(cam.motionDebounceMs, 2000);

  assert.throws(
    () =>
      validateCamera({
        name: "Bad",
        host: "192.168.1.218",
        port: 80,
        username: "admin",
        password: "code",
        rtspUrl: "rtsp://admin:code@192.168.1.218:554/stream",
        motionSource: "rtsp",
        motionRtspUrl: "rtsp://admin:code@192.168.1.99:554/sub",
      }),
    /motionRtspUrl must match/,
  );

  assert.throws(
    () =>
      validateCamera({
        name: "Bad",
        host: "192.168.1.218",
        port: 80,
        username: "admin",
        password: "code",
        rtspUrl: "rtsp://admin:code@192.168.1.218:554/stream",
        motionSource: "invalid",
      }),
    /motionSource/,
  );
});
