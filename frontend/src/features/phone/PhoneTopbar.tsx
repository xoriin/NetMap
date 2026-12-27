import type { ReactNode } from "react";
import { ChevronLeft, Maximize, Search } from "lucide-react";
import type { AppRoute } from "../../routes";
import { AppTopbar } from "../../Sidebar";
import type { Device, User } from "../../api/client";
import { deviceLabel } from "../../utils/format";
import { goPhoneBack, openPhonePage, usePhonePage, type PhonePage } from "./phoneNavigation";

const TITLES: Partial<Record<PhonePage["id"], string>> = {
  home: "Home", charts: "Charts", devices: "Devices", device: "Device", activity: "Firewall activity", endpoints: "Devices", cloud: "Devices", map: "Map", fullmap: "Full map",
};

/** The normal page header with the phone's Back button and page action laid over it. */
export function PhoneTopbar({ currentRoute, devices, note, user }: { currentRoute: AppRoute; devices: Device[]; note: ReactNode; user: User }) {
  const page = usePhonePage(currentRoute);
  const device = page.id === "device" ? devices.find((item) => item.id === page.deviceId) : undefined;
  const parent = page.id === "device" ? "/inventory" : page.id === "activity" ? `/inventory#device-${page.deviceId}` : page.id === "charts" ? "/overview" : page.id === "group" || page.id === "fullmap" ? "/topology" : null;
  const title = device ? deviceLabel(device) : page.id === "group" ? (typeof note === "string" && note) || page.group : TITLES[page.id];
  return (
    <div className={`phone-topbar${parent ? " phone-topbar--sub" : ""}${page.id === "home" || page.id === "map" ? " phone-topbar--action" : ""}`}>
      {parent && (
        <button type="button" className="nm-btn nm-btn--icon phone-back" aria-label="Back" onClick={() => goPhoneBack(parent)}>
          <ChevronLeft size={22} aria-hidden="true" />
        </button>
      )}
      <AppTopbar currentRoute={currentRoute} user={user} note={note} title={title} />
      {page.id === "home" && (
        <button type="button" className="nm-btn nm-btn--icon" aria-label="Search devices" onClick={() => openPhonePage("/inventory", { phoneSearch: true })}>
          <Search size={20} aria-hidden="true" />
        </button>
      )}
      {page.id === "map" && (
        <button type="button" className="nm-btn nm-btn--icon" aria-label="Open the full map" onClick={() => openPhonePage("/topology#full")}>
          <Maximize size={20} aria-hidden="true" />
        </button>
      )}
      {(page.id === "devices" || page.id === "device") && note}
    </div>
  );
}
