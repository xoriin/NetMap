import type { FirewallEvent, FirewallEventSearchParams } from "../api/client";
import type { SecurityFilters } from "../types";
import { blankToUndefined, toOptionalPort, dateTimeLocalToIso } from "./format";

export function buildFirewallEventsWsUrl() {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/api/v1/syslog/events/live`;
}

export function buildSearchParams(
  filters: SecurityFilters,
  offset: number,
  limit: number,
  sortBy: string,
  sortDir: "asc" | "desc",
): FirewallEventSearchParams {
  return {
    q: blankToUndefined(filters.q),
    src_ip: blankToUndefined(filters.src_ip),
    dst_ip: blankToUndefined(filters.dst_ip),
    src_port: toOptionalPort(filters.src_port),
    dst_port: toOptionalPort(filters.dst_port),
    action: blankToUndefined(filters.action.toLowerCase()),
    protocol: blankToUndefined(filters.protocol.toLowerCase()),
    interface: blankToUndefined(filters.interface),
    start_time: dateTimeLocalToIso(filters.start_time),
    end_time: dateTimeLocalToIso(filters.end_time),
    limit,
    offset,
    sort_by: sortBy,
    sort_dir: sortDir,
  };
}

export function eventMatchesFilters(event: FirewallEvent, filters: SecurityFilters) {
  const comparisons: Array<[string, string | number | null]> = [
    [filters.src_ip, event.src_ip],
    [filters.dst_ip, event.dst_ip],
    [filters.src_port, event.src_port],
    [filters.dst_port, event.dst_port],
    [filters.action, event.action],
    [filters.protocol, event.protocol],
    [filters.interface, event.interface],
  ];
  if (comparisons.some(([filter, value]) => filter && String(value ?? "").toLowerCase() !== filter.toLowerCase())) {
    return false;
  }
  if (filters.q) {
    const haystack = [event.raw_log, event.src_ip, event.dst_ip, event.source_host, event.rule_id, event.reason]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!haystack.includes(filters.q.toLowerCase())) return false;
  }
  const eventTime = new Date(event.received_at).getTime();
  const startTime = filters.start_time ? new Date(filters.start_time).getTime() : null;
  const endTime = filters.end_time ? new Date(filters.end_time).getTime() : null;
  return (!startTime || eventTime >= startTime) && (!endTime || eventTime <= endTime);
}

export type OutcomeKind = "passed" | "blocked" | "other";

const OUTCOMES: Record<string, { kind: OutcomeKind; label: string }> = {
  block: { kind: "blocked", label: "Blocked" },
  deny: { kind: "blocked", label: "Denied" },
  drop: { kind: "blocked", label: "Dropped" },
  reject: { kind: "blocked", label: "Rejected" },
  pass: { kind: "passed", label: "Passed" },
  allow: { kind: "passed", label: "Allowed" },
  accept: { kind: "passed", label: "Accepted" },
};

export function eventOutcome(action: string | null): { kind: OutcomeKind; label: string } {
  const name = (action ?? "").trim();
  return OUTCOMES[name.toLowerCase()] ?? { kind: "other", label: name ? name[0].toUpperCase() + name.slice(1) : "Unknown" };
}

const SERVICES: Record<number, string> = {
  20: "FTP data", 21: "FTP", 22: "SSH", 23: "Telnet", 25: "SMTP", 53: "DNS", 67: "DHCP", 68: "DHCP", 80: "HTTP", 88: "Kerberos",
  110: "POP3", 123: "NTP", 137: "NetBIOS", 138: "NetBIOS", 139: "NetBIOS", 143: "IMAP", 161: "SNMP", 162: "SNMP trap",
  389: "LDAP", 443: "HTTPS", 445: "SMB", 465: "SMTPS", 500: "IKE", 514: "Syslog", 546: "DHCPv6", 547: "DHCPv6", 587: "SMTP",
  636: "LDAPS", 853: "DNS over TLS", 993: "IMAPS", 995: "POP3S", 1194: "OpenVPN", 1883: "MQTT", 1900: "SSDP", 3306: "MySQL",
  3389: "RDP", 5060: "SIP", 5353: "mDNS", 5355: "LLMNR", 5432: "PostgreSQL", 5900: "VNC", 8080: "HTTP alt", 8443: "HTTPS alt",
  51820: "WireGuard",
};

/** The usual service for the destination port, with the protocol and port it was read from. */
export function eventService(event: Pick<FirewallEvent, "protocol" | "dst_port">): { name: string; detail: string | null } {
  const protocol = event.protocol?.toUpperCase() ?? null;
  if (event.dst_port === null) return { name: protocol ?? "Unknown", detail: null };
  return { name: SERVICES[event.dst_port] ?? `Port ${event.dst_port}`, detail: [protocol, event.dst_port].filter(Boolean).join(" ") };
}
