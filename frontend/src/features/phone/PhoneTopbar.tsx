import type { ReactNode } from "react";
import { ChevronLeft, Maximize, Menu, Search } from "lucide-react";
import type { AppRoute } from "../../routes";
import { AppTopbar } from "../../Sidebar";
import type { Device, User } from "../../api/client";
import { deviceLabel } from "../../utils/format";
import { goPhoneBack, openPhonePage, usePhonePage, type PhonePage } from "./phoneNavigation";

const TITLES: Partial<Record<PhonePage["id"], string>> = {
  home: "Home", charts: "Charts", devices: "Devices", device: "Device", activity: "Firewall activity", endpoints: "Devices", cloud: "Devices", map: "Map", fullmap: "Full map",
  more: "More",
};

function parentOf(page: PhonePage, route: AppRoute): string | null {
  switch (page.id) {
    case "device": return "/inventory";
    case "activity": return `/inventory#device-${page.deviceId}`;
    case "charts": return "/overview";
    case "group": case "fullmap": return "/topology";
    case "other": return route === "/overview" ? null : "/overview#more";
    default: return null;
  }
}

/** The normal page header with the phone's Back button and page action laid over it. */
export function PhoneTopbar({ currentRoute, devices, note, user }: { currentRoute: AppRoute; devices: Device[]; note: ReactNode; user: User }) {
  const page = usePhonePage(currentRoute);
  const device = page.id === "device" ? devices.find((item) => item.id === page.deviceId) : undefined;
  const parent = parentOf(page, currentRoute);
  const title = device ? deviceLabel(device) : page.id === "group" ? (typeof note === "string" && note) || page.group : TITLES[page.id];
  // Pages reached from More keep their own header controls.
  const ownHeader = page.id === "other";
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
      {(page.id === "devices" || page.id === "device") && note}
    </div>
  );
}
