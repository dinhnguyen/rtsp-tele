import { DateTime } from "luxon";
import type { NotifySchedule } from "./config.js";

const NOTIFY_TIMEZONE = "Asia/Ho_Chi_Minh";

function parseTime(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function isWithinNotifyWindow(schedule: NotifySchedule | undefined, now: DateTime): boolean {
  if (!schedule?.enabled || schedule.days.length === 0) return false;
  const start = parseTime(schedule.start);
  const end = parseTime(schedule.end);
  if (start === null || end === null || start === end) return false;
  const current = now.hour * 60 + now.minute;
  const weekday = now.weekday;
  const previousWeekday = weekday === 1 ? 7 : weekday - 1;
  if (start < end) {
    return schedule.days.includes(weekday) && current >= start && current < end;
  }
  return (
    (schedule.days.includes(weekday) && current >= start) ||
    (schedule.days.includes(previousWeekday) && current < end)
  );
}

export function isNotificationPaused(
  camera: { notificationsPaused?: boolean; notifySchedule?: NotifySchedule },
  now: DateTime = DateTime.now().setZone(NOTIFY_TIMEZONE),
): boolean {
  if (camera.notificationsPaused) return true;
  const schedule = camera.notifySchedule;
  if (!schedule?.enabled) return false;
  return !isWithinNotifyWindow(schedule, now);
}
