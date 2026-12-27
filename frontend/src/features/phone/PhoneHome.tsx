import { ChartPie, Globe2 } from "lucide-react";
import type { Device, TopologyGraph } from "../../api/client";
import { useEndpointMonitors } from "../../hooks/useEndpointMonitors";
import { clockTime } from "../../utils/alertSnooze";
import { deviceHealth } from "../../utils/deviceHealth";
import { groupChipFor } from "../../utils/entityColor";
import { PhoneDeviceRow, PhoneRow } from "./PhoneRow";
import { comparePhoneDevices } from "./phoneDevices";
import { phoneGroups } from "./phoneGroups";
import { usePhoneFleet } from "./usePhoneFleet";
import "./phone.css";

const SHOWN = 5;
const count = (total: number, word: string) => `${total} ${word}${total === 1 ? "" : "s"}`;

export function PhoneHome({ accessToken, graph }: { accessToken: string; graph: TopologyGraph }) {
  const { summaries, groups } = usePhoneFleet(accessToken);
  const monitors = useEndpointMonitors(accessToken).data ?? [];
  const checkedAt = [...summaries.values()].reduce<string | null>((last, row) => row.last_checked && (!last || row.last_checked > last) ? row.last_checked : last, null);
  const labelFor = (device: Device) => groupChipFor(device, groups)?.label;

  const watched = graph.devices.filter((device) => !["paused", "disabled"].includes(deviceHealth(device)));
  const online = watched.filter((device) => deviceHealth(device) === "online").length;
  const down = watched.filter((device) => deviceHealth(device) === "offline")
    .sort((a, b) => (summaries.get(b.id)?.down_since ?? "").localeCompare(summaries.get(a.id)?.down_since ?? "") || comparePhoneDevices(deviceHealth)(a, b));
  const endpoints = monitors.filter((monitor) => monitor.enabled);
  const downEndpoints = endpoints.filter((monitor) => monitor.last_status === "offline");

  const networks = phoneGroups(graph.devices, groups).sort((a, b) => Number(b.down > 0) - Number(a.down > 0));

  const troubles = [down.length && count(down.length, "device"), downEndpoints.length && count(downEndpoints.length, "endpoint")].filter(Boolean);
  const heading = troubles.length ? `${troubles.join(" and ")} down`
    : graph.devices.length === 0 ? "No devices yet"
    : online === 0 ? "No results yet"
    : online === watched.length ? "Everything is up" : "Nothing is down";

  return (
    <div className="phone-page">
      <section className={`phone-card${troubles.length ? " phone-card--down" : ""}`} aria-label="Status">
        <div className="phone-state">
          <h2>{heading}</h2>
          <p>{graph.devices.length === 0
            ? "Add or scan for devices from the Devices page."
            : `${online} of ${watched.length} devices online${checkedAt ? ` · checked ${clockTime(new Date(checkedAt))}` : ""}`}</p>
        </div>
        {down.slice(0, SHOWN).map((device) => (
          <PhoneDeviceRow key={device.id} device={device} group={labelFor(device)} health="offline" summary={summaries.get(device.id)} />
        ))}
        {down.length > SHOWN && <PhoneRow className="phone-row--short" href="/inventory?status=down" title={`All ${down.length} down devices`} />}
        {downEndpoints.slice(0, SHOWN).map((monitor) => (
          <PhoneRow key={`endpoint-${monitor.id}`} href="/monitoring#endpoints" title={monitor.name} detail={monitor.url} value="Down" down
            lead={<span className="dash-status-dot dash-status-dot--offline" aria-hidden="true" />} />
        ))}
        {downEndpoints.length > SHOWN && <PhoneRow className="phone-row--short" href="/monitoring#endpoints" title={`All ${downEndpoints.length} down endpoints`} />}
      </section>
      {networks.length > 0 && (
        <section className="phone-card" aria-label="Networks">
          <h2>Networks</h2>
          {networks.map((network) => (
            <PhoneRow key={network.name} className="phone-row--short" href={`/inventory?group=${encodeURIComponent(network.name)}`} title={network.label} value={network.value} down={network.down > 0}
              lead={<span className="phone-swatch" style={{ background: network.color }} aria-hidden="true" />} />
          ))}
        </section>
      )}
      <section className="phone-card" aria-label="More on this network">
        {endpoints.length > 0 && (
          <PhoneRow className="phone-row--short" href="/monitoring#endpoints" title="Endpoints" lead={<Globe2 className="phone-row-icon" size={18} aria-hidden="true" />}
            value={downEndpoints.length ? `${downEndpoints.length} down of ${endpoints.length}` : `${endpoints.filter((monitor) => monitor.last_status === "online").length} up`} down={downEndpoints.length > 0} />
        )}
        <PhoneRow className="phone-row--short" href="/overview#charts" title="Charts" lead={<ChartPie className="phone-row-icon" size={18} aria-hidden="true" />} />
      </section>
    </div>
  );
}
