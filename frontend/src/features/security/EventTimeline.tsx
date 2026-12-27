import { useMemo } from "react";
import type { FirewallEvent } from "../../api/client";
import { eventOutcome, type OutcomeKind } from "../../utils/security";

const BARS = 48;
const KINDS: { kind: OutcomeKind; label: string }[] = [
  { kind: "blocked", label: "blocked" },
  { kind: "other", label: "other" },
  { kind: "passed", label: "passed" },
];

function stamp(at: number, withDate: boolean) {
  return new Date(at).toLocaleString([], withDate ? { dateStyle: "short", timeStyle: "short" } : { timeStyle: "medium" });
}

/** Loaded events over time, stacked by result. */
export function EventTimeline({ events }: { events: FirewallEvent[] }) {
  const { bars, first, last, max, totals } = useMemo(() => {
    const times = events.map((event) => new Date(event.received_at).getTime());
    const [from, to] = [Math.min(...times), Math.max(...times)];
    const counts = Array.from({ length: BARS }, () => ({ passed: 0, blocked: 0, other: 0 }));
    const sum = { passed: 0, blocked: 0, other: 0 };
    events.forEach((event, index) => {
      const { kind } = eventOutcome(event.action);
      counts[Math.min(BARS - 1, Math.floor(((times[index] - from) / Math.max(1, to - from)) * BARS))][kind] += 1;
      sum[kind] += 1;
    });
    return { bars: counts, first: from, last: to, totals: sum, max: Math.max(...counts.map((bar) => bar.passed + bar.blocked + bar.other)) };
  }, [events]);
  const days = new Date(first).toDateString() !== new Date(last).toDateString();
  const step = (last - first) / BARS;
  const summary = `${totals.passed} passed, ${totals.blocked} blocked, ${totals.other} other`;
  return (
    <div className="security-timeline">
      <div className="security-timeline-bars" role="img" aria-label={`Loaded events over time: ${summary}`}>
        {bars.map((bar, index) => {
          const parts = KINDS.filter(({ kind }) => bar[kind] > 0);
          const title = parts.length ? `${stamp(first + step * index, days)}: ${parts.map(({ kind, label }) => `${bar[kind]} ${label}`).join(", ")}` : undefined;
          return (
            <span key={index} title={title}>
              {parts.map(({ kind }) => <i key={kind} data-kind={kind} style={{ height: `${(bar[kind] / max) * 100}%` }} />)}
            </span>
          );
        })}
      </div>
      <div className="security-timeline-axis">
        <time dateTime={new Date(first).toISOString()}>{stamp(first, days)}</time>
        <span className="security-timeline-key">
          <span>{events.length} loaded events</span>
          {(["passed", "blocked", "other"] as const).map((kind) => totals[kind] > 0 && <span key={kind}><i data-swatch={kind} />{kind[0].toUpperCase() + kind.slice(1)}</span>)}
        </span>
        <time dateTime={new Date(last).toISOString()}>{stamp(last, days)}</time>
      </div>
    </div>
  );
}
