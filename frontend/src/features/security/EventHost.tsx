import { CircleHelp, Globe, RadioTower, Tag } from "lucide-react";
import type { AddressInfo, Device } from "../../api/client";
import { ClickableCell } from "../../components/ClickableCell";
import { DeviceTypeIcon } from "../../components/DeviceTypeIcon";
import { deviceLabel } from "../../utils/format";

export const SOURCES = { dhcp: "DHCP lease", reservation: "IP reservation", public: "Public address" };
export const LABELS = {
  unknown: "Not in NetMap", internet: "Internet", broadcast: "Broadcast", multicast: "Multicast",
  unspecified: "No address yet", loopback: "Loopback", link_local: "Link-local",
};
export type Host = { ip: string | null; device: Device | null; info: AddressInfo | undefined };

export function hostName({ ip, device, info }: Host): string {
  return (device && deviceLabel(device)) || info?.name || ip || "Unknown address";
}

function HostIcon({ device, info }: Host) {
  if (device) return <span className="security-host-icon security-host-icon--known"><DeviceTypeIcon type={device.device_type} size={15} /></span>;
  if (info?.kind === "named") return <span className="security-host-icon security-host-icon--known"><Tag size={14} /></span>;
  if (info?.kind === "unknown") return <span className="security-host-icon security-host-icon--unknown"><CircleHelp size={14} /></span>;
  if (info && info.kind !== "internet") return <span className="security-host-icon"><RadioTower size={14} /></span>;
  return <span className="security-host-icon"><Globe size={14} /></span>;
}

export function EventHost({ host, onFilter }: { host: Host; onFilter: () => void }) {
  const { ip, device, info } = host;
  const name = hostName(host);
  const address = ip && <ClickableCell title={`Show only ${ip}`} onClick={onFilter}>{ip}</ClickableCell>;
  const named = name !== ip;
  let detail: string | null = null;
  if (!device && info) {
    if (info.kind === "named") detail = info.source ? SOURCES[info.source] : null;
    else detail = [LABELS[info.kind], info.country].filter(Boolean).join(" · ");
  }
  return (
    <span className="security-host">
      <HostIcon {...host} />
      <span className="security-host-text">
        <strong title={name}>{named ? name : address}</strong>
        {(detail || (named && address)) && <small>{named && address}{named && address && detail ? " · " : ""}{detail}</small>}
      </span>
    </span>
  );
}
