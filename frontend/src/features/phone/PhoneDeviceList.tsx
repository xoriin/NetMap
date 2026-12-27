import { useState } from "react";
import type { Device, DeviceMonitorSummary } from "../../api/client";
import { deviceHealth } from "../../utils/deviceHealth";
import { PhoneDeviceRow } from "./PhoneRow";
import { comparePhoneDevices } from "./phoneDevices";

const STEP = 50;

export function PhoneDeviceList({ devices, summaries }: { devices: Device[]; summaries: Map<number, DeviceMonitorSummary> }) {
  const [shown, setShown] = useState(STEP);
  return (
    <>
      <section className="phone-card" aria-label="Devices">
        <h2>Devices</h2>
        {[...devices].sort(comparePhoneDevices(deviceHealth)).slice(0, shown).map((device) => (
          <PhoneDeviceRow key={device.id} device={device} group={null} health={deviceHealth(device)} summary={summaries.get(device.id)} />
        ))}
      </section>
      {devices.length > shown && <button type="button" className="nm-btn nm-btn--secondary phone-more" onClick={() => setShown((current) => current + STEP)}>Show more</button>}
    </>
  );
}
