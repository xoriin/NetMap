import type { CorrelatedFirewallEvent, DeviceSecurityEventSummary } from "../../api/client";
import { StackBar } from "../../components/Charts";
import { EventList, type EventTone } from "../../components/EventList";

const BLOCKED = new Set(["block", "deny", "drop"]);
const PASSED = new Set(["pass", "allow", "accept"]);

function outcome(action: string | null): { label: string; tone: EventTone } {
  const name = (action ?? "").trim();
  if (BLOCKED.has(name.toLowerCase())) return { label: "Blocked", tone: "offline" };
  if (PASSED.has(name.toLowerCase())) return { label: "Passed", tone: "online" };
  return { label: name ? name[0].toUpperCase() + name.slice(1) : "Unknown action", tone: "unknown" };
}

function describe(event: CorrelatedFirewallEvent) {
  const { label, tone } = outcome(event.action);
  const [source, target] = [event.src_ip ?? "Unknown address", event.dst_ip ?? "Unknown address"];
  const direction = { source: "Outgoing", destination: "Incoming", both: null, unknown: null }[event.relation];
  const title = event.relation === "source" ? target : event.relation === "destination" ? source : `${source} → ${target}`;
  const service = [event.protocol?.toUpperCase(), event.dst_port].filter(Boolean).join(" ");
  return { tone, title, detail: [label, direction, service].filter(Boolean).join(" · ") };
}

function eventTime(value: string) {
  const at = new Date(value);
  const time = at.toLocaleTimeString([], { timeStyle: "medium" });
  return at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString([], { dateStyle: "short" })}, ${time}`;
}

/** Firewall events for one device. The same event several times in a row is shown once with a count. */
export function DeviceActivity({ summary }: { summary: DeviceSecurityEventSummary }) {
  const { blocked_count: blocked, passed_count: passed, total_count: total, window_hours: hours } = summary;
  if (total === 0 && summary.events.length === 0) return <p className="tool-note device-activity-empty">No events in the last {hours} hours.</p>;
  const runs: (ReturnType<typeof describe> & { id: number; at: string; times: number })[] = [];
  for (const event of summary.events) {
    const row = describe(event);
    const last = runs[runs.length - 1];
    if (last && last.title === row.title && last.detail === row.detail) last.times += 1;
    else runs.push({ ...row, id: event.id, at: event.received_at, times: 1 });
  }
  const other = total - blocked - passed;
  return (
    <>
      <div className="device-activity-summary">
        <div className="device-activity-total"><span><strong>{total.toLocaleString()}</strong> events</span><span>Last {hours} hours</span></div>
        <StackBar label="Firewall events" of="of events" items={[
          { label: "Passed", value: passed, color: "--nm-success" },
          { label: "Blocked", value: blocked, color: "--nm-danger" },
          ...(other > 0 ? [{ label: "Other", value: other, color: "--nm-text-faint" }] : []),
        ]} />
      </div>
      <h4 className="device-activity-title">Latest events</h4>
      <EventList empty="No recent events." rows={runs.map(({ id, tone, title, detail, at, times }) => ({
        key: id, tone, detail, time: eventTime(at), dateTime: at,
        title: times > 1 ? <>{title} <span className="device-activity-times" title={`${times} times in a row`}>×{times}</span></> : title,
      }))} />
    </>
  );
}
