import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { Device, DeviceMonitorSummary } from "../../api/client";
import { SpaLink } from "../../components/SpaLink";
import type { DeviceHealth } from "../../utils/deviceHealth";
import { deviceLabel } from "../../utils/format";
import { openPhonePage } from "./phoneNavigation";
import { phoneDeviceValue } from "./phoneDevices";

export function PhoneRow({ href, lead, title, detail, value, down = false, className = "", onOpen }: {
  href: string;
  lead?: ReactNode;
  title: string;
  detail?: string;
  value?: string;
  down?: boolean;
  className?: string;
  onOpen?: () => void;
}) {
  return (
    <SpaLink href={href} className={`phone-row ${className}`} onNavigate={onOpen ?? (() => openPhonePage(href))}>
      {lead}
      <span className="phone-row-text">
        <strong>{title}</strong>
        {detail && <small>{detail}</small>}
      </span>
      {value && <span className={down ? "phone-row-value phone-row-value--down" : "phone-row-value"}>{value}</span>}
      <ChevronRight className="phone-row-open" size={18} aria-hidden="true" />
    </SpaLink>
  );
}

export function PhoneDeviceRow({ device, group, health, summary, onOpen }: {
  device: Device;
  group: string | null | undefined;
  health: DeviceHealth;
  summary: DeviceMonitorSummary | undefined;
  onOpen?: () => void;
}) {
  return (
    <PhoneRow
      className="phone-device"
      href={`/inventory#device-${device.id}`}
      lead={<span className={`dash-status-dot dash-status-dot--${health}`} aria-hidden="true" />}
      title={deviceLabel(device)}
      detail={[device.ip_address, group].filter(Boolean).join(" · ")}
      value={phoneDeviceValue(device, health, summary)}
      down={health === "offline"}
      onOpen={onOpen}
    />
  );
}
