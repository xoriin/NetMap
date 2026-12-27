import { useState, type FormEvent } from "react";
import { Cable, EyeOff, Link2, Plus, RefreshCw } from "lucide-react";
import { api, type Device, type DevicePayload, type LldpNeighbour } from "../../api/client";
import { useConfirm } from "../../components/ConfirmDialog";
import { PanelSkeleton } from "../../components/Skeleton";
import { useToast } from "../../components/Toast";
import { useApiQuery } from "../../hooks/useApiQuery";
import { deviceLabel } from "../../utils/format";
import { createDeviceWithReservationConfirmation } from "../devices/createDevice";
import { DeviceForm } from "../devices/DeviceForm";

const MAC = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i;
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const message = (err: unknown, fallback: string) => err instanceof Error ? err.message : fallback;

/** Many devices give a MAC address as the port's id, so prefer the description then. */
function portName(id: string | null, description: string | null, fallback: string) {
  return (id && !MAC.test(id) ? id : description || id) || fallback;
}

export function LldpTool({ accessToken, devices, deviceId, onDeviceIdChange, canScan, canWrite, relativeTime, onGraphChange, onDeviceAdded, onRun }: {
  accessToken: string;
  devices: Device[];
  deviceId: string;
  onDeviceIdChange: (id: string) => void;
  canScan: boolean;
  canWrite: boolean;
  relativeTime: (iso: string) => string;
  onGraphChange: () => Promise<void>;
  onDeviceAdded: (device: Device) => void;
  onRun: (run: { device: Device; status: "success" | "error"; summary: string; durationMs: number; result: LldpNeighbour[] | null }) => void;
}) {
  const toast = useToast();
  const confirmAction = useConfirm();
  const sources = devices.filter((device) => device.snmp_profile_id != null);
  const source = sources.find((device) => String(device.id) === deviceId) ?? sources[0];
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [scan, setScan] = useState<{ deviceId: number; error: string | null } | null>(null);
  const [adding, setAdding] = useState<LldpNeighbour | null>(null);
  const stored = useApiQuery(
    source ? async () => ({ deviceId: source.id, rows: await api.listLldpNeighbours(accessToken, { source_device_id: source.id }) }) : null,
    [accessToken, source?.id],
  );
  const formOptions = useApiQuery(adding ? async () => {
    const [groups, sites, snmpProfiles, deviceTypes] = await Promise.all([
      api.topologyGroups(accessToken).catch(() => []),
      api.sites(accessToken).catch(() => []),
      api.listSnmpProfiles(accessToken).catch(() => []),
      api.listDeviceTypes(accessToken).catch(() => []),
    ]);
    return { groups, sites, snmpProfiles, deviceTypes };
  } : null, [accessToken, adding !== null]);

  const loaded = stored.data !== null && stored.data.deviceId === source?.id;
  const rows = loaded ? stored.data!.rows : [];
  const matchOf = (row: LldpNeighbour) => devices.find((device) => device.id === row.matched_device_id);
  const visible = rows.filter((row) => !row.dismissed);
  const hidden = rows.length - visible.length;
  const ready = [...new Map(visible.filter((row) => !row.linked && matchOf(row)).map((row) => [row.matched_device_id, row])).values()];
  const scannedAt = rows.map((row) => row.last_seen).sort().pop();
  const lastScan = scan && scan.deviceId === source?.id ? scan : null;

  function patchRows(change: (row: LldpNeighbour) => LldpNeighbour) {
    stored.setData((current) => current && { ...current, rows: current.rows.map(change) });
  }

  async function runScan(event: FormEvent) {
    event.preventDefault();
    if (!source) return;
    const started = Date.now();
    setScanning(true);
    let error: string | null = null;
    let found: LldpNeighbour[] = [];
    try {
      const result = await api.lldpScan(accessToken, source.id);
      found = result.neighbours;
      if (result.error) error = `${deviceLabel(source)} did not answer. Check that SNMP is on and that its profile is right.`;
      else stored.setData((current) => current && current.deviceId !== source.id ? current : { deviceId: source.id, rows: found });
    } catch (err) {
      error = message(err, "Scan failed");
    }
    setScan({ deviceId: source.id, error });
    setScanning(false);
    onRun({
      device: source,
      status: error ? "error" : "success",
      summary: error ?? count(found.filter((row) => !row.dismissed).length, "neighbour"),
      durationMs: Date.now() - started,
      result: error ? null : found,
    });
  }

  async function addLinks(chosen: LldpNeighbour[]) {
    setBusy(true);
    const linked = new Set<number | null>();
    try {
      for (const row of chosen) {
        await api.lldpCreateLink(accessToken, row.id);
        linked.add(row.matched_device_id);
      }
      toast.success(`${count(linked.size, "link")} added to the map`);
    } catch (err) {
      toast.error(message(err, "Could not add the link"));
    }
    if (linked.size) {
      patchRows((row) => linked.has(row.matched_device_id) ? { ...row, linked: true } : row);
      await onGraphChange().catch(() => undefined);
    }
    setBusy(false);
  }

  async function setDismissed(row: LldpNeighbour, dismissed: boolean) {
    try {
      const saved = await api.patchLldpNeighbour(accessToken, row.id, { dismissed });
      patchRows((item) => item.id === row.id ? saved : item);
    } catch (err) {
      toast.error(message(err, "Could not save that"));
    }
  }

  async function addDevice(payload: DevicePayload) {
    if (!adding) return;
    setBusy(true);
    try {
      const created = await createDeviceWithReservationConfirmation(accessToken, payload, confirmAction);
      if (!created) return;
      setAdding(null);
      onDeviceAdded(created);
      toast.success(`${deviceLabel(created)} added`);
      const saved = await api.patchLldpNeighbour(accessToken, adding.id, { matched_device_id: created.id });
      patchRows((row) => row.id === adding.id ? saved : row);
    } catch (err) {
      toast.error(message(err, "Could not add the device"));
    } finally {
      setBusy(false);
    }
  }

  function mapCell(row: LldpNeighbour) {
    if (row.linked && !row.dismissed) return <span className="nm-pill nm-pill--online">On the map</span>;
    const hideLabel = row.dismissed ? "Show again" : "Hide this neighbour";
    return <>
      {!row.dismissed && canWrite && matchOf(row) && (
        <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" disabled={busy} onClick={() => void addLinks([row])}><Link2 size={14} />Add link</button>
      )}
      {!row.dismissed && canWrite && canScan && !matchOf(row) && (
        <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" disabled={busy} onClick={() => setAdding(row)}><Plus size={14} />Add device</button>
      )}
      {canScan && (
        <button type="button" className="nm-btn nm-btn--icon nm-btn--icon-sm" title={hideLabel} aria-label={hideLabel} onClick={() => void setDismissed(row, !row.dismissed)}><EyeOff size={14} /></button>
      )}
    </>;
  }

  function emptyText() {
    if (!sources.length) return "No device has an SNMP profile yet. Choose one when you edit a switch or router, then scan it here.";
    if (lastScan && !lastScan.error) return `${deviceLabel(source)} answered, but listed no neighbours. Check that LLDP is turned on and shared over SNMP.`;
    if (!canScan) return "This device has not been scanned yet.";
    return "Scan a switch to see what is plugged into each port. Results are kept, so you see the last scan when you come back.";
  }

  const shown = showHidden ? rows : visible;
  return (
    <section className="tool-card nm-app-panel">
      <div className="tool-card-header nm-app-panel-header">
        <span className="tool-panel-identity">
          <span className="tool-panel-icon" aria-hidden="true"><Cable size={18} /></span>
          <span className="tool-panel-title">LLDP Neighbours</span>
        </span>
      </div>
      <form className="tool-form lldp-body" onSubmit={runScan}>
        {sources.length > 0 && <div className="lldp-pick">
          <label>
            Switch or router
            <select value={source ? String(source.id) : ""} disabled={scanning} onChange={(event) => onDeviceIdChange(event.target.value)}>
              {sources.map((device) => <option key={device.id} value={device.id}>{deviceLabel(device)} ({device.ip_address})</option>)}
            </select>
          </label>
          {canScan && <button type="submit" className="nm-btn nm-btn--primary" disabled={scanning || busy}>
            <RefreshCw size={15} />{scanning ? "Scanning…" : rows.length ? "Scan again" : "Scan"}
          </button>}
        </div>}
        {lastScan?.error && <div className="nm-alert nm-alert--error" role="alert">{lastScan.error}</div>}
        {source && !loaded && stored.error && <div className="nm-alert nm-alert--error" role="alert">{stored.error}</div>}
        {source && !loaded && !stored.error && <PanelSkeleton lines={3} />}
        {(!source || (loaded && !rows.length && !lastScan?.error)) && <p className="tool-note">{emptyText()}</p>}
        {rows.length > 0 && <>
          <div className="lldp-meta"><span>{count(visible.length, "neighbour")}</span>{scannedAt && <span>Scanned {relativeTime(scannedAt)}</span>}</div>
          {shown.length > 0 && <div className="nm-table-wrap nm-phone-cards lldp-wrap">
            <table className="nm-table lldp-table">
              <thead><tr><th>Port</th><th>Connected to</th><th>Their port</th><th>Map</th></tr></thead>
              <tbody>
                {shown.map((row) => {
                  const match = matchOf(row);
                  const name = match ? deviceLabel(match) : row.remote_sys_name || row.remote_mgmt_addr || row.remote_chassis_id;
                  const address = match?.ip_address ?? row.remote_mgmt_addr;
                  const note = row.dismissed ? "Hidden" : match ? null : "Not in NetMap";
                  return (
                    <tr key={row.id} className={row.dismissed ? "lldp-hidden" : undefined}>
                      <td>{portName(row.local_port_id, row.local_port_desc, `Port ${row.local_port_index}`)}</td>
                      <td><strong>{name}</strong><small>{[address === name ? null : address, note].filter(Boolean).join(" · ")}</small></td>
                      <td>{portName(row.remote_port_id, row.remote_port_desc, "—")}</td>
                      <td>{mapCell(row)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>}
          {(hidden > 0 || (canWrite && ready.length > 0)) && <div className="lldp-foot">
            {hidden > 0 ? <button type="button" className="nm-btn nm-btn--sm" onClick={() => setShowHidden((on) => !on)}>{showHidden ? "Hide hidden" : `Show hidden (${hidden})`}</button> : <span />}
            {canWrite && ready.length > 0 && <button type="button" className="nm-btn nm-btn--primary" disabled={busy} onClick={() => void addLinks(ready)}>Add {count(ready.length, "link")} to the map</button>}
          </div>}
        </>}
      </form>
      {adding && formOptions.data && (
        <DeviceForm
          accessToken={accessToken}
          busy={busy}
          device={null}
          cloneSource={null}
          initialValues={{
            hostname: adding.remote_sys_name,
            ip_address: adding.remote_mgmt_addr ?? "",
            mac_address: MAC.test(adding.remote_chassis_id) ? adding.remote_chassis_id : null,
          }}
          deviceTypes={formOptions.data.deviceTypes}
          groups={formOptions.data.groups}
          snmpProfiles={formOptions.data.snmpProfiles}
          sites={formOptions.data.sites}
          onCancel={() => setAdding(null)}
          onSubmit={addDevice}
        />
      )}
    </section>
  );
}
