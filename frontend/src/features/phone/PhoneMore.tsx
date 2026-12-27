import type { ReactNode } from "react";
import { BookOpen, LogOut, Moon, Sun } from "lucide-react";
import type { User } from "../../api/client";
import { useTheme } from "../../providers/ThemeProvider";
import type { AppRoute, RouteDefinition } from "../../routes";
import { availableMonitoringViews } from "../monitoring/monitoringNavigation";
import { PhoneRow } from "./PhoneRow";
import "./phone.css";

const ELSEWHERE: AppRoute[] = ["/overview", "/inventory", "/topology", "/ipam", "/vlans", "/profile"];
const ORDER: AppRoute[] = ["/security", "/monitoring", "/locations", "/tools", "/exports", "/admin"];
const place = (route: RouteDefinition) => (ORDER.indexOf(route.href) + 1) || ORDER.length + 1;
const row = (title: string, Icon: RouteDefinition["icon"], href: string) => (
  <PhoneRow key={href} className="phone-row--short" href={href} title={title} lead={<Icon className="phone-row-icon" size={18} aria-hidden="true" />} />
);
const text = (label: string): ReactNode => <span className="phone-row-text"><strong>{label}</strong></span>;

/** Every page that is not on the bottom bar. */
export function PhoneMore({ routes, user, onLogout }: { routes: RouteDefinition[]; user: User; onLogout: () => void }) {
  const { theme, toggleTheme } = useTheme();
  const profile = routes.find((route) => route.href === "/profile");
  const pages = routes.filter((route) => !ELSEWHERE.includes(route.href)).sort((a, b) => place(a) - place(b));
  const statusPages = availableMonitoringViews(user).find((view) => view.id === "status-pages");
  const ThemeIcon = theme === "dark" ? Sun : Moon;
  return (
    <div className="phone-page">
      {profile && <section className="phone-card">{row(profile.label, profile.icon, profile.href)}</section>}
      <section className="phone-card">
        {pages.flatMap((route) => [
          row(route.label, route.icon, route.href),
          ...(route.href === "/monitoring" && statusPages ? [row(statusPages.label, statusPages.Icon as RouteDefinition["icon"], "/monitoring#status-pages")] : []),
        ])}
      </section>
      <section className="phone-card">
        <button type="button" className="phone-row phone-row--short" onClick={toggleTheme}>
          <ThemeIcon className="phone-row-icon" size={18} aria-hidden="true" />{text(theme === "dark" ? "Light mode" : "Dark mode")}
        </button>
        <a className="phone-row phone-row--short" href="https://docs.netmap.dev" target="_blank" rel="noreferrer">
          <BookOpen className="phone-row-icon" size={18} aria-hidden="true" />{text("Docs")}
        </a>
        <button type="button" className="phone-row phone-row--short" onClick={onLogout}>
          <LogOut className="phone-row-icon" size={18} aria-hidden="true" />{text("Sign out")}
        </button>
      </section>
    </div>
  );
}
