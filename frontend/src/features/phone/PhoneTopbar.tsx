import type { ReactNode } from "react";
import { ChevronLeft, Maximize, Menu, Search } from "lucide-react";
import type { AppRoute } from "../../routes";
import { AppTopbar } from "../../Sidebar";
import type { Device, User } from "../../api/client";
import { deviceLabel } from "../../utils/format";
import { goPhoneBack, openPhonePage, usePhonePage, type PhonePage } from "./phoneNavigation";

const TITLES: Partial<Record<PhonePage["id"], string>> = {
  home: "Home", charts: "Charts", devices: "Devices", device: "Device", activity: "Firewall activity", endpoints: "Devices", cloud: "Devices", map: "Map", fullmap: "Full map",
  networks: "Networks", network: "Network", addresses: "Addresses", external: "External IPs", more: "More",
};

function parentOf(page: PhonePage, route: AppRoute): string | null {
  switch (page.id) {
    case "device": return "/inventory";
    case "activity": return `/inventory#device-${page.deviceId}`;
    case "charts": return "/overview";
    case "group": case "fullmap": return "/topology";
    case "network": case "addresses": case "external": case "vlans": return "/ipam";
    case "other": return route === "/overview" ? null : "/overview#more";
    default: return null;
  }
}

/** The normal page header with the phone's Back button and page action laid over it. */
export function PhoneTopbar({ currentRoute, devices, note, title: pageTitle, user }: { currentRoute: AppRoute; devices: Device[]; note: ReactNode; title: string; user: User }) {
  const page = usePhonePage(currentRoute);
  const device = page.id === "device" ? devices.find((item) => item.id === page.deviceId) : undefined;
  const parent = parentOf(page, currentRoute);
  const title = device ? deviceLabel(device) : page.id === "group" ? pageTitle || page.group : page.id === "network" && pageTitle ? pageTitle : TITLES[page.id];
  // Pages reached from More keep their own header controls.
  const ownHeader = page.id === "other" || page.id === "vlans";
  return (
    <div className={`phone-topbar${parent ? " phone-topbar--sub" : ""}${ownHeader ? "" : " phone-topbar--action"}`}>
      {parent && (
        <button type="button" className="nm-btn nm-btn--icon phone-back" aria-label="Back" onClick={() => goPhoneBack(parent)}>
          <ChevronLeft size={22} aria-hidden="true" />
        </button>
      )}
      <AppTopbar currentRoute={currentRoute} user={user} note={note} title={title} icon={page.id === "more" ? Menu : undefined} />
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
      {["devices", "device", "networks", "network"].includes(page.id) && note}
    </div>
  );
}
