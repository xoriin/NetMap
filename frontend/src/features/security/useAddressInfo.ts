import { useEffect, useRef, useState } from "react";
import { api, type AddressInfo, type FirewallEvent } from "../../api/client";

const BATCH = 500;
const WAIT_MS = 100;
const MAX_REMEMBERED = 5000;

/** What NetMap knows about each loaded address that is not one of its devices. */
export function useAddressInfo(accessToken: string | null, events: FirewallEvent[], isDevice: (ip: string) => boolean) {
  const [info, setInfo] = useState<ReadonlyMap<string, AddressInfo>>(new Map());
  const token = useRef(accessToken);
  token.current = accessToken;
  const shown = useRef(new Set<string>());
  const asked = useRef(new Set<string>());
  const waiting = useRef(new Set<string>());
  const timer = useRef<number | null>(null);

  useEffect(() => {
    shown.current = new Set(events.flatMap((event) => [event.src_ip, event.dst_ip]).filter((ip): ip is string => Boolean(ip)));
    for (const ip of shown.current) {
      if (asked.current.has(ip) || isDevice(ip)) continue;
      asked.current.add(ip);
      waiting.current.add(ip);
    }
    if (waiting.current.size > 0 && timer.current === null) timer.current = window.setTimeout(() => void ask(), WAIT_MS);
  }, [events, isDevice]);

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    waiting.current.forEach((ip) => asked.current.delete(ip));
    waiting.current.clear();
  }, []);

  async function ask() {
    timer.current = null;
    const ips = [...waiting.current];
    waiting.current.clear();
    for (let start = 0; start < ips.length; start += BATCH) {
      const batch = ips.slice(start, start + BATCH);
      try {
        const found = await api.lookUpAddresses(token.current ?? "", batch);
        setInfo((current) => {
          const kept = current.size > MAX_REMEMBERED ? [...current].filter(([ip]) => shown.current.has(ip)) : [...current];
          return new Map([...kept, ...found.map((entry) => [entry.ip, entry] as const)]);
        });
        if (asked.current.size > MAX_REMEMBERED) asked.current = new Set(shown.current);
      } catch {
        batch.forEach((ip) => asked.current.delete(ip));
      }
    }
  }

  return info;
}
