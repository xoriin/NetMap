import type { ReactNode } from "react";
import { Copy, Filter, Globe, Plus } from "lucide-react";
import type { FirewallEvent, TopologyGroup } from "../../api/client";
import { EntityChip } from "../../components/EntityChip";
import { useToast } from "../../components/Toast";
import { groupChipFor, type ChipSource } from "../../utils/entityColor";
import { eventOutcome, eventService } from "../../utils/security";
import { hostName, LABELS, SOURCES, type Host } from "./EventHost";
import { OutcomeIcon } from "./OutcomeIcon";

function networkChip({ device, info }: Host, groups: TopologyGroup[]): ChipSource | null {
  if (device) return groupChipFor(device, groups);
  return info?.network ? { label: info.network.name, color: info.network.color, key: info.network.key } : null;
}

function describeHost({ ip, device, info }: Host, starts: boolean): ReactNode {
  const an = starts ? "An" : "an";
  if (!ip) return `${an} unknown address`;
  const address = <b>{ip}</b>;
  if (device || info?.name) return <b>{hostName({ ip, device, info })}</b>;
  switch (info?.kind) {
    case "unknown": return <>{an} unknown device ({address})</>;
    case "internet": return <>{address} on the internet</>;
    case "broadcast": return <>{starts ? "Every" : "every"} device on {info.network ? <b>{info.network.name}</b> : "the network"}</>;
    case "multicast": return <>{starts ? "A" : "a"} group of devices ({address})</>;
    case "unspecified": return `${starts ? "A" : "a"} device with no address yet`;
    default: return address;
  }
}

function deviceCell({ ip, device, info }: Host): ReactNode {
  if (device) return hostName({ ip, device, info });
  if (info?.kind === "named") return <>{info.name}{info.source && <small>{SOURCES[info.source]}</small>}</>;
  if (info?.kind === "unknown") return <span className="security-ends-unknown">{LABELS.unknown}</span>;
  return info ? LABELS[info.kind] : "-";
}

function networkCell(host: Host, groups: TopologyGroup[]): ReactNode {
  const chip = networkChip(host, groups);
  if (chip) return <EntityChip label={chip.label} color={chip.color} colorKey={chip.key} />;
  if (host.info?.kind === "unknown") return "Outside the ranges set in NetMap";
  return host.info?.country ? `Registered in ${host.info.country}` : "-";
}

