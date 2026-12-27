import { useEffect, useState } from "react";
import { Menu } from "lucide-react";
import { type AppRoute, type RouteDefinition } from "./routes";
import { type User } from "./api/client";
import { SpaLink } from "./components/SpaLink";
import { ADMIN_TAB_CHANGE_EVENT, availableAdminTabs, navigateToAdminTab, readAdminTabFromLocation } from "./features/admin/adminNavigation";
import { MONITORING_VIEW_CHANGE_EVENT, availableMonitoringViews, navigateToMonitoringView, readMonitoringViewFromLocation } from "./features/monitoring/monitoringNavigation";
import { openPhonePage, usePhonePage } from "./features/phone/phoneNavigation";
import { IPAM_VIEW_CHANGE_EVENT, ipamViews, navigateToIpamView, readIpamViewFromLocation } from "./features/ipam/ipamNavigation";

const TAB_ROUTES: AppRoute[] = ["/overview", "/inventory", "/topology", "/ipam"];
const TAB_LABELS: Partial<Record<AppRoute, string>> = { "/overview": "Home", "/inventory": "Devices", "/topology": "Map" };

export function MobileTabBar({ routes, currentRoute, openObservationCount, onNavigate }: {
  routes: RouteDefinition[];
  currentRoute: AppRoute;
  openObservationCount?: number;
  onNavigate: (route: AppRoute) => void;
}) {
  const tabs = TAB_ROUTES.map((href) => routes.find((route) => route.href === href)).filter((route): route is RouteDefinition => Boolean(route));
  const phonePage = usePhonePage(currentRoute);
  const shownRoute = phonePage.id === "endpoints" ? "/inventory" : phonePage.id === "more" ? null : currentRoute;
  const onTab = tabs.some((route) => route.href === shownRoute);
  return (
    <nav className="mobile-tabbar" aria-label="Primary navigation">
      {tabs.map((route) => {
        const Icon = route.icon;
        const active = route.href === shownRoute;
        return (
          <SpaLink key={route.href} href={route.href} className={active ? "mobile-tab active" : "mobile-tab"} aria-current={active ? "page" : undefined} onNavigate={() => onNavigate(route.href)}>
            <Icon size={20} aria-hidden="true" />
            <span>{TAB_LABELS[route.href] ?? route.label}</span>
            {route.href === "/inventory" && openObservationCount ? <em className="mobile-tab-badge">{openObservationCount > 99 ? "99+" : openObservationCount}</em> : null}
          </SpaLink>
        );
      })}
      <SpaLink href="/overview#more" className={onTab ? "mobile-tab" : "mobile-tab active"} aria-current={onTab ? undefined : "page"} onNavigate={() => { if (phonePage.id !== "more") openPhonePage("/overview#more"); }}>
        <Menu size={20} aria-hidden="true" />
        <span>More</span>
      </SpaLink>
    </nav>
  );
}

type Section = { id: string; label: string };

function sectionsFor(route: AppRoute, user: User): { sections: readonly Section[]; read: () => string; go: (id: string) => void; event: string } | null {
  if (route === "/monitoring") return { sections: availableMonitoringViews(user).filter((view) => view.id !== "endpoints"), read: readMonitoringViewFromLocation, go: (id) => navigateToMonitoringView(id as never), event: MONITORING_VIEW_CHANGE_EVENT };
  if (route === "/ipam") return { sections: ipamViews, read: readIpamViewFromLocation, go: (id) => navigateToIpamView(id as never), event: IPAM_VIEW_CHANGE_EVENT };
  if (route === "/admin") return { sections: availableAdminTabs(user), read: readAdminTabFromLocation, go: (id) => navigateToAdminTab(id as never), event: ADMIN_TAB_CHANGE_EVENT };
  return null;
}

const DEVICE_TABS = [
  { id: "devices", label: "Devices", url: "/inventory" },
  { id: "endpoints", label: "Endpoints", url: "/monitoring#endpoints" },
  { id: "cloud", label: "Cloud", url: "/inventory#cloud-assets" },
] as const;

export function MobileSectionTabs({ currentRoute, user }: { currentRoute: AppRoute; user: User }) {
  const page = usePhonePage(currentRoute);
  if (page.id === "device" || page.id === "activity") return null;
  if (!DEVICE_TABS.some((tab) => tab.id === page.id)) return <WorkspaceSectionTabs currentRoute={currentRoute} user={user} />;
  return (
    <nav className="mobile-section-tabs mobile-section-tabs--joined" aria-label="Sections">
      {DEVICE_TABS.map((tab) => (
        <button key={tab.id} type="button" className={tab.id === page.id ? "mobile-section-tab active" : "mobile-section-tab"}
          aria-current={tab.id === page.id ? "page" : undefined} onClick={() => { if (tab.id !== page.id) openPhonePage(tab.url); }}>
          {tab.label}
        </button>
      ))}
    </nav>
  );
}

function WorkspaceSectionTabs({ currentRoute, user }: { currentRoute: AppRoute; user: User }) {
  const config = sectionsFor(currentRoute, user);
  const [active, setActive] = useState(() => config?.read() ?? "");
  useEffect(() => {
    if (!config) return;
    const sync = () => setActive(config.read());
    sync();
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    window.addEventListener(config.event, sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
      window.removeEventListener(config.event, sync);
    };
  }, [currentRoute]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!config || config.sections.length < 2) return null;
  return (
    <nav className="mobile-section-tabs" aria-label="Sections">
      {config.sections.map((section) => (
        <button
          key={section.id}
          type="button"
          className={section.id === active ? "mobile-section-tab active" : "mobile-section-tab"}
          aria-current={section.id === active ? "page" : undefined}
          onClick={() => { config.go(section.id); setActive(section.id); window.scrollTo({ top: 0 }); }}
        >
          {section.label}
        </button>
      ))}
    </nav>
  );
}
