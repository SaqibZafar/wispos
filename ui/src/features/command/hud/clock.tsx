import { useSyncExternalStore } from "react";
import { useConnectivity } from "@/lib/connectivity";

/** One timer for everything that counts seconds, running only while something does. */
const listeners = new Set<() => void>();
let timer = 0;
let second = Math.floor(Date.now() / 1000);

function schedule() {
  timer = window.setTimeout(() => {
    second = Math.floor(Date.now() / 1000);
    for (const listener of [...listeners]) listener();
    if (listeners.size > 0) schedule();
  }, 1000 - (Date.now() % 1000));
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    second = Math.floor(Date.now() / 1000);
    schedule();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.clearTimeout(timer);
  };
}

const getSecond = () => second;
const useSecond = () => useSyncExternalStore(subscribe, getSecond, getSecond);

const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const DAY = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });

export function Clock() {
  const now = new Date(useSecond() * 1000);
  return (
    <time className="cmd-clock" dateTime={now.toISOString()} aria-label="Local time">
      <span>{TIME.format(now)}</span>
      <span className="cmd-clock__day">{DAY.format(now)}</span>
    </time>
  );
}

const pad = (value: number) => String(value).padStart(2, "0");

/** How long something has been running: 04:12, or 1:04:12 after an hour. During an outage it stops at the last moment known. */
export function Elapsed({ since }: { since: string }) {
  const now = useSecond();
  const { troubleSince } = useConnectivity();
  const until = troubleSince === null ? now : Math.floor(troubleSince / 1000);
  const seconds = Math.max(0, until - Math.floor(new Date(since).getTime() / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return <span className="cmd-figure">{hours > 0 ? `${hours}:${pad(minutes)}` : pad(minutes)}:{pad(seconds % 60)}</span>;
}