export function EventDetails({ event, source, target, sameSource, groups, onShowOnMap, onAddDevice, onFilter }: {
  event: FirewallEvent;
  source: Host;
  target: Host;
  sameSource: { total: number; blocked: number; loaded: number };
  groups: TopologyGroup[];
  onShowOnMap: (deviceId: number) => void;
  onAddDevice?: (host: Host) => void;
  onFilter: (field: "src_ip" | "q", value: string) => void;
}) {
  const toast = useToast();
  const outcome = eventOutcome(event.action);
  const service = eventService(event);
  const ends = source.ip === target.ip ? [source] : [source, target];
  const direction = event.direction ? { in: "incoming", out: "outgoing" }[event.direction.toLowerCase()] ?? event.direction : null;
  const verb = { passed: "contacted", blocked: "tried to reach", other: "sent traffic to" }[outcome.kind];
  const known = service.detail !== null && service.name !== `Port ${event.dst_port}`;
  const means = event.dst_port !== null && !known ? ` on port ${event.dst_port}` : service.name !== "Unknown" ? ` using ${service.name}` : "";
  const at = new Date(event.received_at);
  const when = `${at.toLocaleDateString([], { day: "numeric", month: "long" })} at ${at.toLocaleTimeString([], { timeStyle: "medium" })}`;
  const rows: [string, ReactNode, ReactNode][] = [
    ["Device", deviceCell(source), deviceCell(target)],
    ["Address", source.ip ?? "-", target.ip ?? "-"],
    ["Port", event.src_port ?? "-", event.dst_port === null ? "-" : known ? `${event.dst_port} (${service.name})` : event.dst_port],
    ["Network", networkCell(source, groups), networkCell(target, groups)],
  ];
  const facts: [string, string][] = [
    ["Rule", event.rule_id || "Not given"],
    ["Interface", [event.interface, direction].filter(Boolean).join(", ") || "Not given"],
    ["Reason", event.reason || "Not given"],
    ["Reported by", event.source_host || "Not given"],
    ["Same source", event.src_ip ? `${sameSource.total} of ${sameSource.loaded} loaded events, ${sameSource.blocked} blocked` : "Not given"],
  ];

  async function copyLog() {
    try {
      await navigator.clipboard.writeText(event.raw_log);
      toast.success("Log copied");
    } catch {
      toast.error("Could not copy. Select the log text and copy it instead.");
    }
  }

  return (
    <div className="security-details">
      <div className={`security-story security-story--${outcome.kind}`}>
        <span className="security-story-mark"><OutcomeIcon kind={outcome.kind} size={18} /></span>
        <div>
          <p>{describeHost(source, true)} {verb} {describeHost(target, false)}{means}.</p>
          {outcome.kind === "other"
            ? <small>{event.action ? <>The firewall logged it as <strong>{outcome.label}</strong> on {when}.</> : <>The firewall did not say what it did with it. Logged on {when}.</>}</small>
            : <small>The firewall <strong>{outcome.kind === "passed" ? "allowed" : outcome.label.toLowerCase()}</strong> it on {when}.</small>}
        </div>
      </div>
      <div className="security-details-body">
        <div className="nm-table-wrap">
          <table className="nm-table security-ends">
            <colgroup><col className="security-label-col" /><col /><col /></colgroup>
            <thead><tr><th scope="col">Traffic</th><th scope="col">From</th><th scope="col">To</th></tr></thead>
            <tbody>
              {rows.map(([label, from, to]) => <tr key={label}><th scope="row">{label}</th><td>{from}</td><td>{to}</td></tr>)}
              <tr><th scope="row">Protocol</th><td colSpan={2}>{event.protocol?.toUpperCase() || "Not given"}</td></tr>
            </tbody>
          </table>
        </div>
        <div className="nm-table-wrap">
          <table className="nm-table security-facts">
            <colgroup><col className="security-label-col" /><col /></colgroup>
            <thead><tr><th scope="col" colSpan={2}>Firewall</th></tr></thead>
            <tbody>{facts.map(([label, value]) => <tr key={label}><th scope="row">{label}</th><td>{value}</td></tr>)}</tbody>
          </table>
        </div>
      </div>
      <div className="security-details-actions">
        {ends.map((host) => host.device && (
          <button key={host.ip} type="button" className="nm-btn nm-btn--sm nm-btn--secondary" onClick={() => onShowOnMap(host.device!.id)}>
            <Globe size={14} aria-hidden="true" />Show {hostName(host)} on map
          </button>
        ))}
        {onAddDevice && ends.map((host) => !host.device && host.info && (host.info.kind === "unknown" || (host.info.kind === "named" && host.info.source !== "public")) && (
          <button key={host.ip} type="button" className="nm-btn nm-btn--sm nm-btn--secondary" onClick={() => onAddDevice(host)}>
            <Plus size={14} aria-hidden="true" />Add {hostName(host)} as a device
          </button>
        ))}
        {event.src_ip && (
          <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" onClick={() => onFilter("src_ip", event.src_ip!)}>
            <Filter size={14} aria-hidden="true" />Only this source
          </button>
        )}
        {event.rule_id && (
          <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" onClick={() => onFilter("q", event.rule_id!)}>
            <Filter size={14} aria-hidden="true" />Only this rule
          </button>
        )}
      </div>
      <div className="nm-table-wrap security-log">
        <div>
          <span>Raw log</span>
          <button type="button" className="nm-btn nm-btn--sm nm-btn--ghost" aria-label="Copy raw log" onClick={() => void copyLog()}>
            <Copy size={14} aria-hidden="true" />Copy
          </button>
        </div>
        <pre className="raw-log">{event.raw_log}</pre>
      </div>
    </div>
  );
}
