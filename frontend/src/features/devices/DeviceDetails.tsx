import { useState, useEffect, useId, useRef } from "react";
import { Network, Pencil, Activity, MapPin } from "lucide-react";
import {
  IconServer,
  IconFingerprint,
  IconBuildingStore,
  IconDeviceDesktop,
  IconTerminal2,
  IconPalette,
  IconMap,
  IconRoute,
  IconTag,
  IconNote,
  IconCalendar,
  IconGauge,
} from "@tabler/icons-react";
import { TableSkeleton } from "../../components/Skeleton";
import {
  type Device,
  type DeviceLiveStatus,
  type DeviceMonitorSummary,
  type DevicePayload,
  type DeviceIcon,
  type DeviceTypeOption,
  type SnmpEnrichmentPreview,
  type SnmpProfile,
  type TopologyGroup,
  type Site,
  type DeviceSecurityEventSummary,
  type AlertSnooze,
  api,
} from "../../api/client";
import { deviceLabel, statusColor, formatDeviceTypeLabel, deviceVlanDisplay, formatEventTime } from "../../utils/format";
import { MonitorTargetModal } from "./MonitorTargetFields";
import { visibleRemoteAccess } from "../../utils/remoteAccess";
import { RemoteAccessModal, RemoteAccessRow, useRemotePorts } from "./RemoteAccess";
import { lastFoundText, lookupAge, monitoredHostname } from "../../utils/monitorTarget";
import { buildDevicePayload, isDeviceMonitoringPaused } from "../../utils/device";
import { deviceTypeChipFor, groupChipFor, siteChipFor } from "../../utils/entityColor";
import { EntityChip } from "../../components/EntityChip";
import { deviceTypeOptions } from "../../constants";
import { deviceTypeIconMap } from "../../icons";
import { DeviceTypeIcon } from "../../components/DeviceTypeIcon";
import { editableField, useEditableFieldFocus } from "../../utils/editableField";
import { SnoozeAlerts } from "../../components/SnoozeAlerts";
import { useToast } from "../../components/Toast";
import { currentSnooze, snoozeEnd } from "../../utils/alertSnooze";
import { CopyButton } from "../../components/CopyButton";

