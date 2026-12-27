import type { ReactNode } from "react";
import { ChevronLeft, Search } from "lucide-react";
import type { AppRoute } from "../../routes";
import { AppTopbar } from "../../Sidebar";
import type { User } from "../../api/client";
import { goPhoneBack, openPhonePage, usePhonePage, type PhonePage } from "./phoneNavigation";

const TITLES: Partial<Record<PhonePage["id"], string>> = {
  home: "Home", charts: "Charts", devices: "Devices", device: "Device", endpoints: "Devices", cloud: "Devices",
};

/** The normal page header with the phone's Back button and page action laid over it. */
export function PhoneTopbar({ currentRoute, note, user }: { currentRoute: AppRoute; note: ReactNode; user: User }) {
  const page = usePhonePage(currentRoute);
  const parent = page.id === "device" ? "/inventory" : page.id === "charts" ? "/overview" : null;
  return (
    <div className={`phone-topbar${parent ? " phone-topbar--sub" : ""}${page.id === "home" ? " phone-topbar--home" : ""}`}>
      {parent && (
        <button type="button" className="nm-btn nm-btn--icon phone-back" aria-label="Back" onClick={() => goPhoneBack(parent)}>
          <ChevronLeft size={22} aria-hidden="true" />
        </button>
      )}
      <AppTopbar currentRoute={currentRoute} user={user} note={note} title={TITLES[page.id]} />
      {page.id === "home" && (
        <button type="button" className="nm-btn nm-btn--icon" aria-label="Search devices" onClick={() => openPhonePage("/inventory", { phoneSearch: true })}>
          <Search size={20} aria-hidden="true" />
        </button>
      )}
      {page.id === "devices" && note}
    </div>
  );
}
