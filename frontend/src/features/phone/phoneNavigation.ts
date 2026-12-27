import { useEffect, useReducer } from "react";
import type { AppRoute } from "../../routes";

export type PhonePage =
  | { id: "home" | "charts" | "devices" | "endpoints" | "cloud" | "map" | "fullmap" | "networks" | "addresses" | "external" | "vlans" | "more" | "other" }
  | { id: "group"; group: string }
  | { id: "network"; key: string }
  | { id: "device" | "activity"; deviceId: number };

const GROUP = "#group-";
export const phoneGroupUrl = (name: string) => `/topology${GROUP}${encodeURIComponent(name)}`;

function decodeGroup(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

export function readPhonePage(): PhonePage {
  const { pathname, hash, search } = window.location;
  if (pathname === "/overview") return { id: hash === "#charts" ? "charts" : hash === "#more" ? "more" : "home" };
  if (pathname === "/monitoring" && (hash === "#endpoints" || hash === "#monitors")) return { id: "endpoints" };
  if (pathname === "/topology") {
    if (hash === "#full") return { id: "fullmap" };
    return hash.startsWith(GROUP) ? { id: "group", group: decodeGroup(hash.slice(GROUP.length)) } : { id: "map" };
  }
  if (pathname === "/vlans") return { id: "vlans" };
  if (pathname === "/ipam") {
    if (hash === "#external" || hash === "#external-ips") return { id: "external" };
    if (hash === "#internal" || /[?&](subnet|vlan)=/.test(search)) return { id: "addresses" };
    return hash.startsWith("#network-") ? { id: "network", key: hash.slice(9) } : { id: "networks" };
  }
  if (pathname !== "/inventory") return { id: "other" };
  if (hash === "#cloud-assets") return { id: "cloud" };
  const device = /^#device-(\d+)(-activity)?$/.exec(hash);
  return device ? { id: device[2] ? "activity" : "device", deviceId: Number(device[1]) } : { id: "devices" };
}

export function usePhonePage(currentRoute: AppRoute): PhonePage {
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    window.addEventListener("popstate", refresh);
    window.addEventListener("hashchange", refresh);
    return () => {
      window.removeEventListener("popstate", refresh);
      window.removeEventListener("hashchange", refresh);
    };
  }, []);
  return window.location.pathname === currentRoute ? readPhonePage() : { id: "other" };
}

/** Opens an address inside the app; every page already follows popstate. */
export function openPhonePage(url: string, state: Record<string, unknown> = {}) {
  window.history.pushState({ ...state, phoneBack: true }, "", url);
  window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
  window.scrollTo({ top: 0 });
}

export function goPhoneBack(fallback: string) {
  if ((window.history.state as { phoneBack?: boolean } | null)?.phoneBack) window.history.back();
  else openPhonePage(fallback);
}

export function readPhoneFilters(): { group: string | null; down: boolean } {
  const query = new URLSearchParams(window.location.search);
  return { group: query.get("group"), down: query.get("status") === "down" };
}
