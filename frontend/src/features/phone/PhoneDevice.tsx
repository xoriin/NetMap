import { useState } from "react";
import { ChevronRight, Monitor, Pause, Play, Plug, Shield, Star, Terminal, Trash2 } from "lucide-react";
import type { Device, DeviceMonitorSummary, DevicePayload, DeviceSecurityEventSummary, Relationship, Site, SnmpProfile } from "../../api/client";
import { CopyButton } from "../../components/CopyButton";
import { HeartbeatBar } from "../../components/HeartbeatBar";
import { TableSkeleton } from "../../components/Skeleton";
import { SnoozeAlerts } from "../../components/SnoozeAlerts";
import { clockTime, currentSnooze, snoozeEnd } from "../../utils/alertSnooze";
import { buildDevicePayload } from "../../utils/device";
import type { DeviceHealth } from "../../utils/deviceHealth";
import { deviceLabel, formatDeviceTypeLabel, formatLinkSpeed } from "../../utils/format";
import { monitoredHostname } from "../../utils/monitorTarget";
import { connectHost, remoteAccessFor, sshLink, visibleRemoteAccess } from "../../utils/remoteAccess";
import { DeviceActivity } from "../devices/DeviceActivity";
import { RemoteAccessModal, downloadRdp, useRemotePorts } from "../devices/RemoteAccess";
import { useDeviceSnooze } from "../devices/useDeviceSnooze";
import { PhoneRow } from "./PhoneRow";
import { phoneDeviceState, phoneDeviceValue } from "./phoneDevices";

const SHOWN = 5;

export type PhoneDeviceProps = {
  accessToken: string;
  busy: boolean;
  canViewSecurity: boolean;
  canWrite: boolean;
  device: Device;
  devices: Device[];
  favourite: boolean;
  groupLabelFor: (device: Device) => string | undefined;
  healthFor: (device: Device) => DeviceHealth;
  relationships: Relationship[];
  securityLoading: boolean;
  securitySummary: DeviceSecurityEventSummary | null;
  sites: Site[];
  snmpProfiles: SnmpProfile[];
  summaries: Map<number, DeviceMonitorSummary>;
  onDelete: () => void;
  onSubmit: (payload: DevicePayload) => void;
  onToggleFavourite: (deviceId: number) => void;
};

export function PhoneDeviceActivity({ securityLoading, securitySummary }: Pick<PhoneDeviceProps, "securityLoading" | "securitySummary">) {
  return (
    <div className="phone-card device-security-panel">
      {securityLoading ? <TableSkeleton rows={6} columns={2} />
        : securitySummary ? <DeviceActivity summary={securitySummary} />
        : <p className="phone-empty">No firewall events for this device.</p>}
    </div>
  );
}