export function DeviceDetails({
  canViewSecurity,
  canWrite,
  device,
  deviceTypes,
  disabled,
  groups,
  accessToken,
  hideHeading,
  snmpProfiles,
  sites,
  onGraphChange,
  liveStatus,
  monitorSummary,
  onDelete,
  onClone,
  onSubmit,
  securityLoading,
  securitySummary,
}: {
  canViewSecurity: boolean;
  canWrite: boolean;
  device: Device;
  deviceTypes?: DeviceTypeOption[];
  disabled: boolean;
  groups: TopologyGroup[];
  accessToken: string;
  hideHeading?: boolean;
  snmpProfiles: SnmpProfile[];
  sites: Site[];
  liveStatus: DeviceLiveStatus | null;
  monitorSummary?: DeviceMonitorSummary | null;
  onDelete?: () => void;
  onClone?: () => void;
  onSubmit: (payload: DevicePayload) => Promise<void>;
  onGraphChange: () => Promise<void>;
  securityLoading: boolean;
  securitySummary: DeviceSecurityEventSummary | null;
}) {
  const remotePorts = useRemotePorts(accessToken, device);
  const connectVisible = visibleRemoteAccess(device, remotePorts);
  const connectHidden = remotePorts !== null && !connectVisible.ssh && !connectVisible.rdp;
  const typeOptions = deviceTypes && deviceTypes.length > 0
    ? deviceTypes
    : deviceTypeOptions.map((value) => ({ value, label: formatDeviceTypeLabel(value), icon: value === "other" ? "device" : value }));
  const [editingField, setEditingField] = useState<string | null>(null);
  const [fieldDraft, setFieldDraft] = useState<string>("");
  const [activeTab, setActiveTab] = useState<"details" | "activity">("details");
  const [snmpPreview, setSnmpPreview] = useState<SnmpEnrichmentPreview | null>(null);
  const [snmpBusy, setSnmpBusy] = useState(false);
  const [snmpError, setSnmpError] = useState<string | null>(null);
  const committingRef = useRef(false);
  const { listRef } = useEditableFieldFocus(editingField);
  const hintId = useId();
  const toast = useToast();

  useEffect(() => {
    setEditingField(null);
    setFieldDraft("");
    setActiveTab("details");
    setSnmpPreview(null);
    setSnmpError(null);
    committingRef.current = false;
  }, [device.id]);

  function startEdit(field: string, currentValue: string) {
    if (!canWrite || disabled || editingField === field) return;
    setEditingField(field);
    setFieldDraft(currentValue);
  }

  async function commitField(overrides: Partial<DevicePayload>) {
    if (committingRef.current) return;
    committingRef.current = true;
    setEditingField(null);
    setFieldDraft("");
    try {
      await onSubmit(buildDevicePayload(device, overrides));
    } finally {
      committingRef.current = false;
    }
  }

  function cancelEdit() {
    setEditingField(null);
    setFieldDraft("");
  }

  const editHint = canWrite && !disabled;
  const editable = (field: string, value: string) => editableField(editHint, () => startEdit(field, value), field, hintId);
  const monitoringPaused = isDeviceMonitoringPaused(device);
  const monitorHostname = monitoredHostname(device);
  // The monitoring summary refreshes more often, but may still describe the previous hostname after an edit.
  const monitorInfo = monitorSummary && monitoredHostname(monitorSummary) === monitorHostname ? monitorSummary : device;
  const observedStatus = monitorSummary?.status ?? liveStatus?.status ?? device.monitor_status ?? device.status;
  const monitorHealth = monitoringPaused ? "paused" : (monitorSummary?.health_status ?? observedStatus);
  const dotStatus = monitorHealth;
  const [snooze, setSnooze] = useState<AlertSnooze | null>(null);
  const activeSnooze = currentSnooze(snooze);
  useEffect(() => {
    let stale = false;
    api.getDeviceSnooze(accessToken, device.id).then((value) => { if (!stale) setSnooze(value); }).catch(() => { if (!stale) setSnooze(null); });
    return () => { stale = true; };
  }, [accessToken, device.id, monitorHealth]);
  const changeSnooze = async (change: () => Promise<AlertSnooze | null>) => {
    try {
      setSnooze(await change());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change the snooze");
    }
  };
  const latestRtt = monitorSummary && monitorSummary.rtt_sparkline.length > 0
    ? monitorSummary.rtt_sparkline[monitorSummary.rtt_sparkline.length - 1]
    : liveStatus?.latency_ms ?? null;
  const assignedSnmpProfile = snmpProfiles.find((profile) => profile.id === device.snmp_profile_id) ?? null;
  const groupChip = groupChipFor(device, groups);
  const siteChip = siteChipFor(device, sites);
  const typeChip = deviceTypeChipFor(device.device_type, deviceTypes ?? []);

  async function previewSnmpEnrichment() {
    setSnmpBusy(true);
    setSnmpError(null);
    try {
      setSnmpPreview(await api.previewSnmpArpEnrichment(accessToken, device.id));
    } catch (err) {
      setSnmpError(err instanceof Error ? err.message : "SNMP enrichment failed");
    } finally {
      setSnmpBusy(false);
    }
  }

  async function applySnmpEnrichment() {
    setSnmpBusy(true);
    setSnmpError(null);
    try {
      const result = await api.applySnmpArpEnrichment(accessToken, device.id);
      setSnmpPreview(null);
      await onGraphChange();
      setSnmpError(`Applied SNMP updates to ${result.updated} device${result.updated === 1 ? "" : "s"}.`);
    } catch (err) {
      setSnmpError(err instanceof Error ? err.message : "SNMP enrichment failed");
    } finally {
      setSnmpBusy(false);
    }
  }

  return (
    <div>
      {!hideHeading && (
        <div className="details-heading">
          <span className={`status-dot ${dotStatus}`} />
          <div className="details-heading-body">
            <div className="details-heading-title-row">
              <h3>{deviceLabel(device)}</h3>
              {!monitoringPaused && observedStatus !== "unknown" && (
                <span className={`details-live-badge details-live-badge--${monitorHealth}`}>
                  <span className="details-live-dot" />
                  {monitorSummary ? monitorHealth : observedStatus}
                  {latestRtt != null && (
                    <span className="details-live-rtt">{latestRtt.toFixed(1)} ms</span>
                  )}
                </span>
              )}
              {monitoringPaused && (
                <span className="details-live-badge" style={{ opacity: 0.7 }}>
                  {device.monitoring_paused ? "monitoring paused" : device.lifecycle}
                </span>
              )}
              {canWrite && !disabled && (
                <button
                  type="button"
                  className="nm-btn nm-btn--sm nm-btn--secondary"
                  title={device.monitoring_paused ? "Resume monitoring for this device" : "Pause monitoring for this device"}
                  onClick={() => void commitField({ monitoring_paused: !device.monitoring_paused })}
                >
                  {device.monitoring_paused ? "Resume" : "Pause"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {editingField === "monitor_target" && (
        <MonitorTargetModal
          accessToken={accessToken}
          initial={{ target: device.monitor_target ?? "ip", hostname: device.monitor_hostname ?? "" }}
          inventoryHostname={device.hostname ?? ""}
          savedIp={device.ip_address}
          onCancel={cancelEdit}
          onSave={(overrides) => void commitField(overrides)}
        />
      )}

      {editingField === "remote_access" && (
        <RemoteAccessModal device={device} ports={remotePorts} onCancel={cancelEdit} onSave={(remote_access) => void commitField({ remote_access })} />
      )}

      <div className="device-detail-tabs">
        <button type="button" className={`device-detail-tab${activeTab === "details" ? " active" : ""}`} onClick={() => setActiveTab("details")}>Details</button>
        {canViewSecurity && (
          <button type="button" className={`device-detail-tab device-detail-tab--right${activeTab === "activity" ? " active" : ""}`} onClick={() => setActiveTab("activity")}>Activity</button>
        )}
      </div>

      {activeTab === "details" && (<>
      <dl ref={listRef}>
        <dt><span className="details-field-icon"><Pencil size={12} /></span>Display name</dt>
        <dd
          {...editable("display_name", device.display_name ?? "")}
        >
          {editingField === "display_name" ? (
            <input
              autoFocus
              className="details-inline-input"
              value={fieldDraft}
              onChange={(e) => setFieldDraft(e.target.value)}
              onBlur={() => { if (!committingRef.current) void commitField({ display_name: fieldDraft.trim() || null }); }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitField({ display_name: fieldDraft.trim() || null });
                if (e.key === "Escape") cancelEdit();
              }}
            />
          ) : (device.display_name || "Not set")}
        </dd>
        <dt><span className="details-field-icon"><IconServer size={12} /></span>Hostname</dt>
        <dd
          {...editable("hostname", device.hostname ?? "")}
        >
          {editingField === "hostname" ? (
            <input
              autoFocus
              className="details-inline-input"
              value={fieldDraft}
              onChange={(e) => setFieldDraft(e.target.value)}
              onBlur={() => { if (!committingRef.current) void commitField({ hostname: fieldDraft.trim() || null }); }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitField({ hostname: fieldDraft.trim() || null });
                if (e.key === "Escape") cancelEdit();
              }}
            />
          ) : device.hostname ? (
            <span className="details-copy-row"><span>{device.hostname}</span><CopyButton value={device.hostname} label="hostname" /></span>
          ) : "Not set"}
        </dd>
        <dt><span className="details-field-icon"><Network size={12} /></span>IP address</dt>
        <dd
          {...editable("ip_address", device.ip_address ?? "")}
        >
          {editingField === "ip_address" ? (
            <input
              autoFocus
              className="details-inline-input"
              value={fieldDraft}
              onChange={(e) => setFieldDraft(e.target.value)}
              onBlur={() => { if (!committingRef.current) void commitField({ ip_address: fieldDraft.trim() || null }); }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitField({ ip_address: fieldDraft.trim() || null });
                if (e.key === "Escape") cancelEdit();
              }}
            />
          ) : device.ip_address ? (
            <span className="details-copy-row"><span className="nm-ip">{device.ip_address}</span><CopyButton value={device.ip_address} label="IP address" /></span>
          ) : "Not set"}
        </dd>
        <RemoteAccessRow device={device} ports={remotePorts} canEdit={editHint} onEdit={() => startEdit("remote_access", "")} />
        <dt><span className="details-field-icon"><Activity size={12} /></span>Monitored by</dt>
        <dd {...editable("monitor_target", "")}>{monitorHostname ?? "IP address"}</dd>
        {monitorHostname && (
          <>
            <dt><span className="details-field-icon"><Network size={12} /></span>Current address</dt>
            <dd className="details-monitor-value">
              {monitorInfo.monitor_resolution_error ? (
                <>
                  <span title={monitorInfo.monitor_resolution_error}>Lookup failed</span>
                  {lastFoundText(monitorInfo) && <span className="details-monitor-meta">last found {lastFoundText(monitorInfo)}</span>}
                </>
              ) : monitorInfo.monitor_resolved_ip && monitorInfo.monitor_resolved_at ? (
                <>
                  <span className="nm-ip">{monitorInfo.monitor_resolved_ip}</span>
                  <span className="details-monitor-meta">looked up {lookupAge(monitorInfo.monitor_resolved_at)}</span>
                  {canWrite && !disabled && monitorInfo.monitor_resolved_ip !== device.ip_address && (
                    <button
                      type="button"
                      className="nm-btn nm-btn--sm nm-btn--secondary"
                      onClick={() => void commitField({ ip_address: monitorInfo.monitor_resolved_ip })}
                    >
                      Save as IP address
                    </button>
                  )}
                </>
              ) : "Not checked yet"}
            </dd>
          </>
        )}
        <dt><span className="details-field-icon"><IconFingerprint size={12} /></span>MAC address</dt>
        <dd
          {...editable("mac_address", device.mac_address ?? "")}
        >
          {editingField === "mac_address" ? (
            <input
              autoFocus
              className="details-inline-input"
              value={fieldDraft}
              onChange={(e) => setFieldDraft(e.target.value)}
              onBlur={() => { if (!committingRef.current) void commitField({ mac_address: fieldDraft.trim() || null }); }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitField({ mac_address: fieldDraft.trim() || null });
                if (e.key === "Escape") cancelEdit();
              }}
            />
          ) : device.mac_address ? (
            <span className="details-copy-row"><span className="nm-ip">{device.mac_address}</span><CopyButton value={device.mac_address} label="MAC address" /></span>
          ) : "Not set"}
        </dd>
        <dt><span className="details-field-icon"><IconBuildingStore size={12} /></span>Vendor</dt>
        <dd
          {...editable("vendor", device.vendor ?? "")}
        >
          {editingField === "vendor" ? (
            <input
              autoFocus
              className="details-inline-input"
              value={fieldDraft}
              onChange={(e) => setFieldDraft(e.target.value)}
              onBlur={() => { if (!committingRef.current) void commitField({ vendor: fieldDraft.trim() || null }); }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitField({ vendor: fieldDraft.trim() || null });
                if (e.key === "Escape") cancelEdit();
              }}
            />
          ) : (device.vendor || "Not set")}
        </dd>
        <dt><span className="details-field-icon"><IconTerminal2 size={12} /></span>OS</dt>
        <dd
          {...editable("os", device.os ?? "")}
        >
          {editingField === "os" ? (
            <input
              autoFocus
              className="details-inline-input"
              placeholder="e.g. Ubuntu 24.04, Windows Server 2025"
              value={fieldDraft}
              onChange={(e) => setFieldDraft(e.target.value)}
              onBlur={() => { if (!committingRef.current) void commitField({ os: fieldDraft.trim() || null }); }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitField({ os: fieldDraft.trim() || null });
                if (e.key === "Escape") cancelEdit();
              }}
            />
          ) : (device.os || "Not set")}
        </dd>
        <dt><span className="details-field-icon"><IconDeviceDesktop size={12} /></span>Type</dt>
        <dd
          {...editable("device_type", device.device_type ?? "")}
        >
          {editingField === "device_type" ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <DeviceTypeIcon type={fieldDraft || device.device_type} size={13} />
              <select
                autoFocus
                className="details-inline-input"
                value={fieldDraft}
                onChange={(e) => {
                  const value = e.target.value;
                  const icon = deviceTypeIconMap[value] || typeOptions.find((option) => option.value === value)?.icon || "device";
                  void commitField({ device_type: value || null, icon: icon as DeviceIcon });
                }}
                onBlur={cancelEdit}
                onKeyDown={(e) => { if (e.key === "Escape") cancelEdit(); }}
              >
                {typeOptions.map((type) => (
                  <option key={type.value} value={type.value}>{type.label || formatDeviceTypeLabel(type.value)}</option>
                ))}
              </select>
            </span>
          ) : typeChip ? (
            <EntityChip
              label={typeChip.label}
              color={typeChip.color}
              colorKey={typeChip.key}
              icon={<DeviceTypeIcon type={device.device_type} size={13} />}
            />
          ) : (
            <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <DeviceTypeIcon type={device.device_type} size={13} />
              Not set
            </span>
          )}
        </dd>
        <dt><span className="details-field-icon"><Activity size={12} /></span>Status</dt>
        <dd className="details-monitor-value">
          <span className={`details-monitor-state details-monitor-state--${monitorHealth}`}>{monitorHealth}</span>
          <span className="details-monitor-meta">observed {observedStatus}</span>
          {canWrite && !monitoringPaused && (
            <SnoozeAlerts
              iconOnly
              snooze={snooze}
              down={monitorSummary
                ? monitorSummary.health_status === "unhealthy" || monitorSummary.latest_port_results.some((port) => !port.open)
                : ["online", "offline"].includes(observedStatus) && observedStatus !== (device.expected_status ?? "online")}
              onSnooze={(until) => changeSnooze(() => api.snoozeDevice(accessToken, device.id, until))}
              onEnd={() => changeSnooze(() => api.endDeviceSnooze(accessToken, device.id).then(() => null))}
            />
          )}
          {activeSnooze && <span className="details-snooze-note" title={`Snoozed by ${activeSnooze.by}`}>Alerts snoozed {snoozeEnd(activeSnooze)}</span>}
        </dd>
        <dt><span className="details-field-icon"><IconGauge size={12} /></span>RTT</dt>
        <dd className="details-monitor-value">
          <span>{latestRtt != null ? `${latestRtt.toFixed(1)} ms` : "—"}</span>
          {monitorSummary?.avg_rtt_24h != null && (
            <span className="details-monitor-meta">24 h avg {monitorSummary.avg_rtt_24h.toFixed(1)} ms</span>
          )}
        </dd>
        <dt><span className="details-field-icon"><IconPalette size={12} /></span>Color</dt>
        <dd
          {...editable("color", device.color ?? "")}
        >
          {editingField === "color" ? (
            <div className="details-inline-color">
              <input
                autoFocus
                type="color"
                className="nm-color-input"
                aria-label="Device colour"
                value={fieldDraft || "#3276b1"}
                onChange={(e) => setFieldDraft(e.target.value)}
                onBlur={() => { if (!committingRef.current) void commitField({ color: fieldDraft || null }); }}
              />
              <button type="button" className="details-inline-auto" onClick={() => void commitField({ color: null })}>Auto</button>
            </div>
          ) : (
            <>
              <span className="color-readout" style={{ background: device.color ?? statusColor(device.status) }} />
              {device.color || "Status color"}
            </>
          )}
        </dd>
        <dt><span className="details-field-icon"><IconMap size={12} /></span>VLAN / Group</dt>
        <dd
          {...editable("topology_group_id", String(device.topology_group_id ?? ""))}
        >
          {editingField === "topology_group_id" ? (
            <select
              autoFocus
              className="details-inline-input"
              value={fieldDraft}
              onChange={(e) => {
                const value = e.target.value;
                void commitField({ topology_group_id: value ? Number(value) : null, topology_group: null });
              }}
              onBlur={cancelEdit}
              onKeyDown={(e) => { if (e.key === "Escape") cancelEdit(); }}
            >
              <option value="">— None —</option>
              {groups.map((group) => (
                <option key={group.id} value={String(group.id)}>{group.display_name || group.name}</option>
              ))}
            </select>
          ) : groupChip ? (
            // Keep the richer "VLAN - group" label; colour it by the group.
            <EntityChip label={deviceVlanDisplay(device)} color={groupChip.color} colorKey={groupChip.key} />
          ) : (
            deviceVlanDisplay(device)
          )}
        </dd>
        <dt><span className="details-field-icon"><MapPin size={12} /></span>Location</dt>
        <dd
          {...editable("site_id", String(device.site_id ?? ""))}
        >
          {editingField === "site_id" ? (
            <select
              autoFocus
              className="details-inline-input"
              value={fieldDraft}
              onChange={(e) => {
                const value = e.target.value;
                void commitField({ site_id: value ? Number(value) : null });
              }}
              onBlur={cancelEdit}
              onKeyDown={(e) => { if (e.key === "Escape") cancelEdit(); }}
            >
              <option value="">— None —</option>
              {sites.map((site) => (
                <option key={site.id} value={String(site.id)}>{site.display_name ?? site.name}</option>
              ))}
            </select>
          ) : siteChip ? (
            <EntityChip label={siteChip.label} color={siteChip.color} colorKey={siteChip.key} />
          ) : (
            "—"
          )}
        </dd>
        <dt><span className="details-field-icon"><IconRoute size={12} /></span>SNMP profile</dt>
        <dd
          {...editable("snmp_profile_id", String(device.snmp_profile_id ?? ""))}
        >
          {editingField === "snmp_profile_id" ? (
            <select
              autoFocus
              className="details-inline-input"
              value={fieldDraft}
              onChange={(e) => {
                const value = e.target.value;
                void commitField({ snmp_profile_id: value ? Number(value) : null });
              }}
              onBlur={cancelEdit}
              onKeyDown={(e) => { if (e.key === "Escape") cancelEdit(); }}
            >
              <option value="">— None —</option>
              {snmpProfiles.map((profile) => (
                <option key={profile.id} value={String(profile.id)}>{profile.name}</option>
              ))}
            </select>
          ) : (assignedSnmpProfile?.name || "—")}
        </dd>
        <dt><span className="details-field-icon"><IconRoute size={12} /></span>Subnet</dt>
        <dd
          {...editable("subnet", device.subnet ?? "")}
        >
          {editingField === "subnet" ? (
            <input
              autoFocus
              className="details-inline-input"
              placeholder="192.168.1.0/24"
              value={fieldDraft}
              onChange={(e) => setFieldDraft(e.target.value)}
              onBlur={() => { if (!committingRef.current) void commitField({ subnet: fieldDraft.trim() || null }); }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitField({ subnet: fieldDraft.trim() || null });
                if (e.key === "Escape") cancelEdit();
              }}
            />
          ) : (device.subnet || "—")}
        </dd>
        <dt><span className="details-field-icon"><IconTag size={12} /></span>Tags</dt>
        <dd
          {...editable("tags", device.tags.join(", "))}
        >
          {editingField === "tags" ? (
            <input
              autoFocus
              className="details-inline-input"
              placeholder="tag1, tag2"
              value={fieldDraft}
              onChange={(e) => setFieldDraft(e.target.value)}
              onBlur={() => {
                if (!committingRef.current) void commitField({ tags: fieldDraft.split(",").map((t) => t.trim()).filter(Boolean) });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitField({ tags: fieldDraft.split(",").map((t) => t.trim()).filter(Boolean) });
                if (e.key === "Escape") cancelEdit();
              }}
            />
          ) : (device.tags.length ? device.tags.join(", ") : "None")}
        </dd>
        <dt><span className="details-field-icon"><IconNote size={12} /></span>Notes</dt>
        <dd
          {...editable("notes", device.notes ?? "")}
        >
          {editingField === "notes" ? (
            <textarea
              autoFocus
              className="details-inline-input"
              rows={3}
              value={fieldDraft}
              onChange={(e) => setFieldDraft(e.target.value)}
              onBlur={() => { if (!committingRef.current) void commitField({ notes: fieldDraft.trim() || null }); }}
              onKeyDown={(e) => { if (e.key === "Escape") cancelEdit(); }}
            />
          ) : (device.notes || "None")}
        </dd>
        <dt><span className="details-field-icon"><IconCalendar size={12} /></span>Created</dt>
        <dd>{new Date(device.created_at).toLocaleString([], { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })}</dd>
      </dl>
      {canWrite && (assignedSnmpProfile || connectHidden || onClone || onDelete) && (
        <div className="detail-actions detail-actions--device">
          {assignedSnmpProfile && (
            <button type="button" className="nm-btn nm-btn--sm" disabled={disabled || snmpBusy} onClick={() => void previewSnmpEnrichment()}>
              {snmpBusy ? "Checking..." : "SNMP ARP preview"}
            </button>
          )}
          {connectHidden && (
            <button type="button" className="nm-btn nm-btn--sm" disabled={disabled} onClick={() => startEdit("remote_access", "")}>Remote access</button>
          )}
          {onClone && <button type="button" className="nm-btn nm-btn--sm" disabled={disabled} onClick={onClone}>Clone</button>}
          {onDelete && <button type="button" className="nm-btn nm-btn--sm nm-btn--danger" disabled={disabled} onClick={onDelete}>Delete</button>}
        </div>
      )}
      {snmpError && <p className="details-edit-hint">{snmpError}</p>}
      {snmpPreview && (
        <div className="device-security-panel">
          <p className="dash-empty">{snmpPreview.changes.length} SNMP ARP change{snmpPreview.changes.length === 1 ? "" : "s"} found.</p>
          {snmpPreview.changes.slice(0, 12).map((change) => (
            <div className="device-event-row" key={`${change.device_id}-${change.field}`}>
              <span className="nm-ip">{change.ip_address}</span>
              <span>{change.field}</span>
              <span>{change.current || "empty"} → {change.suggested}</span>
            </div>
          ))}
          {snmpPreview.changes.length > 0 && (
            <div className="detail-actions detail-actions--device">
              <button type="button" className="nm-btn nm-btn--sm nm-btn--primary" disabled={snmpBusy} onClick={() => void applySnmpEnrichment()}>
                Apply updates
              </button>
            </div>
          )}
        </div>
      )}
      {editHint && <p id={hintId} className="details-edit-hint">Double-click any field to edit</p>}
      </>)}

      {activeTab === "activity" && canViewSecurity && (
        <div className="device-security-panel">
          {securityLoading ? (
            <TableSkeleton rows={6} columns={4} />
          ) : securitySummary ? (
            <>
              <dl className="security-summary-list">
                <dt>Blocked</dt><dd>{securitySummary.blocked_count}</dd>
                <dt>Passed</dt><dd>{securitySummary.passed_count}</dd>
                <dt>Total</dt><dd>{securitySummary.total_count}</dd>
                <dt>Last seen</dt>
                <dd>{securitySummary.last_seen_event_time ? formatEventTime(securitySummary.last_seen_event_time) : "No recent events"}</dd>
              </dl>
              {securitySummary.events.length === 0 ? (
                <p className="dash-empty">No events in the last {securitySummary.window_hours} hours.</p>
              ) : (
                <div className="device-event-list">
                  {securitySummary.events.map((event) => (
                    <div className="device-event-row" key={`device-event-${event.id}`}>
                      <span>{formatEventTime(event.received_at)}</span>
                      <span>{event.action || "-"}</span>
                      <span>{event.src_ip || "-"} → {event.dst_ip || "-"}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <p className="dash-empty">No security data for this device.</p>
          )}
        </div>
      )}
    </div>
  );
}
