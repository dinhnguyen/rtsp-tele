import test from "node:test";
import assert from "node:assert/strict";
import { DateTime } from "luxon";
import { isNotificationPaused, isWithinNotifyWindow } from "../dist/schedule.js";

test("isWithinNotifyWindow matches same-day ranges on selected weekdays", () => {
  const schedule = { enabled: true, days: [1], start: "22:00", end: "23:30" };
  assert.equal(isWithinNotifyWindow(schedule, DateTime.fromISO("2026-12-21T22:00:00")), true);
  assert.equal(isWithinNotifyWindow(schedule, DateTime.fromISO("2026-12-21T23:29:00")), true);
  assert.equal(isWithinNotifyWindow(schedule, DateTime.fromISO("2026-12-21T23:30:00")), false);
  assert.equal(isWithinNotifyWindow(schedule, DateTime.fromISO("2026-12-21T21:59:00")), false);
  assert.equal(isWithinNotifyWindow(schedule, DateTime.fromISO("2026-12-22T22:30:00")), false);
});

test("isWithinNotifyWindow spans midnight from the selected day", () => {
  const schedule = { enabled: true, days: [5], start: "22:00", end: "06:00" };
  assert.equal(isWithinNotifyWindow(schedule, DateTime.fromISO("2026-12-25T23:00:00")), true);
  assert.equal(isWithinNotifyWindow(schedule, DateTime.fromISO("2026-12-26T05:59:00")), true);
  assert.equal(isWithinNotifyWindow(schedule, DateTime.fromISO("2026-12-26T06:00:00")), false);
  assert.equal(isWithinNotifyWindow(schedule, DateTime.fromISO("2026-12-25T21:59:00")), false);
  assert.equal(isWithinNotifyWindow(schedule, DateTime.fromISO("2026-12-26T23:00:00")), false);
});

test("isWithinNotifyWindow carries Sunday selection into Monday early hours", () => {
  const schedule = { enabled: true, days: [7], start: "22:00", end: "06:00" };
  assert.equal(isWithinNotifyWindow(schedule, DateTime.fromISO("2026-12-27T23:00:00")), true);
  assert.equal(isWithinNotifyWindow(schedule, DateTime.fromISO("2026-12-28T05:00:00")), true);
  assert.equal(isWithinNotifyWindow(schedule, DateTime.fromISO("2026-12-28T06:00:00")), false);
});

test("isNotificationPaused turns notifications off outside the active window", () => {
  const schedule = { enabled: true, days: [1], start: "09:00", end: "17:00" };
  assert.equal(
    isNotificationPaused({ notificationsPaused: false, notifySchedule: schedule }, DateTime.fromISO("2026-12-21T10:00:00")),
    false,
  );
  assert.equal(
    isNotificationPaused({ notificationsPaused: false, notifySchedule: schedule }, DateTime.fromISO("2026-12-21T18:00:00")),
    true,
  );
  assert.equal(
    isNotificationPaused({ notificationsPaused: false, notifySchedule: schedule }, DateTime.fromISO("2026-12-22T10:00:00")),
    true,
  );
});

test("isNotificationPaused honors manual pause and disabled schedule", () => {
  const disabled = { enabled: false, days: [1], start: "22:00", end: "06:00" };
  assert.equal(
    isNotificationPaused({ notificationsPaused: true, notifySchedule: disabled }, DateTime.fromISO("2026-12-21T12:00:00")),
    true,
  );
  assert.equal(
    isNotificationPaused({ notificationsPaused: false, notifySchedule: disabled }, DateTime.fromISO("2026-12-21T23:00:00")),
    false,
  );
});