export function PhoneDevice({
  accessToken, busy, canViewSecurity, canWrite, device, devices, favourite, groupLabelFor, healthFor, relationships, sites, snmpProfiles, summaries,
  onDelete, onSubmit, onToggleFavourite,
}: PhoneDeviceProps) {
  const [allLinks, setAllLinks] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const health = healthFor(device);
  const summary = summaries.get(device.id);
  const { snooze, onSnooze, onEnd } = useDeviceSnooze(accessToken, device.id, health);
  const activeSnooze = currentSnooze(snooze);
  const ports = useRemotePorts(accessToken, device);
  const connect = visibleRemoteAccess(device, ports);
  const access = remoteAccessFor(device, ports);
  const host = connectHost(device);

  const down = health === "offline";
  const group = groupLabelFor(device);
  const beats = summary?.heartbeat.slice(-48) ?? [];
  const beatHealth = summary?.heartbeat_health.slice(-48) ?? [];
  const failed = beatHealth.filter((beat) => beat === "unhealthy").length;
  const numbers = [
    [summary?.avg_rtt_24h != null && `${summary.avg_rtt_24h.toFixed(1)} ms`, "Average, 24 h"],
    [summary?.compliance_24h != null && `${(summary.compliance_24h * 100).toFixed(summary.compliance_24h < 1 ? 1 : 0)}%`, device.expected_status === "offline" ? "As expected, 24 h" : "Uptime, 24 h"],
  ].filter(([value]) => value);

  const byId = new Map(devices.map((item) => [item.id, item]));
  const links = relationships.flatMap((link) => {
    if (link.source_device_id !== device.id && link.target_device_id !== device.id) return [];
    const other = byId.get(link.source_device_id === device.id ? link.target_device_id : link.source_device_id);
    return other ? [{ id: link.id, other, health: healthFor(other), speed: formatLinkSpeed(link.link_speed_mbps ?? null) }] : [];
  }).sort((a, b) => Number(b.health === "offline") - Number(a.health === "offline")
    || deviceLabel(a.other).localeCompare(deviceLabel(b.other), undefined, { numeric: true, sensitivity: "base" }));

  const hostname = monitoredHostname(device);
  // The summary may still describe the previous hostname after an edit.
  const lookup = summary && monitoredHostname(summary) === hostname ? summary : device;
  const site = sites.find((item) => item.id === device.site_id);
  const details = ([
    ["IP address", device.ip_address, true],
    ["Hostname", device.hostname, true],
    ["MAC address", device.mac_address, true],
    ["Monitored by", hostname],
    ["Current address", hostname && (lookup.monitor_resolution_error ? "Lookup failed" : lookup.monitor_resolved_ip ?? "Not checked yet")],
    ["Type", device.device_type && formatDeviceTypeLabel(device.device_type)],
    ["Vendor", device.vendor],
    ["OS", device.os],
    ["Network", group],
    ["Subnet", device.subnet],
    ["Location", site && (site.display_name ?? site.name)],
    ["SNMP profile", snmpProfiles.find((profile) => profile.id === device.snmp_profile_id)?.name],
    ["Tags", device.tags.join(", ")],
    ["Notes", device.notes],
  ] as [string, string | null | undefined, boolean?][]).filter(([, value]) => value);

  const monitoring = !["paused", "disabled"].includes(health);
  const hasActions = canWrite || (host && (connect.ssh || connect.rdp));

  return (
    <>
      <section className={`phone-card${down ? " phone-card--down" : ""}`} aria-label="Status">
        <div className={`phone-state phone-state--${health}`}>
          <h2>{phoneDeviceState(device, health, summary)}</h2>
          <p>{[device.ip_address, group, summary?.last_checked && `checked ${clockTime(new Date(summary.last_checked))}`].filter(Boolean).join(" · ")}</p>
          {activeSnooze && <p>Alerts snoozed {snoozeEnd(activeSnooze)}</p>}
        </div>
        {beats.length > 0 && (
          <div className="phone-beats" role="img" aria-label={`Last ${beats.length} checks, ${failed} failed`}>
            <HeartbeatBar beats={beats} health={beatHealth} size="lg" />
          </div>
        )}
        {numbers.length > 0 && (
          <dl className="phone-numbers">
            {numbers.map(([value, label]) => <div key={String(label)}><dd>{value}</dd><dt>{label}</dt></div>)}
          </dl>
        )}
      </section>

      {hasActions && (
        <div className="phone-actions">
          {host && connect.ssh && <a className="nm-btn nm-btn--secondary" href={sshLink(host, access)}><Terminal size={16} aria-hidden="true" />SSH</a>}
          {host && connect.rdp && <button type="button" className="nm-btn nm-btn--secondary" onClick={() => downloadRdp(device, host, access)}><Monitor size={16} aria-hidden="true" />RDP</button>}
          {canWrite && monitoring && (
            <SnoozeAlerts snooze={snooze} down={down || Boolean(summary?.latest_port_results.some((port) => !port.open))} onSnooze={onSnooze} onEnd={onEnd} />
          )}
          {canWrite && (
            <button type="button" className="nm-btn nm-btn--secondary" disabled={busy} onClick={() => onSubmit(buildDevicePayload(device, { monitoring_paused: !device.monitoring_paused }))}>
              {device.monitoring_paused ? <><Play size={16} aria-hidden="true" />Resume</> : <><Pause size={16} aria-hidden="true" />Pause</>}
            </button>
          )}
        </div>
      )}

      {links.length > 0 && (
        <section className="phone-card" aria-label="Connected to">
          <h2>Connected to</h2>
          {links.slice(0, allLinks ? links.length : SHOWN).map((link) => (
            <PhoneRow key={link.id} className="phone-row--short" href={`/inventory#device-${link.other.id}`} title={deviceLabel(link.other)} down={link.health === "offline"}
              lead={<span className={`dash-status-dot dash-status-dot--${link.health}`} aria-hidden="true" />}
              value={link.health === "offline" ? phoneDeviceValue(link.other, link.health, summaries.get(link.other.id)) : link.speed} />
          ))}
          {!allLinks && links.length > SHOWN && (
            <button type="button" className="phone-row phone-row--short" onClick={() => setAllLinks(true)}><span className="phone-row-text"><strong>Show all {links.length}</strong></span></button>
          )}
        </section>
      )}

      <section className="phone-card" aria-label="Details">
        <h2>Details</h2>
        <dl className="phone-facts">
          {details.map(([label, value, copy]) => (
            <div key={label}><dt>{label}</dt><dd>{value}</dd>{copy && value && <CopyButton value={value} label={label} />}</div>
          ))}
        </dl>
      </section>

      {(canViewSecurity || canWrite) && (
        <div className="phone-card">
          {canViewSecurity && (
            <PhoneRow className="phone-row--short" href={`/inventory#device-${device.id}-activity`} title="Firewall activity" lead={<Shield className="phone-row-icon" size={18} aria-hidden="true" />} />
          )}
          {canWrite && (
            <button type="button" className="phone-row phone-row--short" disabled={busy} onClick={() => setRemoteOpen(true)}>
              <Plug className="phone-row-icon" size={18} aria-hidden="true" />
              <span className="phone-row-text"><strong>Remote access</strong></span>
              <ChevronRight className="phone-row-open" size={18} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      <div className="phone-actions">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={() => onToggleFavourite(device.id)}>
          <Star size={16} fill={favourite ? "currentColor" : "none"} aria-hidden="true" />{favourite ? "Remove from favourites" : "Add to favourites"}
        </button>
        {canWrite && <button type="button" className="nm-btn nm-btn--danger" disabled={busy} onClick={onDelete}><Trash2 size={16} aria-hidden="true" />Delete</button>}
      </div>

      {remoteOpen && (
        <RemoteAccessModal device={device} ports={ports} onCancel={() => setRemoteOpen(false)}
          onSave={(remote_access) => { setRemoteOpen(false); onSubmit(buildDevicePayload(device, { remote_access })); }} />
      )}
    </>
  );
}
