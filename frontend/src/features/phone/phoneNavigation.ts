import { useEffect, useReducer } from "react";
import type { AppRoute } from "../../routes";

export type PhonePage =
  | { id: "home" | "charts" | "devices" | "endpoints" | "cloud" | "other" }
  | { id: "device" | "activity"; deviceId: number };

export function readPhonePage(): PhonePage {
  const { pathname, hash } = window.location;
  if (pathname === "/overview") return { id: hash === "#charts" ? "charts" : "home" };
  if (pathname === "/monitoring" && (hash === "#endpoints" || hash === "#monitors")) return { id: "endpoints" };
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
