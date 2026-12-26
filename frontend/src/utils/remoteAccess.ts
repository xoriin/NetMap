import type { Device, RemoteAccess } from "../api/client";
import { monitoredHostname } from "./monitorTarget";

export const SSH_USERNAME_PATTERN = "[A-Za-z0-9_][A-Za-z0-9._\\-]{0,63}";
export const RDP_USERNAME_PATTERN = "[A-Za-z0-9_][A-Za-z0-9._@\\\\\\-]{0,127}";

const NONE: RemoteAccess = { ssh: false, ssh_username: null, ssh_port: 22, rdp: false, rdp_username: null, rdp_port: 3389 };
const SSH_OS = /\b(linux|ubuntu|debian|fedora|centos|red ?hat|rhel|rocky|almalinux|(open)?suse|arch|alpine|freebsd|openbsd|netbsd|unix|proxmox|raspbian|raspberry pi os)\b/i;

const matches = (pattern: string, value: string) => new RegExp(`^(?:${pattern})$`).test(value);

/** The saved settings, or a choice made from the OS when nothing has been saved. */
export function remoteAccessFor(device: Device): RemoteAccess {
  if (device.remote_access) return device.remote_access;
  const os = device.os ?? "";
  const rdp = /\bwindows\b/i.test(os);
  return { ...NONE, rdp, ssh: !rdp && SSH_OS.test(os) };
}

/** Drops a username left behind in a protocol that is off, if it could not be saved. */
export function cleanRemoteAccess(value: RemoteAccess): RemoteAccess {
  const username = (on: boolean, name: string | null, pattern: string) => {
    const trimmed = name?.trim() ?? "";
    return trimmed && (on || matches(pattern, trimmed)) ? trimmed : null;
  };
  return {
    ...value,
    ssh_username: username(value.ssh, value.ssh_username, SSH_USERNAME_PATTERN),
    rdp_username: username(value.rdp, value.rdp_username, RDP_USERNAME_PATTERN),
  };
}

/** The address to connect to, or null unless it is a plain IP address or hostname. */
export function connectHost(device: Device): string | null {
  const host = monitoredHostname(device) ?? device.ip_address ?? "";
  if (/^[A-Za-z0-9_](?:[A-Za-z0-9._-]{0,251}[A-Za-z0-9])?$/.test(host)) return host;
  return host.includes(":") && /^[0-9A-Fa-f:.]{2,45}$/.test(host) ? host : null;
}

const bracketed = (host: string) => (host.includes(":") ? `[${host}]` : host);

export function sshLink(host: string, access: RemoteAccess): string {
  const user = access.ssh_username ? `${access.ssh_username}@` : "";
  return `ssh://${user}${bracketed(host)}${access.ssh_port === 22 ? "" : `:${access.ssh_port}`}`;
}

export function sshCommand(host: string, access: RemoteAccess): string {
  const port = access.ssh_port === 22 ? "" : `-p ${access.ssh_port} `;
  return `ssh ${port}${access.ssh_username ? `${access.ssh_username}@` : ""}${host}`;
}

export function rdpFile(host: string, access: RemoteAccess): string {
  return [
    `full address:s:${bracketed(host)}:${access.rdp_port}`,
    ...(access.rdp_username ? [`username:s:${access.rdp_username}`] : []),
    "prompt for credentials:i:1",
    "",
  ].join("\r\n");
}
