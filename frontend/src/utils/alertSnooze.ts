import type { AlertSnooze } from "../api/client";

export function currentSnooze(snooze: AlertSnooze | null | undefined): AlertSnooze | null {
  return snooze && (snooze.until === null || Date.parse(snooze.until) > Date.now()) ? snooze : null;
}

export const clockTime = (date: Date) => date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function tomorrowMorning(): Date {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(8, 0, 0, 0);
  return date;
}

export function snoozeEnd(snooze: AlertSnooze): string {
  if (snooze.until === null) return "until it recovers";
  const end = new Date(snooze.until);
  const day = end.toDateString();
  if (day === new Date().toDateString()) return `until ${clockTime(end)}`;
  if (day === tomorrowMorning().toDateString()) return `until ${clockTime(end)} tomorrow`;
  return `until ${end.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
}
