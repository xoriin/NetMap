import { Activity, Binary, Globe, Home, Network, Settings, Split, MapPin, Wrench, Shield, Download, UserCircle, Palette, LayoutTemplate } from "lucide-react";
import { ApiError, type TokenPair } from "../api/client";
import { tokenStorageKey } from "../constants";
import { removeKey } from "../utils/storage";

export type AppRoute = "/overview" | "/topology" | "/inventory" | "/vlans" | "/locations" | "/monitoring" | "/ipam" | "/tools" | "/security" | "/exports" | "/admin" | "/theme-preview" | "/admin-design-preview" | "/profile";

export type RouteDefinition = {
  href: AppRoute;
  icon: typeof Network;
  label: string;
  section?: string;
  requiresSecurityRole?: boolean;
  requiresSuperAdmin?: boolean;
  /** Dev-only UI preview; listed for the SuperAdmin role only, matching DashboardView. */
  devPreview?: boolean;
};

export const uiPreviewsEnabled = import.meta.env.DEV;

const previewRoutes: RouteDefinition[] = uiPreviewsEnabled
  ? [
      { href: "/theme-preview", icon: Palette, label: "Theme Preview", requiresSuperAdmin: true, devPreview: true },
      { href: "/admin-design-preview", icon: LayoutTemplate, label: "Admin Designs", requiresSuperAdmin: true, devPreview: true },
    ]
  : [];

export const appRoutes: RouteDefinition[] = [
  { href: "/overview",   icon: Home,        label: "Overview",   section: "Network" },
  { href: "/topology",   icon: Globe,       label: "Topology" },
  { href: "/inventory",  icon: Network,     label: "Inventory" },
  { href: "/vlans",      icon: Split,       label: "VLANs" },
  { href: "/locations",  icon: MapPin,      label: "Locations" },
  { href: "/monitoring", icon: Activity,    label: "Monitoring" },
  { href: "/ipam",       icon: Binary,      label: "IPAM" },
  { href: "/tools",      icon: Wrench,      label: "Tools",    section: "Tools" },
  { href: "/security",   icon: Shield,      label: "Security", requiresSecurityRole: true },
  { href: "/exports",    icon: Download,    label: "Exports" },
  { href: "/admin",      icon: Settings,    label: "Admin",    requiresSuperAdmin: true, section: "Account" },
  ...previewRoutes,
  { href: "/profile",    icon: UserCircle,  label: "Profile" },
];

export const appRouteByHref = new Map<AppRoute, RouteDefinition>(appRoutes.map((route) => [route.href, route]));

export const appRouteCopy: Partial<Record<AppRoute, { title: string; subtitle: string }>> = {
  "/overview":   { title: "Overview",       subtitle: "Live network health, inventory changes and device activity" },
  "/topology":   { title: "Topology",       subtitle: "Map devices, groups and relationships across your network" },
  "/inventory":  { title: "Inventory",      subtitle: "Search, filter and update discovered network devices" },
  "/vlans":      { title: "Groups & VLANs", subtitle: "Topology groups and VLANs visible in your network map" },
  "/locations":  { title: "Locations",      subtitle: "Network sites and physical locations for multi-site topology" },
  "/monitoring": { title: "Monitoring",     subtitle: "Network device uptime, latency and service health" },
  "/ipam":       { title: "IPAM",           subtitle: "IP address management, subnet utilization and DHCP leases" },
  "/tools":      { title: "Tools",          subtitle: "Run network checks and diagnostics from one workspace" },
  "/security":   { title: "Security",       subtitle: "Firewall events, syslog search and device correlation" },
  "/exports":    { title: "Exports",        subtitle: "Download inventory, firewall and report data" },
  "/admin":      { title: "Admin",          subtitle: "Manage users, settings, alerts and system data" },
  ...(uiPreviewsEnabled ? {
    "/theme-preview": { title: "Theme Preview", subtitle: "Review the proposed application-wide panel system before rollout" },
    "/admin-design-preview": { title: "Admin Design Preview", subtitle: "Compare lightweight workspace templates before changing the live Admin page" },
  } : {}),
  "/profile":    { title: "Profile",        subtitle: "Update your account details and password" },
};

export function readStoredTokens(): TokenPair | null {
  // Tokens are no longer stored in localStorage; clear any legacy values.
  removeKey(tokenStorageKey);
  return null;
}

export function storeTokens(_tokens: TokenPair | null) {
  // Tokens are kept in React state only. The refresh token lives in an
  // HttpOnly cookie set by the server; the access token lives in memory.
  removeKey(tokenStorageKey);
}

export function readRouteFromLocation(): AppRoute {
  const pathname = window.location.pathname as AppRoute;
  return appRouteByHref.has(pathname) ? pathname : "/overview";
}

/** CSS body class for a route, e.g. "/topology" → "route-topology". */
export function routeBodyClass(route: AppRoute): string {
  return `route-${route.slice(1)}`;
}

export function routeDocumentTitle(route: AppRoute): string {
  const copy = appRouteCopy[route];
  return copy ? copy.title : "NetMap";
}

export function navigateToRoute(route: AppRoute, replace = false) {
  const method = replace ? "replaceState" : "pushState";
  window.history[method](null, "", route);
}

export function isMethodNotAllowedError(error: Error): boolean {
  return error instanceof ApiError && error.status === 405;
}
