import type { DeviceMonitorSummary } from "../../api/client";
import { lastFoundText, monitoredHostname } from "../../utils/monitorTarget";

/** The address line under a device's name: the hostname and where it was found, or the saved IP address. */
export function MonitorAddress({ device }: { device: DeviceMonitorSummary }) {
  const monitored = monitoredHostname(device);
  const name = monitored ?? (device.hostname !== device.ip_address ? device.hostname : null);
  const address = monitored ? (device.monitor_resolution_error ? null : device.monitor_resolved_ip) : device.ip_address;
  return (
    <>
      {name && <span>{name}</span>}
      {name && address && " · "}
      {address && <span className="mon-cell-mono">{address}</span>}
    </>
  );
}

export function LookupWarning({ device }: { device: DeviceMonitorSummary }) {
  const hostname = monitoredHostname(device);
  if (!hostname || !device.monitor_resolution_error) return null;
  const lastFound = lastFoundText(device);
  return (
    <div className="nm-alert nm-alert--warning" role="alert" title={device.monitor_resolution_error}>
      NetMap can't find an address for {hostname}, so this device isn't being checked.
      {lastFound && ` Last found: ${lastFound}.`}
    </div>
  );
}
