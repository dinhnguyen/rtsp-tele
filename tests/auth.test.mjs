import test from "node:test";
import assert from "node:assert/strict";
import { LoginLimiter, parseCookies, safeEqual, signSession, verifySession } from "../dist/auth.js";

test("signSession and verifySession accept a valid unexpired session", () => {
  const token = signSession("secret", 2000);
  assert.equal(verifySession("secret", token, 1000), true);
});

test("verifySession rejects expired session", () => {
  const token = signSession("secret", 1000);
  assert.equal(verifySession("secret", token, 1000), false);
  assert.equal(verifySession("secret", token, 2000), false);
});

test("verifySession rejects tampered or malformed token", () => {
  const token = signSession("secret", 5000);
  const [expiry, sig] = token.split(".");
  assert.equal(verifySession("secret", `${expiry}.${sig.slice(0, -1)}0`, 1000), false);
  assert.equal(verifySession("other", token, 1000), false);
  assert.equal(verifySession("secret", "garbage", 1000), false);
  assert.equal(verifySession("secret", undefined, 1000), false);
});

test("safeEqual compares strings", () => {
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abd"), false);
  assert.equal(safeEqual("abc", "abcd"), false);
});

test("LoginLimiter blocks after 5 failures and unblocks after window", () => {
  const limiter = new LoginLimiter(5, 60_000);
  for (let i = 0; i < 5; i++) limiter.recordFailure("1.2.3.4", 1000);
  assert.equal(limiter.isBlocked("1.2.3.4", 1000), true);
  assert.equal(limiter.isBlocked("5.6.7.8", 1000), false);
  assert.equal(limiter.isBlocked("1.2.3.4", 70_000), false);
  limiter.reset("1.2.3.4");
  assert.equal(limiter.isBlocked("1.2.3.4", 1000), false);
});

test("parseCookies parses pairs and ignores malformed", () => {
  const cookies = parseCookies("session=abc.def; other=1; broken; =empty; spaced= hello");
  assert.equal(cookies.session, "abc.def");
  assert.equal(cookies.other, "1");
  assert.equal(cookies.broken, undefined);
  assert.equal(cookies.spaced, "hello");
  assert.deepEqual(parseCookies(undefined), {});
});
