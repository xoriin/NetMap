# Changelog

## [1.8.5] - 2026-12-31

### Added
- Open **SSH** or **RDP** on your own computer straight from a device. NetMap never asks for or stores the password.
- Monitor a device by hostname, for devices whose IP address changes. (#32)
- Snooze alerts for one device or endpoint. You get an alert if it is still down when the snooze ends.
- See and filter by tags in Monitoring. (#64)
- Topology: group the map by VLAN, location, subnet, device type or health from the **View** button.
- Topology: choose the speed and type for new links in **Link mode**.
- Tools: a new **LLDP** tab shows what is plugged into each switch or router port, and can add missing devices and links to the map.
- Exports: uptime reports for up to 30 days, with a CSV download.
- New sign-in emails also cover new countries, and have a button to sign that device out.
- Docker images are signed. [SECURITY.md](https://github.com/xoriin/NetMap/blob/main/SECURITY.md) shows how to check one.

### Changed
- **Check after upgrading:** devices that only answer on DNS port 53 now show as offline, because some firewalls answer that port for every address.
- **Check after upgrading:** alert emails are titled with what happened, such as **Device name (IP address) is now OFFLINE**. Update any mail rules that look for **NetMap Notification**.
- Phones have a new layout: **Home** shows what is down, **Devices** and **Networks** are single lists, and **Map** starts with your groups.
- **Security** has a clearer event list with device names and a traffic timeline. Unknown addresses on your network are marked **Not in NetMap**.
- Monitoring tables match Inventory's. Column widths you set there are reset once.
- Inventory hides columns that don't fit while a device is open, so names are no longer cut off.
- Device details highlight the whole row, and you can double-click the label to edit.
- Spacing is consistent on every page, and **Exports** uses the full width.
- SuperAdmins see new releases more easily, including on phones.

### Fixed
- One stuck device no longer stops every other check and leaves devices **Unknown**. (#74)
- Status pages no longer flash **Status is temporarily unavailable**, and use less CPU on larger installs. A new outage can take a few seconds longer to appear. (#74)
- Status pages and SuperAdmins are told when monitoring falls behind. Emails about it are off by default, in **Admin → Notifications**. (#74)
- Upgrading with older notification settings no longer interrupts monitoring. (#74)
- Email works with mail servers on port 465.
- Reloading a page at the wrong moment no longer signs you out.
- Topology: labels stay readable when zoomed out, and no longer cover devices.
- Topology: **Per row** and **Auto-arrange** keep the number of devices you set for each row.
- Security: opening an event shows its details instead of jumping to Topology.
- The device **Activity** tab is readable in dark mode, shows more detail, and counts rejected traffic as blocked.
- Deleting a group, site, SNMP profile or subnet no longer leaves other records pointing at it.
- Security search can repair a damaged index on newer SQLite versions.
- Smaller fixes to menus, filters, the sidebar, keyboard focus and text contrast.

## [1.8.4] - 2026-12-26

### Security
- Every published image now installs current Debian and Python packages, including the patched `sudo` (CVE-2026-150135, CVE-2026-149763, CVE-2026-155025, CVE-2026-155918). DOMPurify and Vite are updated for security fixes.
- NetMap now sends a Content Security Policy and cannot be framed by other sites. `SECURE_APP_CONTENT_SECURITY_POLICY` sets the policy; `SECURE_HEADERS_ENABLED=false` turns it off.
- External IP links must be http or https. Existing links of other kinds are no longer clickable.

### Added
- Topology: **Auto-arrange** can lay out the whole map by its links, with each group's gateway, router or main switch at the top. **Undo** puts everything back.
- Topology: the Display menu can change **All groups** at once, and **Per row** goes up to 12.

### Changed
- Every popup shares one design, with the main button always in the footer. Panels, form fields, status pills and secondary text are also more consistent and easier to read.
- Charts are redrawn: pie labels sit beside the pie, long names are shown in full, and Traffic Mix shows blocked, passed and other traffic separately.
- Logs has moved from Tools to its own tab in Admin, as a table grouped by day. The same permission opens it.
- Admin → Users is a searchable list with a details panel, and SNMP Profiles is one table. Disabling a user or deleting a profile now asks first.
- Inventory and Topology toolbars fit on one row. Import, Scan and Add link are behind the arrow beside **+ Device**, and Topology's PNG, SVG and PDF are under Export.
- Inventory: ticking devices shows the bulk actions in the toolbar, and the table header can select the whole page.
- IPAM → External IPs opens with a status chart and totals.
- Devices that are down stand out in red on the map, in Inventory and in device details, and map groups show how many are down. (#71)

### Fixed
- Port scans of a whole subnet no longer time out when many devices are firewalled, and a scan that runs out of time keeps what it found. (#73)
- Closing the scan window no longer loses the scan: reopening it shows the progress or the results. Closing results you have not imported asks first, and the counter now moves during a ping sweep.
- Topology: **Grid**, **Spacing**, **Per row** and **Reset to defaults** keep devices in the order you placed them, and changes to a single group can be undone. (#69)
- Security reads MikroTik firewall logs in all three RouterOS remote formats. In the default and BSD syslog formats, the action comes from the rule's log prefix, such as `drop-wan`. (#70)
- The container starts when `TRUSTED_HOSTS` lists only your own hostnames. (#66)
- Single sign-on accepts the provider's `/.well-known/openid-configuration` URL as the issuer, and sign-in problems are explained more clearly in errors and the server log. (#68)
- IPAM no longer warns about devices whose address is recorded under External IPs. (#64)
- Inventory remembers the sort column and direction in this browser. (#65)
- Opening several NetMap tabs at once no longer signs some of them out.
- With live ping off, Inventory and Topology show each device's last known status instead of marking everything paused.
- Choosing a sidebar section while a page is still opening is no longer ignored.
- Many layout fixes for phones, laptop screens and the dark themes: menus, toolbars, charts and the Topology details panel no longer run off the screen or cut off text.

## [1.8.3] - 2026-11-27

### Added
- Topology → Link mode: click two devices to link them, keep clicking to add more, and adjust speed or type from a small popup at the cursor (L to toggle, Esc to exit). The last speed you pick is used for the next link, already-linked pairs are not duplicated, and Undo removes a link made by mistake.
- Topology: **Remove links…** on the box-select bulk bar removes the links between the selected devices, or every link touching them, in one step. The confirm shows the count for each choice and highlights the links on the map, and a **Removed N links** bar offers Undo. New endpoint `POST /api/v1/topology/relationships/bulk-delete` (up to 1000 IDs, `topology_write`, one audit entry).
- Topology: a **Boxes** toggle beside Icons and Text hides the group and VLAN boxes so devices can be placed freely. Devices keep their positions and group membership, and the choice is saved with your layout.
- Device details (Inventory and Topology) and cloud asset details: a copy button beside the hostname, IP address and MAC address (and a cloud asset's IP address or name) copies the value and briefly shows a check. It also works on plain-HTTP installs, where the browser clipboard API is unavailable.

### Fixed
- Topology: a device added to a group that has no saved position yet (for example the first cloud asset in a new cloud group) is placed just beside your arranged map instead of at a default spot far away that forced you to zoom right out.

## [1.8.2] - 2026-11-26

### Security
- Pending MFA sign-in challenges are tied to the account's session version instead of a fingerprint of the password hash, so no value derived from the password is placed in the sign-in token or cookie. Changing or resetting the password, or signing out everywhere, still cancels a pending challenge. Anyone part-way through an MFA prompt during the upgrade signs in again.
- The image can run with a read-only root filesystem (`read_only: true` with a `/tmp` tmpfs) and only the CHOWN, SETUID, SETGID, AUDIT_WRITE, NET_RAW and NET_BIND_SERVICE capabilities, and discovery scans still work. This is optional; the shipped compose files keep Docker's default capabilities. Existing data is never re-owned unless you set PUID/PGID. If a PUID/PGID can't be applied on a read-only filesystem, NetMap still starts and logs a warning; discovery scans are unavailable for that ID.

### Added
- Monitoring HTTP/HTTPS endpoint rows show certificate expiry (Expired, days remaining, or — when no certificate has been seen), matching the Certificates Expiring list. (#60)
- SNMP profiles can use SNMPv3: username, security level (noAuthNoPriv, authNoPriv or authPriv), MD5/SHA/SHA-2 authentication, DES/AES/AES-192/AES-256 privacy and an optional context name. Keys are encrypted at rest and never shown again, and SNMPv3 profiles work for the SNMP probe, discovery ARP enrichment and LLDP scans. Existing profiles stay SNMP v2c.
- Admin → SNMP Profiles can create and edit SNMPv3 credentials: fields appear by version and security level, a blank secret on edit keeps the stored value, and the list shows each profile's real version.
- Rolling application log for Tools: `GET /api/v1/tools/logs` returns recent NetMap log entries (service events, monitor misses and status changes, device status changes, configuration changes) with level, source, logger, time-range and text filters plus polling and paging. Entries are kept in memory only (5000 by default, `APP_LOG_CAPACITY`), secrets are redacted before they are stored, and access needs the `diagnostics_view` permission. (#47)
- Tools → Logs shows the rolling application log: filter by level, source, text and time, follow new entries live, page backwards, and expand a row to read a stored exception. The tab is hidden without the `diagnostics_view` permission. (#47)

### Changed
- **Upgrade note — container user:** fresh installs run as 1000:1000. Existing installs keep running as the current owner of their data (100:101 for installs from before 1.8.2) and log a notice. To move to 1000:1000, set `PUID=1000` and `PGID=1000`, or `chown -R 1000:1000` the data directory. No compose file changes are needed to upgrade.

### Fixed
- Dark mode (Slate and Zinc): the selected VLAN row and the Admin Users row being edited keep their highlight, using `--nm-row-selected` and the accent edge instead of more specific row backgrounds or hard-coded colours.
- Device-monitoring and endpoint-detail popups use theme tokens for text, borders, inputs and status colours, so they follow light, Slate and Zinc.
- Announcement and deployment-security banners on Topology share the shell gutter immediately, instead of waiting for the lazy topology stylesheet, which also settles the banner-gutter Playwright flake.
- TLS certificate details now update for monitors with TLS verification turned off, and for servers that close the connection after responding.
- Monitoring → Endpoints: "+ Add endpoint" stays on the same row as the status filter and search instead of wrapping onto a second line.
- A failed Topology layout autosave (for example while the database is busy) no longer surfaces as an error on whichever page you moved to; the failure is logged to the browser console instead.
- A discovery scan that nmap cannot run (for example when sudo cannot run nmap for the container user) now fails with a clear scan error instead of "ParseError: no element found".
- The shipped compose files start the container again. They dropped every capability except NET_RAW and NET_BIND_SERVICE, so the container could not start ("mkdir /tmp/nginx/client_body: Permission denied"); they now use Docker's default capabilities. A compose file that already starts NetMap needs no changes.

## [1.8.1] - 2026-11-18

### Security
- Update dnspython to 2.9.2 in the Python environment and both Docker images, fixing excessive CPU use when parsing crafted DNS names (GHSA-45c3-73f7-pv4m) and excessive memory and CPU use from crafted WKS records in zone text (GHSA-vvf4-9x63-8xvv).
- Require oauthlib 4.0.1 in the Python environment and both Docker images, fixing a device-flow issue where a bearer token could be obtained with only a valid client ID.
- The short-lived cookie that carries a pending two-factor sign-in after single sign-on now holds a keyed fingerprint of the password hash instead of a plain digest. A sign-in that is waiting for its code while upgrading needs to start again.

### Added
- Status page editor can add several devices, service checks and endpoints in one step from the add-item picker, with search, select-all-visible, a selected count, and items already on the page left alone. (#58)
- Topology groups can be marked as cloud, with an optional provider, for assets that do not share one IP range; cloud groups cannot carry a VLAN, subnet or DHCP range, and discovery import will not stamp a scan target onto them.
- VLAN groups can be marked as Cloud with an optional provider; cloud groups show a cloud icon in the group list and a dashed outline on the topology map.

### Changed
- Discovery accepts up to a /20 (4096 hosts) with confirmation, up from 1024; `DISCOVERY_MAX_HOSTS` can raise it further. Large-scan nmap/PTR deadlines scale with the target size so wide targets are less likely to time out; timeout errors name the duration and host count.

### Fixed
- An unconfirmed large discovery scan no longer uses up the 60-second scan rate limit, so confirming and retrying immediately is accepted.
- The discovery scan dialog can read the server's host-count confirmation threshold and maximum, so a confirmed large scan is not blocked by a stale limit in the page.
- A scheduled discovery scan larger than 256 hosts can be created after confirming the large-scan size, matching the manual scan dialog.
- The status page add-item picker keeps Cancel and Add on screen on phones, with the source list scrolling above them. (#58)
- The scan dialog and discovery schedule form use the host-count limits from GET /discovery/config, and fall back to 256 if that request fails or is forbidden.

## [1.8.0] - 2026-11-01

### Security
- **New sign-in emails** — users get an email when their account signs in from a browser it has not seen before (password, two-factor or single sign-on), with the time, browser, IP address and sign-in method. The first browser an account uses, including the first sign-in after upgrading, is remembered without an email. SuperAdmins can turn this off for everyone under **Admin → Security → Sign-In Alerts**, and each user under **Profile → Preferences**. Needs an email address and an account email server; sending never delays sign-in. **API:** `new_device_alerts` on `/auth/me` and `new_device_alerts_enabled` in admin settings.
- Update DOMPurify to 3.4.17, fixing three critical sanitizer bypasses (GHSA-cg2g-xh64-v4q7, GHSA-mrv2-3pqr-j5jr, GHSA-c6gr-qvv4-5v3f); update Vite, source-map-js, Pillow and certifi, and require patched Mako in the Python environment and both Docker images (Dependabot alerts #61–63 and the image-parser and certificate-trust issues found in the same audit). Image workflow tokens are read-only by default, with write access reserved for tagged release publication.
- Each sign-in is its own session: signing out ends only that device, and reusing an old refresh token ends that sign-in's whole session. **Sign out everywhere** ends every session at once. Changing your password or two-factor settings ends your other sessions (this device stays signed in), and an admin changing a user's role, status, password or two-factor ends all of that user's sessions.
- Stronger sign-in and password protection: pending password reset links stop working once the password is changed; repeated wrong current passwords on password change lock the account like failed sign-ins; failed sign-ins older than the lockout window no longer count, and a lockout stays in force through its final second; the forgot-password limit holds when the client address is unknown and is also capped per account; sign-ins for unknown and disabled users take the same time as real ones. New `netmap-admin unlock-login <username>` clears a user's per-account sign-in lockout (not client-address throttles).
- Account safeguards: first-run setup creates exactly one admin, even under concurrent requests; the last active SuperAdmin can no longer be demoted or disabled, including by single sign-on role mapping (the sign-in goes ahead and a warning is logged and audited); changing your own email from the Admin user screen is refused (use your Profile), and admin email edits are audited.
- Single sign-on asks for the NetMap authenticator code (or to set one up) for accounts that use two-factor authentication or whose role requires it; it can trust the provider's recent MFA sign-in instead (`mfa_policy=trust_idp`). Setting up two-factor authentication at sign-in counts down when you've made too many attempts.
- **Behaviour change — SSO link by email** is off for new installs and kept on for existing SSO installs, with a SuperAdmin warning that can be acknowledged in SSO settings ("I understand, keep it on"); it returns if the issuer, client ID or link-by-email setting changes. SSO settings in `.env` or `/etc/netmap/netmap.env` are honoured on upgrade, so an explicit `OIDC_LINK_BY_EMAIL=false` is kept. Admin, two-factor and disabled accounts are never linked automatically, only a provider-verified email is used, and signing in as an email an unlinked account already uses is refused with the generic "no linked account" message instead of creating a second account.
- **Behaviour change — email changes:** changing or clearing your profile email asks for your current password, plus an authentication code when two-factor authentication is on. Accounts created by single sign-on with no NetMap password confirm by signing in again at their provider (5 requests per 15 minutes); where the provider or an administrator manages the email it stays read-only. You can link or unlink single sign-on from your Profile with your password (and code), but not unlink it from an account without a NetMap password. User responses include `has_local_password` (accounts created by single sign-on are found from the audit log on upgrade, migration 0089).
- Creating, editing and deleting monitors needs the monitoring configuration permission.
- Also hardened: live log streams re-check the session every 15 seconds and close when it ends or the token expires; discovery scan targets must lie fully inside private address ranges; API keys of disabled users are refused before they use any rate-limit quota.

### Added
- **Notification details** — Admin → Alerts → Delivery History shows each notification's device and what it said, can show failed notifications only, and opens any notification to see the exact text sent (with Copy), the method, the provider's result, the rule and trigger, and how the same alert went through your other methods. The text is kept for 30 days from 1.8.0 onwards.
- **Release notices** — NetMap can show short notices from the NetMap project, such as a warning about a breaking change before you upgrade, without a new release. The server reads a public JSON file (`xoriin/netmap-notices`, or `NOTICE_FEED_URL`) every hour and sends nothing about the installation. Info and warning notices show to everyone until dismissed; breaking notices show to SuperAdmins until each of them acknowledges it. **Admin → System → Release Notices** lists them, checks now, and turns the feed off.
- **Personal chart views** — an icon-only Visual options control on every chart chooses the chart type and shows or places the chart, bars and legend independently, with value formats for Ring and Number readouts. Save choices to your account, cancel previews, reset one chart, or reset every chart from Profile preferences.
- **Status pages** — people with the new **Manage status pages** permission build pages from **Monitoring → Status pages**, each showing hand-picked devices, HTTP monitors and service checks in named, collapsible, drag-to-reorder groups with optional icons. A page is **Public** (`/status/<slug>`, no sign-in) or **Private** (signed-in users only), and visitors only ever see group and display names, never addresses, hostnames, URLs or usernames. Rows show uptime, status and an interactive 60-slot heartbeat, and can reveal opt-in extras (response-time graph, availability over 24 hours to 30 days, average and p95 response time, failed-check rate). Pages follow the light, Slate and Zinc themes and take a logo, title, accent colour and custom CSS, validated against a strict allowlist and applied only inside a sandboxed frame; SuperAdmins can set default CSS under **Admin → System**. The editor keeps a live preview beside every tab. **API:** layout groups accept `icon`, and public groups carry `data-group` and `data-icon` for CSS.
- **Incidents and notices on status pages** — an incident log per page (Investigating, Identified, Monitoring, Resolved) with public and internal updates, an optional ticket link and a 30-day Past incidents list, plus one-line notices with an optional expiry. Alert rules can **Open an incident on status pages** after a set number of consecutive breaching checks (on by default for offline, unexpected state, service down and monitor down rules), moving it to Monitoring on recovery; an open manual incident absorbs automatic breaches for the same item. Integration tokens (`nmsp_…`) let outside systems set notices, run their own incidents and schedule presentation-only maintenance through `/api/v1/status-integrations/…`, limited to chosen pages, 60 writes a minute and an `Idempotency-Key`, and audited by name. Closed records are pruned after 365 days.
- **Scheduled maintenance** — maintenance windows with a title, description, times, affected items and the pages that announce them: upcoming windows show from seven days ahead, affected items show **Under maintenance** and are excluded from availability, and finished windows move to Past incidents. The separate **Suppress monitoring alerts** setting also silences notifications for those items across NetMap, needs Manage status pages and Manage alert rules, is never available to integration tokens and can't be changed once a window has started.
- **Inventory → Cloud assets** — returns over the external-IP register, laid out like Devices: summary cards with a ring by type, provider, location, kind and monitoring filters, flat rows, favourites and the same contextual sidebar, with monitoring health kept separate from address state. Add assets with plain or custom types, add them to Inventory through the normal device form, edit fields in place, and link, change or unlink the Inventory device. Linked assets show the device's latency and status, and **Show in Devices** opens the device with Back returning to the asset. Viewing cloud details never enables monitoring; the metadata is also editable through a permission-checked API.
- **Topology: Reset to defaults** — the Display menu has a **Reset to defaults** button for node size, spacing, devices per row or rings, label sizes and the background, leaving group positions and the Grid/Radial choice alone.

### Changed
- **Phone layout:** on phones NetMap has its own layout — bottom tabs (Home, Inventory, Monitor, Map) with a **More** sheet, a section switcher for Inventory, Monitoring, IPAM and Admin, devices, endpoints, status pages and groups as cards with filters behind a **Filters** button, device popups as full-screen pages, dialogs as bottom sheets and a compact Topology toolbar.
- **Faster loading:** profile pictures are stored as small WebP images (existing ones are shrunk on upgrade), so signing in no longer downloads a multi-megabyte user record; restoring a session signs in once instead of twice; identical requests at the same moment share one call; most workspaces show their last data immediately and refresh in the background; versioned app files are cached for a year; and the full icon set and other pages download after the app is on screen.
- **New look in light and dark mode.** Light mode uses a near-white page with slate-navy panel headers, clearer alert and notice bars, and summary cards tinted per status. Dark mode moves to the Tailwind **Slate** palette, with a neutral **Zinc** style available in **Profile → Preferences → Dark mode style**. Admin, popups, tables, charts, menus and the Topology header share the same surfaces in every theme, and NetMap follows the browser's light or dark preference until you choose one.
- **Consistent controls:** hover, scrollbars, dropdowns, buttons, search boxes and panel headers use one shared style in light, Slate and Zinc. Success and danger buttons are neutral with a coloured outline, every search box shares one design, panel headers use Title Case with an icon, and redundant helper text is gone.
- **Workspaces open with a chart beside their summary cards**, with forms and short lists in a side column (Security, Alerts, Automation, Groups, Endpoints, Monitoring and more), and pages animate in with motion off for reduced-motion users. Pages stop widening on very wide screens (up to about 2,400px of content) while 1080p looks the same; Topology still uses the full width.
- Charts: column charts show their totals and lift on hover, rings show breakdown bars beside their readout, legends line up colour, name, value and share, and bar lists line up labels, bars and values across rows.
- The login page has a word-by-word text reveal and a subtle form entrance, and its brand panel is dark slate in both themes.
- Overview is reorganised: a Network health card with a column per status (click to open Monitoring filtered to it) beside six summary cards, Device types and Top groups side by side, and Current outages, Slowest devices and an Endpoints summary beside Favourites. The offline banner and Offline card jump to Current outages, and clicking a favourite endpoint opens its details.
- Monitoring: Highest latency and Devices by VLAN sit side by side and follow the table filters, the tables take their natural height, and Endpoints adds **Certificates Expiring**, listing the TLS certificates that expire soonest with days remaining. (#56)
- Monitoring popups: device and endpoint popups share an interactive heartbeat (hover for details, click to pin, arrow keys to step) and a larger response-time graph with zoom, long lists scroll inside their section, **Check now** sits beside Pause monitoring, and the endpoint popup shows the certificate issuer's organisation with the full issuer on hover.
- **Scan** (Discover devices) runs in the background: the dialog shows progress and elapsed time, the scan keeps running if you close it, only one manual scan runs at a time, and **Stop scan** cancels it. Host names come from parallel reverse-DNS lookups after the sweep, so a subnet without reverse DNS no longer hits the scan timeout. **API:** `POST /api/v1/discovery/scans` returns `202` with a scan to poll at `GET /api/v1/discovery/scans/{scan_id}`, or `409` with `scan_id` while another is running; `POST /api/v1/discovery/scans/{scan_id}/cancel` stops it. (#36)
- Inventory: Devices and Cloud assets open with a ring by type beside the summary cards; the Devices search stays in line with the filter buttons; the table grows with the page size; the Filters button shows how many filters are applied and clears them; and Enter on a Devices field starts editing it.
- IPAM is more compact: an Address space gauge beside the summary cards, the networks table at full width, and reservations, DHCP leases and Busiest subnets in a side column. The subnet view adds an address map of numbered tiles with the address, status and name on hover, Reserve for free addresses, and a usage bar.
- Locations show devices per location as a ring and VLANs as columns (click one to open that subnet in IPAM); Security opens with a Traffic mix ring, Top sources and compact ingestion counters.
- Admin is organised into labelled task panels with creation forms apart from libraries. Single Sign-On is a two-by-two grid of equal boxes, and two-column forms keep fields level when a label wraps.
- Admin System: a Version card with update status and What's new beside six summary cards, and storage, device status and backup-size charts above the syslog details; backups download from one **Download a backup** panel, and **Upload backup** waits until a file (and passphrase) is ready.
- Admin Notifications charts the last 14 days of deliveries and each method's recent activity and failures, with a methods-by-type ring. The list of supported services under the methods is gone; **Add method** offers each guided method and Custom Apprise URL for the rest.
- Groups permission lists scroll with a granted count, the security audit history is one line per event, and SNMP profiles show port, timeout and retries and can be edited.
- Tools and Exports only show what your role can use (cards you lack rights for are hidden instead of disabled), Exports shows recent download activity, and the passive and active network tool permissions describe what they allow accurately.
- Every API date and time is returned in UTC with a `Z` suffix.
- The all-in-one image records the real client address and scheme behind its nginx.

### Fixed
- Long device names on Topology are no longer cut off: map labels wrap, and the device list and details heading show the whole name.
- Monitoring no longer shows "No VLAN" for devices whose topology group has a VLAN, and its VLAN colours match the VLANs page.
- Endpoint popups on Monitoring and Overview show new checks while open instead of freezing, and the TLS certificate section keeps its Expires and Days remaining values visible instead of blank or cut off. (#56)
- Monitoring table headers run to the table's edge and line up with their data, and every endpoint heartbeat mark is visible.
- Device monitoring keeps its configured cadence when service checks are slow, so they no longer create false stale or unavailable gaps.
- Sign-out notices stay visible on the sign-in screen, a one-minute timeout reads "1 minute", and a rejected request that can't refresh the session opens the sign-in screen with "Session expired. Sign in again." instead of leaving a broken page.
- Inactivity logout stays disabled after saving and reloading Admin settings (the stored `0` is no longer read as one minute).
- The Security live event stream stays connected through token rotation and filter changes, reconnects after its token expires (for example after sleep), and ignores malformed messages.
- Profile and user responses report single sign-on as the sign-in source whenever an account is linked, and SuperAdmins can open the live syslog stream.
- Expand an existing External IP range—for example, `/26` to `/24`—by entering the larger range in Add external IP. Only missing addresses are added; existing details, statuses, locations and device links are preserved. (#53)
- IPAM tables use the shared table surface, and External IP columns and row actions stay aligned on narrower screens.
- Inventory live ping matches scheduled monitoring for public-IP devices, and workspace deep links survive session restoration.
- Tools keeps its narrow-width layout from first paint instead of switching about two seconds after load.
- Topology no longer restarts its live-status poll on every graph change, rebuilds the map in one batched update and cancels a pending layout save after navigating away.
- Discovery no longer holds the database during nmap, SNMP and notifications, viewing observations no longer writes to the database, and the live syslog stream no longer blocks the server while it checks who is connecting.

## [1.7.0] - 2026-10-17

### Added
- **Two-factor authentication for local sign-in** — users can turn on an authenticator-app code (TOTP) from **Profile → Security** by re-entering their password, scanning a QR code or entering the key manually, then confirming one code. Setup issues ten single-use recovery codes that can be copied or downloaded, and the dialog cannot be dismissed until the user confirms they are saved; recovery codes can be regenerated, and two-factor authentication turned off, after re-entering the password and a current code. Sign-in then asks for the 6-digit code, or a recovery code, after the password. SuperAdmins can require it for administrators or for all local users under **Admin → Security**; affected users without it are asked to set it up at their next sign-in. SuperAdmins can reset a user's two-factor authentication from **Admin → Users**, and a locked-out operator can run `docker exec <container> netmap-admin reset-2fa <username>` on the host. Resets sign the user out everywhere and are audited. Single sign-on, API keys, and password resets are unaffected, and failed codes count toward the existing login lockout and appear in Login history as "Failed (2FA code)".
- **Inactivity logout is optional** — Admin → System has a **Log out inactive users** switch. When it is off, users stay signed in until they sign out, their session expires, their password changes, or an administrator revokes the session; the HttpOnly refresh cookie, CSRF protection, and session revocation are unchanged. New installations start with it off. Upgraded installations keep their existing timeout (15 minutes unless it was changed). The unused `IDLE_TIMEOUT_MINUTES` environment variable has been removed from the documentation; the timeout has always been set in Admin.
- **Branded HTML email templates** — SMTP alerts and account emails now include a responsive NetMap-styled HTML version alongside the original plain-text fallback. SuperAdmins can choose the approved Login banner or clean stripe, set a brand name and accent, upload a bounded raster logo, add an installation link and footer, and include existing support details. Password-reset structure, expiry guidance, and security wording remain controlled by NetMap rather than accepting arbitrary HTML. Emails using the default logo no longer arrive with an image attachment — the logo is linked from the public NetMap repository rather than embedded, and recipients' mail clients never contact your installation. The settings show a live, scaled preview of the actual email as it will be sent, updated as you edit and before saving.
- **Portable encrypted database backups** — Admin backup managers can download a passphrase-protected `.nmbak` file using authenticated AES-GCM encryption with a memory-hard Scrypt key derivation. SuperAdmins can validate and restore encrypted backups without sharing the source installation's signing key; the passphrase is never stored by NetMap.
- **Check a device now** — authorised Monitoring users can run one device's enabled checks immediately from its details or port configuration, updating normal history and alerts without checking the rest of the fleet (#44).
- **Scheduled backup destination and naming** — operators can mount a destination with `BACKUP_DIR`; SuperAdmins can choose a filename prefix and date order. UTC time and a unique suffix prevent overwrites, and existing backups remain available (#43).
- **Resizable Security event columns** — drag any column divider in the Security event table to resize it; widths are saved per browser, and double-clicking a divider or choosing **Reset columns** restores the responsive default layout.
- **Documentation link in the sidebar** — a Documentation button above the theme toggle opens docs.netmap.dev in a new tab. It matches the other sidebar footer controls, shows as an icon with a tooltip when the sidebar is collapsed, and appears in the mobile bottom bar.
- **Your profile photo in the sidebar** — the Profile option displays your saved photo, with the usual icon as a fallback.

### Changed
- **External IPs are now a flat address register** — recording an address needs only the address itself; provider, account, and location stay available for organisation but are no longer required first. A single public IP or a `/32` can now be tracked directly, and Purpose (label) is optional again so an address can be released without deleting it (#42). Locations can be created inline from the same Add/Edit form. The former Provider → Service/area → Allocation → Address hierarchy, its utilisation/capacity view, and the **Inventory → Cloud assets** page are removed — a cloud asset was always just an inventory device, and "available" is now a status on a recorded address rather than spare block capacity. Existing installs upgrade automatically with no data loss: assignments and free addresses inside existing allocations are carried forward as address rows, with the allocation's name/service/description preserved as a note. The upgrade checks itself: it counts what it should carry forward against what it wrote and rolls the whole upgrade back on any mismatch, and it reports ranges it cannot read instead of dropping them. A location that still holds addresses cannot be deleted, and location names are unique.
- **Secure sign-in cookies follow HTTPS automatically** — when `AUTH_COOKIE_SECURE` is not set, sign-in cookies are marked `Secure` whenever `APP_URL` uses HTTPS. An explicit `AUTH_COOKIE_SECURE` value is still honoured, with a startup warning if it is `false` on HTTPS. HSTS stays opt-in: NetMap logs a startup warning while `SECURE_HSTS_ENABLED` is off for an HTTPS `APP_URL`, but never refuses to start. **Upgrade note:** if your `APP_URL` is `https://` but you also sign in over plain HTTP (for example by IP address), use the HTTPS address or set `AUTH_COOKIE_SECURE=false`. Missing HTTPS security settings never block startup; instead SuperAdmins see a warning on every workspace until Secure cookies, HSTS, and security headers are enabled.
- **Password-reset and account emails now use the configured SMTP notification profile** — a successful SMTP profile test now represents the settings used for self-service password resets, administrator resets, and welcome emails. Existing legacy SMTP settings remain supported as a fallback, and delivery failures are recorded in server logs while the public reset endpoint keeps its non-enumerating response. Administrator-initiated resets and welcome emails now log delivery failures too, and a reset that is skipped because `APP_URL` is not configured is logged as a warning instead of failing silently.
- **The unauthenticated settings endpoint returns only sign-in page fields** — `GET /api/v1/admin/settings/public` now returns the app name, login message, announcement, and support contacts instead of every system setting. Signed-in clients read the rest from `GET /api/v1/admin/settings/app`.
- **Login abuse protection covers source IPs by default** — failed-login throttling now combines the existing per-account threshold with a higher shared-NAT-safe IP threshold, and lockout responses include `Retry-After`.
- **Uploads and imported data are bounded and verified** — avatars and provider icons are decoded and inspected server-side, active SVG content and external references are rejected, device imports are capped at 5 MB and 5,000 rows, restore uploads stop at 256 MB, and notification/saved-search payloads have explicit limits.
- **CSV exports are safe to open in spreadsheets** — text that could be interpreted as a spreadsheet formula is neutralised while genuine numeric values remain numeric.
- **Release images are checked before publication** — CI scans the full Git history for secrets and blocks high-severity Python, production npm, and fixable container findings (Semgrep stays report-only while its baseline is triaged). Every image must also boot fresh and legacy HTTPS configurations on amd64 and arm64, and upgrade data from the published stable image with migrations, data and restart health verified, before it is published.
- **Every workspace follows one design system** — Overview, Inventory, Locations, Monitoring, IPAM, Tools, Security, and Exports share the same summary cards, spacing, content anchors, announcement banner placement, 44px panel title bars, and the common buttons, inputs, selects, searches, alerts, status pills, and loading skeletons. Summary cards drop their extra helper line and show a larger value and label. Admin System cards use helper-size introductions, and Restore from backup uses a themed file picker that shows the chosen file name.

### Fixed
- **Password resets respond straight away** — "Forgot password?" now answers immediately and sends the email afterwards, so the page no longer waits on the mail server (and takes the same time whether or not the account exists). In Admin → Users, Reset PW closes as soon as you save, shows a "Resetting…" notification, then reports whether the reset email was sent, failed, or was skipped because the user has no email address or account email is not set up.
- **Devices without an IP address are no longer probed** — monitoring and live status skip ping, TCP fallback and service checks for a device with no address and report it as Unknown, instead of retrying a blank address every cycle and logging `ICMP probe failed for :`.
- **Topology scroll-wheel zoom is steady again** — each wheel tick now zooms the map by the same small step (about 15% for a normal mouse wheel, smoothly on trackpads). Previously the map library guessed the scroll device from the first few ticks, and in some browsers, page-zoom or display-scaling setups it guessed wrong and zoomed about 2.5× per tick.
- **The separate-container backend starts again** — `docker-compose.yml` and `docker-compose.prod.yml` build the backend from `docker/backend.Dockerfile`, which still installed the old `python-jose` library and lacked `pyotp`, so the backend stopped at startup with `No module named 'jwt'`. It now installs the same packages as the all-in-one image. The all-in-one `xoriin/netmap` image was not affected.
- **Alert cooldowns survive database reloads** — device and endpoint alerts consistently compare stored UTC timestamps, allowing repeated alerts after the cooldown expires (#46).
- **Overview includes endpoint outages** — all enabled offline endpoints appear in Current outages, including endpoints that are not favourites. Status refreshes every 30 seconds and when the window regains focus, with visible refresh errors (#45).
- **The Security live stream recovers from dropped connections** — a dropped firewall-event connection now reconnects automatically with increasing back-off, keeps itself alive with a periodic heartbeat, and reloads the event list after reconnecting so events received while offline are not missed. The topbar shows whether the stream is connecting, connected, reconnecting, or paused.
- **Firewall live auto-scroll stays attached to the active stream** — new matching events now move the committed table viewport back to the newest row, and switching auto-scroll off or on no longer closes and recreates the live WebSocket connection.
- **Security saved-search controls fill the filter sidebar** — the saved-search picker and its action button now stack at full sidebar width instead of squeezing side by side.
- **Monitoring's favourite column header stays on top while scrolling** — scrolling the Devices table no longer lets rows slide over the header cell above the star column.
- **Monitoring no longer loops while updating the topbar status** — its relative-time formatter now has a stable identity, preventing repeated context updates and React maximum-update-depth warnings when Devices or Endpoints is open.
- **Sidebar buttons stay at the bottom when every menu is expanded** — the navigation list now scrolls on its own between the logo and the footer, so Collapse sidebar, Dark/Light mode, Sign out and the version line stay anchored to the bottom of the window instead of being pushed out of view. Applies to the expanded and collapsed sidebar in both themes.
- **Save profile photos beside the photo controls** — a Save photo button appears after changing or removing your photo, with errors shown there. Account details save separately.
- **The container image picks up Debian security updates promptly** — the image build now applies pending Debian package updates instead of inheriting whatever the Python base image shipped, clearing the OpenSSL fixes (CVE-2026-75804, CVE-2026-84782) that the base image had not yet absorbed. The CI image scan also always builds from a fresh base without layer caching, so a cached layer can no longer hide a newly fixed vulnerability.
- **The container image no longer carries avoidable helper-tool vulnerabilities** — startup now drops to the configured application user with Debian's maintained `setpriv` instead of the Go-based `gosu` binary, and build-only Python packaging tools are removed from the runtime image after dependencies are installed.
- **Dependency advisories are resolved** — PyJWT, urllib3, OAuthLib, AnyIO, and DOMPurify now resolve to versions above every currently reported patched-version floor. The locked backend and frontend dependency sets pass their production vulnerability audits with no known findings.

## [1.6.0] - 2026-08-25

### Added
- **External IP address management** — **IPAM → External IPs** provides a searchable Provider → Service/area → Allocation → Address view with status filtering, utilisation, expandable hierarchy, allocation icons, and address-level actions. New installations include AWS, Azure, and Google Cloud as an editable starter catalogue, with provider names, aliases, and marks managed from Admin.
- **Cloud assets inventory** — public addresses can be linked to Inventory devices and viewed at **Inventory → Cloud assets**, grouped by provider and device. The **Add to Inventory and Monitoring** workflow creates or links the corresponding device without duplicating addresses.
- **Safe address and reservation workflows** — individual public addresses can be removed without deleting neighbouring addresses in the same range, and a reserved internal IP can be converted into a device through a confirmed, audited operation. NetworkAdmin receives the new **Claim reserved IPs** permission by default, and custom roles can be granted it independently.
- **Administrative duties can be safely delegated** — custom roles can separately manage users and sessions, notifications, the device catalogue, SNMP profiles, audit access, diagnostics, backups, automation, and discovery. SuperAdmin is visible as an immutable full-access role, custom roles can be SSO defaults, and delegated administrators cannot bypass SuperAdmin safeguards.
- **Port Monitoring is easier to organise** — service checks can be edited without recreating them, sorted alphabetically, or arranged manually using drag-and-drop. The selected order is reflected in both the Port Monitoring configuration list and device service badges.

### Changed
- **External IP setup is essentials-first** — adding an allocation starts with its name, address or range, and optional provider. Service, account, region, icon, and notes remain available under **More details**, while search and status controls sit in the External IPs panel header.
- **Navigation and sign-in links work more naturally** — Inventory, Monitoring, IPAM, and Admin sections remember their expanded state during a signed-in session, reset that state on sign-out, and use separate navigation and disclosure controls. Destinations—including the single sign-on action—retain their established application styling while behaving as native browser links, so right-click, middle-click, and Ctrl/Cmd-click can open them in another tab.
- **Data tables share the same application presentation** — Monitoring, Inventory, IPAM, and Administration use the common panel, header, row-density, hover, numeric, address, and right-edge action treatments in both themes. External IPs and Internal networks also distribute their columns across the available width so operational fields remain easy to scan without losing the External IP hierarchy.
- **Monitoring information is easier to scan** — full device names and addresses use the available Device column width, heartbeat history remains beneath them, and low-level service-check errors are translated into concise messages such as `Connection refused`, `Timed out`, and `Host unreachable`.

### Fixed
- **Inventory and Topology interactions are console-clean** — Inventory rows use independent keyboard-accessible controls for opening details, selecting devices, and toggling favourites instead of nesting controls inside one another. Topology panel-hover feedback uses supported Cytoscape overlays rather than ignored shadow properties.
- **Users administration actions stay aligned** — Reset password, Unlock, Logout, and Audit remain on one evenly spaced line at the table's right edge, including when every action is available.
- **Dependency and code-scanning findings are resolved** — upgraded `cryptography` to 50.0.0, DOMPurify to 3.4.14, and transitive `nanoid` to 3.3.18; scheduled-backup operations now accept only regular files discovered through NetMap's fixed backup directory and ignore symlinks; API-key storage continues to use keyed HMAC-SHA256 through an implementation recognised correctly by static analysis.
- **Fresh installations no longer lose user-account columns during startup** — the legacy custom-role migration rebuilt a newly created `users` table from an obsolete fixed column list, silently dropping What's New acknowledgement and entity-colour preference fields while later migrations were still marked complete. The rebuild now skips already-correct schemas, preserves every live column when an old role constraint genuinely needs removal, and migration `0072_user_schema_repair` repairs affected databases without deleting users.
- **Custom roles are enforced consistently** — saving the role matrix now updates custom roles as well as built-in roles, effective permissions drive the SPA's workspace and action controls, and built-in roles cannot be deleted through the API.

## [1.5.1] - 2026-08-17

### Fixed
- **Topology device icons no longer flicker at their hover boundary** — hovering a map device now keeps its invisible Cytoscape pointer target at a stable size while the visible icon receives the highlight, preventing rapid mouseover/mouseout oscillation near the icon edge.
- **Overview shows device operating systems** — the OS entered when adding or editing a device now appears in the Overview device lists, alongside its address and device type, instead of being visible only in Inventory.
- **Overview favourites use one continuous list** — favourited standalone endpoints now sit directly alongside favourited devices without a separate endpoint divider, while retaining their live status, heartbeat, uptime, and response-time details.
- **Expected-offline devices stay healthy everywhere** — Overview and Inventory now use the same expected-vs-observed device health model as Monitoring, so a device you have deliberately marked "expected offline" reads the same on every page instead of green in one place and red in another. It stays healthy in Overview's summary counts, health donut, favourites list, favourite drilldown, and recent rows, and in Inventory's status column, status filter, and stat cards; only an unexpected state raises the red alert. A device you have deliberately marked offline reads "expected offline" in green; everything else keeps its plain status wording.
- **Topology link labels resize with their slider** — the Display panel's "Link labels" slider had no effect on the canvas because link labels are drawn as overlay elements while the slider only fed the export renderer. Dragging it now resizes the labels, and the link-speed chip scales with them.
- **Paused devices show a visible status mark** — a paused, retired, or disabled device previously rendered an invisible status dot and a blank status pill on Overview. Both now use a distinct muted, hollow/dashed treatment that reads as "not being probed" rather than "unknown".
- **Endpoint times convert from UTC to browser-local time** — standalone endpoint and endpoint-history API responses restore the UTC offsets SQLite drops, preventing UTC clock values from being parsed as already-local timestamps.
- **Device times convert from UTC to browser-local time** — topology device responses now restore the UTC offsets SQLite drops for last-checked, created, and updated timestamps, so Overview, Inventory, and Device details no longer display them shifted by the browser's timezone.
- **Deleting a device clears every user's favourite** — device removal now explicitly deletes its per-user favourite rows as well as relationships, preventing deleted device ids from lingering in Overview favourites when SQLite foreign-key cascades are disabled.
- **DHCP service-check devices are alphabetical** — the multi-device picker sorts by display name, hostname, then IP before applying search, making large inventories predictable to scan.
- **Host discovery returns available DNS names and labels unscanned ports accurately** — nmap reverse lookup is enabled again, while ping sweeps now say "Ports not scanned" instead of implying that a port scan found none. Basic port detection remains the explicit option for probing common TCP ports.

### Added
- **Star an endpoint to pin it on Overview** — standalone HTTP/HTTPS endpoints can now be favourited from the star column in Monitoring → Endpoints, and favourited endpoints appear alongside favourited devices in one continuous Overview Favourites list with their heartbeat, 24h uptime, and average response time. Selecting an endpoint opens Monitoring directly on its Endpoints tab. Favourites are per-account, and endpoints never inflate inventory device totals. Migration `0062_user_monitor_favourites`.
- **OS column in Inventory** — the device list shows each device's operating system beside its device type, sortable and searchable, so an OS entered on the Add Device form is visible without opening the device details panel. Devices with no OS recorded sort last. The column is resizable like the others; stored column widths reset once to make room for it.
- **Interactive Swagger UI API documentation** — `/docs` now serves a bundled, offline-capable Swagger interface for the NetMap API, including session and API-key authentication support without depending on a public CDN.

### Changed
- **Successful container startup has a framed NetMap banner** — after nginx and the backend pass the public health check, container logs now print the NetMap network mark and wordmark inside a large ASCII frame, with centred ready-on-port status and a link to the documentation site.
- **Windows DHCP bridge-mode guidance is explicit** — the service-check form explains that Microsoft DHCP may ignore DHCPINFORM when the Docker bridge `ciaddr` is outside every served scope, and recommends host networking for that setup.

## [1.5.0] - 2026-08-02

### Community acknowledgements
- Thanks to @WindowsStar for suggesting [DHCP-aware monitoring](https://github.com/xoriin/NetMap/issues/20), [HTTP/HTTPS monitors](https://github.com/xoriin/NetMap/issues/21), a distinct [paused-device health state](https://github.com/xoriin/NetMap/issues/22), and [expected-offline monitoring](https://github.com/xoriin/NetMap/issues/26).
- Thanks to @MFKDGAF for suggesting [external IP tracking](https://github.com/xoriin/NetMap/issues/23) and for highlighting where the [network-discovery documentation](https://github.com/xoriin/NetMap/issues/27) needed to be clearer.

### Added
- **Endpoint heartbeats in the Monitoring table** — standalone HTTP/HTTPS endpoints now show their latest 30 check results inline, matching the at-a-glance heartbeat treatment used by inventory devices without requiring the endpoint popup.
- **External IP address management** — IPAM now tracks provider-assigned public allocations alongside internal subnets without mixing their data. Choose **Add subnet → External range** and enter either a CIDR or a start–end range containing at least two usable addresses. Each allocation records provider/account references, owner, service, status, tags, notes, utilization, and a paged per-address map. Public-range validation rejects private or special-purpose records, overlapping allocations are blocked, and resizing cannot orphan an existing assignment. Migration `0061_external_ip_tracking`.
- **DHCP-aware service checks** — Monitoring can safely validate an inventory device acting as an IPv4 DHCP server. The device-scoped check sends `DHCPINFORM` to UDP 67 and requires a matching `DHCPACK`; it never discovers, requests, renews, reserves, or releases an address. Probe failures now retain a clear diagnostic in the device monitoring drilldown, and the all-in-one image includes only the low-port bind capability required for the DHCP client reply.
- **Expected device state monitoring** — writable users can mark a device as expected online or expected offline from its Monitoring popup using the themed **Upside down** switch. Fleet health, status details, filtering, alerts, and row state distinguish a deliberately offline device from an unexpected outage.
- **Device type filter in Inventory** — a device type picker sits alongside the group, location, and status filters. It lists only the types actually present in your inventory rather than all built-ins, with the same icons and colours as the table.
- **Device type icons and colours in the device dialog** — the Add/Edit Device window's Device type picker now shows each type's icon and colour instead of a plain dropdown.
- **Colour-coded VLAN/group, location, and device type columns in Inventory** — these columns now show coloured chips instead of inline dropdowns and plain text, so the table reads at a glance. Colours are managed in Admin → Device icons (a colour picker beside each device type, plus a Group & location colours panel); anything without an explicit colour gets a stable automatic colour derived from its name. Device type chips tint their existing icon rather than adding a separate swatch. The same chips appear in the device details panel, and the group/location filter dropdowns above the table show matching swatches. Per-device group and location are still changed from the device details panel (double-click the field) or the Inventory bulk-edit menu. Migration `0057_topology_group_color`.
- **Turn colour-coded columns off** — Profile → Appearance has an on/off switch for the coloured chips. It's a per-account preference stored on the server, so it follows you across browsers and devices and doesn't affect anyone else. When off, the chips stay the same shape and size but render neutral grey, so nothing shifts in the table. Migration `0058_user_entity_colors`.
- **Bulk-edit dropdowns match the table** — the VLAN / Group, Device type, and Location pickers in Inventory's Bulk menu now show the same colour swatches and device-type icons as the table rows, so a value is recognisable at a glance instead of by reading each label.
- **Resizable Inventory columns** — the Inventory table's columns can be dragged to resize like the Monitoring fleet table, with widths saved per browser; double-click any divider to restore the default layout.
- **Advanced HTTP/HTTPS monitor options** — standalone monitors now support flexible accepted status codes and ranges, custom headers, JSON/form/text/XML request bodies, Basic/Bearer/OAuth2 client-credentials/mTLS authentication, encrypted write-only secrets, proxies, custom CAs, redirect limits, separate retry intervals, cache busting, inverted monitors, keyword assertions, JSON-path assertions, descriptions, tags, response-size diagnostics, and TLS issuer/expiry tracking. The polished add/edit dialog uses focused General, Request, Validation, and Security folder tabs attached directly to one shared settings window—the same visual construction as the Monitoring Devices/Monitors switcher—and reveals only options relevant to the selected method and authentication type. The monitor overview shows assertion, request, authentication, and certificate health at a glance. Admin → Alerts adds a certificate-expiry trigger that can target one monitor or all monitors. Existing monitors retain their configured status range through migration `0056_monitor_http_options`.
- **API keys for external access** — external scripts and integrations can now call the NetMap REST API with registered API keys instead of a browser session. Create keys from Profile → API keys (name + optional 30/90/365-day expiry; the key is shown once at creation), send them in an `X-API-Key` header, and revoke them at any time; SuperAdmins can view and revoke any user's keys from Admin → Security → API Keys. A key carries exactly its owner's role permissions (evaluated live, so role changes apply immediately), every existing `/api/v1` endpoint works over API keys with the same JSON responses and permission gates as the web app, and keys are stored only as HMAC-SHA256 hashes — never in plaintext. Built-in abuse protection: per-key request rate limiting (default 120 requests/minute, configurable via `API_KEY_RATE_LIMIT_*`) and automatic lockout of sources repeatedly presenting invalid keys, both persistent across restarts. Key lifecycle events (create/revoke/lockout) are audit-logged. The syslog live-event WebSocket still requires a session token (documented limitation). See `docs/API_ACCESS.md` for a usage guide. Migrations `0045_api_keys`, `0046_api_key_rate_limit`.
- **Shareable topology layouts** — the Topology toolbar gains a Layouts manager: save the current canvas arrangement under a name, load or delete saved layouts, and share a layout with other users via a short share code. Another user enters the code to import their own independent copy (positions and display preferences). Codes can be revoked at any time; imported copies are unaffected. Migration `0048_layout_share_codes`.
- **What's New shown once per user** — the post-update What's New popup is now acknowledged per user account on the server instead of per browser, so it no longer re-appears in new browsers, devices, or after cleared site data — and each user on a shared machine gets their own one-time showing. It can still be reopened any time from Admin → Version → What's New. Migration `0047_user_whats_new_ack`.
- **Interactive offline bar on Overview** — the offline-devices banner now expands in place (like the IPAM conflicts banner) into a detail panel listing each offline device with its IP, type, group, and last-checked time, plus a jump to Inventory.
- **Topology: find device** — a search box in the topology toolbar filters by name, hostname, or IP; picking a match pans and zooms to the device with a highlight pulse.
- **Topology: path highlighting** — a new Path mode highlights the shortest link path between two clicked devices and dims everything else, making "what does this depend on?" answerable at a glance. Click the background or exit Path mode to clear.
- **Topology: status-change pulses** — devices whose live status changed since the previous poll briefly pulse amber, so an outage or recovery draws the eye without hunting for colour changes.
- **Topology: link speeds** — links can carry a speed (10 Mbps – 100 Gbps) set in the link form; edges render thicker for faster links and the speed appears in the edge label. Migration `0049_relationship_link_speed`.
- **Topology: mini-map** — a corner overview shows all node positions and the current viewport rectangle; click anywhere on it to pan the main canvas. Built in-house, no new dependencies.
- **Topology: shared-layout preview** — before importing a shared layout code, a Preview button shows the layout's name, node count, last update, and a dot-plot of its arrangement.
- **Topology: bulk select and assign** — shift-drag box-selects multiple devices; a floating action bar assigns the selection to a group and/or site in one operation (dragging one selected node moves the whole selection, as before).
- **Ping-loss percentage alert rule** — Admin → Alerts now offers a "Ping loss above threshold" trigger: fires when a device's ICMP probe failure rate over a configurable trailing window (default 60 minutes) reaches a configurable percentage threshold, reusing the existing notification channels and cooldown. Migration `0050_alert_rule_ping_loss`.
- **IP reservation expiry reminders** — Admin → System can enable a background check that notifies configured notification channels a set number of days before an IPAM reservation's expiry date (default 3 days), so reservations don't lapse unnoticed.
- **PDF export for the topology canvas** — the Topology toolbar's export menu gains a PDF option alongside PNG/SVG, rendering the canvas — including zone, device, and edge labels — as a single-page landscape PDF with no new dependency.
- **Dedicated login history view in Admin Security** — the Login & Audit History panel gains an "All activity" / "Login history" toggle; login history shows time, user, result (success, failed, blocked by rate limit, blocked by SSO requirement, or logout), and source IP for each event.
- **Support contact info in Admin System settings** — SuperAdmins can set a support email and/or URL that's appended to password-reset emails ("Need help? Contact …"), giving users somewhere to turn if a reset doesn't work.
- **Restore dry-run validation** — Admin → System → Database backup & restore now validates an uploaded backup file before touching the live database: signature, SQLite integrity check, expected-table check, and a preview of device/user/subnet/table counts and file size. Restoring is only offered after validation passes, and now requires typing `restore` to confirm — this replaces the live database entirely and cannot be undone.
- **HTTP/HTTPS monitoring** — service checks (Monitoring → service checks) gain full HTTP/HTTPS support: request method (GET/HEAD/POST/PUT/DELETE/OPTIONS/PATCH), an expected response-status range (default 200–399, configurable), an optional per-check timeout override, an opt-in "verify TLS certificate" toggle (checks default to unverified since self-signed certs are common on LAN devices), and a "follow redirects" toggle. Every check now records response time and — for HTTP/HTTPS — the returned status code, shown in the Monitoring table's service badges and the device drilldown panel. Migration `0052_service_check_http_options`.
- **Service check alert rules** — Admin → Alerts gains two new triggers: "Service check goes down" fires the moment a specific (or any) service check transitions from up to down, and "Service check response time above threshold" fires when a check's response time exceeds a configurable millisecond threshold. Both can be scoped to one service check or left to apply fleet-wide, and reuse the existing notification channels and cooldown. Migration `0053_alert_rule_service_check`.
- **Scheduled backups with retention** — Admin → System gains a background backup schedule: enable it, pick an interval (6h/12h/daily/weekly) and how many backups to keep, and NetMap writes a signed backup to disk on that cadence, automatically deleting the oldest copies beyond the retention count. The same panel lists existing scheduled backups with size and timestamp, and lets you download or delete any of them.
- **Login history CSV export** — the Login History view in Admin → Security gains an Export CSV button, downloading the currently filtered (all-users or single-user) login history as a CSV with time, user, result, and source IP.
- **Clear all network changes** — the Network changes dialog (Overview and Inventory) gains a Clear all button that resolves every pending change at once, with a typed confirmation for 5 or more. Rows are also clickable now — new device, IP change, and field change rows jump to Inventory, disappeared-device rows jump to Monitoring — making the list feel interactive instead of a static log.
- **Standalone HTTP/HTTPS uptime monitoring** — Monitoring now supports Uptime-Kuma-style monitors that track any HTTP/HTTPS endpoint independently of inventory devices: method, expected status range, timeout, TLS verification, redirect following, retries-before-down, and a per-monitor check interval (20s–1h). Monitors are checked by a dedicated background scheduler, keep 30 days of check history, and report 24h/7d uptime and average response time. The Monitoring page gains a "Monitors" tab — styled as a folder tab attached directly to the existing Devices table panel rather than a separate page — with its own stat row, add/edit/pause/delete controls, and a drilldown showing a heartbeat strip and recent check history per monitor. Two new alert rule triggers, "Standalone monitor goes down" and "Standalone monitor response time above threshold", reuse the existing notification channels and cooldown and can be scoped to one monitor or fleet-wide. Migrations `0054_alert_rule_monitor` plus the new `monitors`/`monitor_check_history` tables.
- **Monitoring device table gains a fixed sticky header** — the Devices table on the Monitoring page now scrolls within its own panel (column headers stay pinned) instead of the whole page scrolling past the header row.

### Fixed
- **Container readiness waits for the backend** — nginx no longer starts before Uvicorn has created its Unix socket, eliminating transient `/api/health` 502 responses during slow database maintenance. Startup allows up to five minutes for the backend, fails clearly if it exits, and prints `netmap: startup complete` only after the full nginx-to-Uvicorn health path responds successfully.
- **Inventory latency matches Monitoring** — the Inventory Latency column now shows the same 24-hour average RTT used by Monitoring and refreshes its values in place.
- **IPAM map legend colours are visible** — the portalled subnet-detail window now carries the IPAM status palette into its legend, so Device, DHCP lease/range, Reserved, Gateway, Free, and Net/Broadcast keys remain distinct in both themes.
- **Topology group headers stay clear of device icons** — group cards now reserve a dedicated title/count inset large enough for the rendered device frames and labels at normal canvas zoom, and the pointer-transparent header layer remains above device overlays so nearby status dots or icons cannot clip its text.
- **API keys can be identified without exposing them** — Profile and Admin Security show only a password-style mask plus the final four characters of each key, never its lookup prefix or secret. New key suffixes are stored at creation; existing keys acquire the suffix after their next successful use. Migration `0060_api_key_display_suffix`.
- **Monitoring filters and favourites are consistent with Inventory** — device-type and status selectors use the same icon/colour-aware control treatment as Inventory, Monitoring device types come from the same canonical inventory data, and the fixed favourite column now stays at the left edge in both tables.
- **Discovery documentation now points to the actual workflow** — the README directs users to Inventory → Scan or Topology → Scan, clarifies that Nmap is bundled inside the NetMap container, distinguishes discovery from CSV/JSON import, and explains the host-networking/SNMP options for MAC discovery.
- **Inventory bulk menu closes when you click away** — the Bulk menu previously stayed open until you clicked its own button again; it now dismisses on an outside click or Escape. Escape closes an open dropdown inside the menu first, rather than the whole menu.
- **Popups now share one readable application-wide palette** — Add/Edit Device, Location, Discovery Scan, Add/Edit Link, VLAN, IPAM, Admin, confirmation, Monitoring, and other shared dialogs now inherit the same lifted navy hierarchy introduced by the monitor editor: distinct header/footer and section surfaces, darker inputs, blue-grey borders, brighter labels, muted supporting text, and restrained focus states. The palette is defined through shared `--nm-modal-*` tokens and `components.css`, with a canonical example and agent rules documented to prevent workspace-specific popup colours from drifting apart.
- **Monitoring tab colours now match Inventory** — the Devices/Monitors switcher and the General/Request/Validation/Security monitor-editor tabs use the same restrained teal hover and selected states as the Inventory quick-filter tabs, plus the standard accent focus ring. Their default outlines and attached panel seams now use the softer standard border so the controls do not look individually boxed in. The monitor editor now follows the readable Monitoring popup palette as well: a lifted navy header and form surface, darker inputs, blue-grey field borders, brighter labels, and quieter supporting text. The shared states adapt consistently in light and dark mode.
- **Monitor editor stays still while changing tabs** — the Add/Edit Monitor dialog now keeps a stable responsive height, with General, Request, Validation, and Security scrolling inside the shared settings window instead of resizing and re-centering the entire popup whenever their content heights differ.
- **General monitor setup no longer needs its own scrollbar** — identity fields now use a compact name/method and description/tags layout, retry timing sits alongside the other schedule values, and status validation, inversion, and cache busting live under their relevant Validation or Request tabs. General remains fully visible at normal dialog sizes while advanced tabs retain scrolling when conditional settings require it.
- **Monitors tab layout and HTTP overview** — Devices and Monitors remain separate rendered views, with background-free rounded tabs attached to the active table window. The Monitors window now has a dedicated table header like Devices: endpoint count, status selector, name/URL search, and **Add monitor** in the top-right action area. Its responsive table keeps metric/action columns readable, lets URL consume available space, and scrolls instead of crushing cells. Clicking a monitor opens the same hero-style drilldown used by devices, tailored for HTTP: uptime and latest response summary, success/failure rate, fastest/slowest/p95 response, common/latest HTTP status, failure streak, request/TLS/redirect configuration, heartbeat, and recent response history. The popup is portalled outside the scroll-heavy table tree and uses a non-blurred dimmer so opening and scrolling it does not force the browser to continuously repaint the table beneath it.
- **Monitoring page loads faster** — the device list endpoint's 24-hour and 7-day uptime rollups had to read a row from the table for every history record they aggregated, which on a week of fleet history meant hundreds of thousands of scattered reads on each uncached load; a wider index now answers both from the index alone, and the heartbeat query no longer builds full ORM objects for records it only reads a few fields from. The page also paints its summary cards and toolbar as soon as the fleet summary arrives instead of waiting for the slower per-device rollups. Migration `0055_monitor_history_uptime_index`.
- **Monitoring page no longer scrolls as a whole** — the device table's panel was sized with a hardcoded estimate of the height of the page header, stat cards, and offline-alert bar above it. Whenever that estimate was wrong — the alert bar appearing, stat cards wrapping on a narrow window — the panel overshot the viewport and reaching the bottom of the table scrolled the entire page, pushing the pagination controls out of reach. The panel is now sized from the space actually left over, so only the table scrolls and the pagination bar stays put.
- **Monitoring column resizing only resizes the column being dragged** — shrinking a column in the Devices or Monitors table handed the freed space to the other columns, so neighbouring columns visibly moved during a drag. Each column now keeps its width until it is dragged itself, and the table scrolls sideways when the columns outgrow the panel. Double-clicking any column divider resets every column to its default width.
- **"Database is locked" errors under concurrent load** — saving a topology layout (or any other write) could intermittently fail with a 500 while background work held the SQLite write lock. Four causes were addressed: the standalone monitor service no longer keeps a database connection checked out while it runs HTTP probes and sends notifications; the daily history-retention purges (device monitor history, monitor check history, notification deliveries) now delete in small committed batches instead of one long transaction that blocked every other writer; the lock wait was raised from 5 to 20 seconds; and the connection pool was enlarged so the request threadpool no longer competes with background services for connections.
- **Topology autosave no longer writes an audit entry every few seconds** — dragging the canvas autosaves roughly every two seconds, and each save was recording a `topology.layout_saved` audit row, adding write pressure and burying real activity in Admin → Security's audit log. Explicit named-layout saves are still audited.
- **Overview and Inventory summary cards now clickable, matching Monitoring** — Inventory's Devices/Online/Offline cards apply the matching status filter (click again to clear), same as Monitoring already did. Overview's Total devices card jumps to Inventory, Online jumps to Monitoring, and Offline expands the offline-devices panel in place — previously only Monitoring's cards responded to clicks.
- **Overview's Users card replaced with Avg RTT** — the account-count card wasn't a useful at-a-glance network health signal; it now shows fleet-wide average response time (same data already used by Monitoring) and jumps to Monitoring on click.
- **Overview's remaining summary cards now clickable** — Groups / VLANs jumps to the VLANs workspace, Links jumps to Topology, completing click-through navigation for every card in the row.
- **Paused devices no longer counted as offline on Overview** — devices with monitoring paused (or a non-active lifecycle) were appearing in the Overview offline bar and offline counts. They are now tracked as their own "Paused" category in the health donut and breakdown, and the reachability percentage is measured against actively monitored devices only.
- **Fewer false-positive network-change observations** — when a previously "disappeared" device comes back in a later scheduled sweep, its open observation is now resolved automatically; devices that recently went through a disappear-and-return cycle (typical wifi clients) don't re-raise a disappeared alert for 7 days; and resolving a "new device" observation now permanently dismisses that hardware (by MAC; 14 days by IP when no MAC is known) instead of re-alerting every time it rejoins the network.
- **Network-changes review readability** — long entries in the changes-detected review dialog (new devices, previously discovered hosts) now wrap instead of being cut off with an ellipsis.
- **Container startup tolerant of restricted chown on bind mounts** — if the container can't `chown` `/app/data` or `/tmp/nginx` (some rootless or managed bind-mount setups reject it), startup now logs a warning and continues instead of failing, assuming the mount is already writable.
- **Announcement banner misaligned on Topology, Inventory, and Security** — the announcement banner shown below the page header was offset from the content beneath it on these three routes (a fixed side margin didn't account for each route's own container padding). It now lines up exactly with the page content on all three, in both themes.

### Security
- **Upgraded `postcss` to 8.5.25** — resolves the source-map path traversal and arbitrary `.map` file disclosure advisory GHSA-r28c-9q8g-f849 in the frontend build toolchain.
- **Upgraded `Pillow` to 12.3.0** — resolves 13 advisories (CVE-2026-59197/59198/59199/59205/54060/55379/55380 and others): heap out-of-bounds read/write bugs in `ImageFilter.RankFilter`, `Image.paste()`/`Image.crop()`, `ImageCmsTransform.apply()`, and McIdas AREA file loading; decompression-bomb-check bypasses in `BdfFontFile`, `GdImageFile`, `FontFile.compile()`, and `PdfParser.PdfStream.decode()`; a JPEG2000 tiled-decode memory-growth DoS; an `EpsImagePlugin` infinite-loop DoS; and an OS command injection in `ImageShow.WindowsViewer.get_command()`. Pillow is a transitive dependency (via `reportlab` for PDF export) — the app has no direct `PIL` imports.
- **Upgraded `pydantic-settings` to 2.14.2** — resolves `NestedSecretsSettingsSource` following symlinks outside `secrets_dir`, which could read arbitrary local files and bypass `secrets_dir_max_size` (GHSA-4xgf-cpjx-pc3j). NetMap's `Settings` does not use `secrets_dir`, so this dependency was not actually reachable, but the fix is applied regardless.
- **Upgraded `dompurify` to 3.4.12** — resolves `CUSTOM_ELEMENT_HANDLING` bypassing the `afterSanitizeElements` hook for allowed custom elements (GHSA-c2j3-45gr-mqc4).

## [1.4.0] - 2026-07-05

### Added
- **Single sign-on via OpenID Connect (OIDC)** — NetMap can now authenticate against any OIDC provider (Authentik, Authelia, Keycloak, Zitadel, Okta, Microsoft Entra ID, Google Workspace) using Authorization Code + PKCE. Configure via environment variables (`OIDC_ENABLED`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, …) or in-app under Admin → Security → Single Sign-On (DB settings override env; the client secret is stored encrypted and is write-only in the API). The login screen gains a "Continue with SSO" button alongside the existing username/password form. Security baseline: signed ID-token verification via provider JWKS (asymmetric algorithms only), issuer/audience checks, state + nonce validation bound to the browser with a single-use server-side transaction, PKCE S256, verified-email enforcement, optional email-domain allowlist — and no provider tokens ever reach the browser; a successful callback issues the normal NetMap session cookies. Includes identity linking by provider subject with optional first-time linking by verified email, optional auto-provisioning with a conservative default role (never SuperAdmin), group/role claim mapping with local-role precedence by default and explicit opt-in for provider-managed roles or SuperAdmin grants, an Admin "Test provider" diagnostic action, per-user auth-source (SSO) badges in Admin → Users, audit events for every provision/link/login/settings change, and an optional "Require SSO" mode with guard rails (provider must verify and an active SuperAdmin must exist) that always preserves SuperAdmin local login as the emergency recovery path. Migrations `0043_oidc_login_states`, `0044_external_identities`.
- **Toast notifications** — actions across the app (deletes, saves, imports) now confirm success or surface failures in a bottom-right toast stack instead of failing silently or relying on scattered inline text.
- **Styled destructive-action confirmations** — deleting devices, links, groups, locations, subnets, reservations, DHCP leases, schedules, roles, and saved searches now opens a consistent danger-styled dialog with consequence text; bulk device deletes of 5+ require typing `delete` to confirm.
- **Workspace crash containment** — an unexpected error in one workspace now shows a retryable fault card while the rest of NetMap keeps working, instead of a white screen.
- **Loading skeletons** — workspaces show shimmer skeleton layouts while data loads (route changes, VLANs, IPAM) instead of blank panels or plain "Loading…" text.
- **Response-time (RTT) threshold alert rules** — Admin → Alerts now offers a "Response time above threshold" trigger with a configurable millisecond threshold (per device or fleet-wide). The background monitor fires the rule when a device's probe RTT exceeds the threshold, reusing the existing notification channels and cooldown; a persistent high-latency condition re-alerts once per cooldown period. Migration `0036_alert_rule_threshold_ms` adds `alert_rules.threshold_ms`.
- **Pause monitoring per device** — devices can be paused from the device form or the Pause/Resume button in device details. Paused devices are skipped by live/background probes (no false offline alerts), show a gray "paused" status in Monitoring (with a Paused filter and fleet paused count), and stay in inventory/topology. Migration `0037_device_monitoring_fields`.
- **Device lifecycle states** — devices carry a lifecycle of planned / active / retired / ignored. Only active devices are monitored; the rest render as paused in Monitoring and show a lifecycle badge in device details.
- **Flapping detection** — devices whose status changes 4+ times within an hour get a "flapping" badge in the Monitoring table, and a new "Device is flapping" alert rule trigger fires through the normal notification channels with per-rule cooldown.
- **Notification delivery history** — every alert notification attempt is recorded (rule, target, sent/failed, provider error summary) and shown in Admin → Alerts → Delivery history. Records are pruned after 30 days. Migration `0039_notification_deliveries`.
- **Generic webhook notification method** — Admin → Notifications now offers "Generic webhook": NetMap POSTs `{"title": "NetMap", "message": …}` as JSON to any HTTP(S) endpoint, with an optional bearer token. Respects the private-target egress blocking setting.
- **IPAM next-available-IP** — the Reserve IP dialog can fill in the next free address of the selected subnet with one click, skipping used IPs, the gateway, and the DHCP pool.
- **IP reservation expiry dates** — new reservations default to an expiry 90 days from today, expired reservations are flagged in the reservations table, and a "Clear expired" action removes them in bulk. Migration `0040_ip_reservation_expiry`.
- **Saved security searches** — the Security workspace can save the current filter set under a name and re-apply or delete it from a dropdown. Saved per user. Migration `0041_saved_security_searches`.
- **What's new popup** — after login, authenticated users see a once-per-installed-version popup summarising the changelog for the version they're running. It does not prompt when a newer tag is merely available; Admin → Version can reopen it manually. GitHub release notes for `v*` tags are generated from the same `CHANGELOG.md` in CI.
- **Managed custom device types** — Admin → Devices & Icons can add reusable custom device types, edit/rename them, assign a default Tabler icon, and remove unused custom types. Device forms, Inventory bulk actions, Topology, and Overview all consume the same managed type list. Migration `0042_device_types`.
- **Interactive monitoring summary cards** — the Monitored/Online/Offline cards in Monitoring now click to apply the matching status filter (click again to clear).
- **GitHub Actions security scanning** — a new report-only `security-scan.yml` workflow runs Semgrep SAST plus `pip-audit` and `npm audit` on pushes, pull requests, and a weekly schedule. All jobs are non-blocking until the baseline is triaged.
- **Instant Monitoring re-entry** — the Monitoring workspace keeps an in-memory stale-while-revalidate snapshot of the fleet summary, device table, and service checks. Returning to Monitoring renders the last known data immediately, then refreshes with a lightweight delta request when fresh or a full refresh when stale.

### Changed
- **Reorganised the Profile page** — everything now lives in one full-width panel: an identity header (avatar, name, username, role, sign-in method), Account details beside Preferences, then Password with its three fields across, then API keys with its Create button in the section heading. Previously each setting sat in its own card in a two-column grid that left large gaps beside the shorter cards, and username and role appeared as greyed-out form fields. Listed API keys now show a masked key with a button to copy the key prefix.
- **Sidebar collapse control** — the collapse/expand button now stays in the bottom utility area above a subtle separator in both sidebar states, and the collapsed Inventory badge now sits at the icon's top-right corner instead of pushing it off-centre or overlapping it.
- **HTTP/HTTPS monitoring scope clarified** — the current service-check groundwork is no longer described as the finished uptime-monitoring workflow; the dedicated HTTP/HTTPS monitoring method with per-check targeting, response timing, and alert integration remains planned.
- **CI and bundle analysis cleanup** — GitHub workflows now use current major action versions for the Node 24 runner runtime, and normal production frontend builds skip the bundle visualizer unless explicitly run in analyze mode.
- **Browser tab titles now show only the current screen** — authenticated pages use their page name without the `NetMap —` prefix, and login/setup/reset/loading states now show their own tab title instead of inheriting Overview.
- **What's New release notes now render inline Markdown** — changelog bullets in the popup preserve formatting such as links, inline code, emphasis, strikethrough, and bold text while sanitising rendered HTML before display.
- **What's New actions** — the release-notes action now sits to the left of the close action in the popup footer, "Got it" is the primary action, and the Admin → Version "What's new" control now matches the primary admin action buttons.
- **Overview favourites cache** — favourite monitoring rows render from a per-user local snapshot while Overview refreshes live monitoring data in the background, avoiding the empty/loading lag on page entry.
- **Overview card surfaces** — the Overview summary cards and panels now use the same restrained linear-gradient surface treatment as the refreshed admin cards for a more consistent dashboard feel.
- **Admin stat card vibrancy** — the Admin → System cards now use per-card accent gradients, stronger icon tints, and matching hover glow so they feel closer to the Overview cards instead of washed out.
- **OIDC admin form polish** — the SSO checkboxes in Admin → Security now match the System settings layout, with option text beside the checkbox, compact helper text underneath, and clearer spacing before Login & Audit History.
- **Confirmation toasts** — Admin success messages such as "Settings saved", plus Profile and Export confirmations, now use the toast stack instead of full-width success bars. Toast notifications are larger and stay visible longer so saves are harder to miss.
- **Full Tabler icon library for device types** — the device-type icon picker now exposes the installed Tabler outline library in addition to the curated NetMap icon set. The large Tabler metadata files are emitted as lazy JSON assets so the initial app bundle stays small.
- **Unified table row hover across the app** — VLANs, Inventory, Monitoring, IPAM, Security, Overview device lists, audit logs, admin tables, the icon manager, and the topology entity list now share one subtle hover treatment (new `--nm-row-hover` design token) **with the VLAN table's teal left-edge accent** in both themes, replacing a patchwork of per-table hover colours.
- **Tools action buttons calmed down** — Lookup, Ping, Traceroute and the other tool submit buttons use the soft accent treatment (tinted background, teal text) instead of a solid bright block, which was overpowering in dark mode.
- **Unified near-duplicate UI colours onto the design-token palette** — 485 hard-coded colour values that were visually near-identical to an existing theme token now use the token, keeping light and dark mode consistent as the palette evolves. The changes are imperceptible by design and were verified against light/dark screenshot baselines of every workspace.

### Fixed
- **Monitoring drilldown popup surface** — the device drilldown modal now uses the standard app surface colours again instead of the stronger blue-toned background.
- **IPAM subnet address popup surface** — the subnet detail modal that shows the grid/table of IP addresses now uses the lifted neutral surface family from the approved Monitoring drilldown palette, avoiding the overly dark inherited modal background.
- **Monitoring/IPAM table formatting regression** — shared numeric-stability styling no longer turns Monitoring and IPAM table cells into pill-shaped inline elements, restoring normal table layout and dashboard card values.
- **Monitoring status-dot motion** — Monitoring and port-check status dots now use a slower, softer pulse so live state remains visible without drawing as much attention.
- **Device saves now confirm completion** — saving device edits now shows a success toast with the device name, so the details panel no longer feels like the Save action did nothing.
- **Custom device type edits now use a PUT update route** — Admin → Devices & Icons no longer hits a 405 when saving a renamed custom type, and the row closes after the save succeeds.
- **Admin panel spacing and confirmation dialogs** — admin cards keep the subtle linear-gradient accent treatment, success banners have more even spacing from surrounding content, Inventory tables align with the page rail, delivery history has more breathing room below alert rules, the topology grid's top-left corner is square, and destructive confirmation icons sit in the modal title area.
- **IP reservation expiry default setting** — Admin → System can now toggle whether new IPAM reservations prefill a +90 day expiry. Users can still clear the expiry field on a reservation to remove it entirely.
- **Admin settings polish** — the System settings helper text now renders as compact hint text below each related option, and the System stat cards now follow the same card shape and hover feel as the dashboard/monitoring stat cards.
- **Inventory row hover works again** — hover now animates the row itself with the shared teal edge treatment in light and dark mode, so zebra stripes and active-row backgrounds no longer hide the mouseover state.
- **Dark mode readability fixes across the app** — the NetMap wordmark on the login screen, the sidebar network-changes badge, the sidebar logo hover, primary buttons ("+ Device", "Ports", "+ Add subnet"), and toolbar dropdowns are all readable in dark mode again; plain secondary buttons (e.g. IPAM "Next free"/"Edit") use the raised-blue treatment instead of near-black; Locations cards use the standard panel surface instead of an extra-dark background; and the monitoring device popup shows its status colour bar in dark mode, matching light mode.
- **Saving a security search now uses a styled in-app dialog** with a name field and validation instead of the browser's native prompt window.
- **Custom roles appear in Admin → Users immediately** — the role dropdowns for existing users and the add-user form now list custom groups without first visiting the Groups tab.
- **Admin tabs load faster and independently** — each Admin tab (System, Users, Groups, SNMP Profiles, Notifications, Alerts, Automation, Security) now fetches only its own data when opened, and a slow or failing load in one tab no longer affects the others. The Automation tab also stopped fetching an unused sites list on every visit.
- **Refreshing the browser on the IPAM page** no longer bounces to Overview — the router now restores every route, including `/ipam`.
- **Expired sessions mid-action recover transparently** — if the access token expires while the app is open (e.g. after laptop sleep), the next API call refreshes the session and retries once instead of surfacing a 401 error.
- **Background token refresh no longer flashes the loading screen** — the hourly session refresh (and any transparent 401 recovery) keeps the current page rendered instead of re-running the app bootstrap.
- **Modals are keyboard-trapped and restore focus** — Tab cycles within any open modal, background scrolling is locked, and focus returns to the triggering control on close.
- **Browser tab titles** now reflect the current page (e.g. "NetMap — Monitoring").
- **Scheduled discovery IP conflicts are review-only** — when a scheduled scan finds a MAC-matched device at an IP that already belongs to a *different* inventory device, the move is no longer misattributed as a field change on the occupying device. It now creates an `ip_change` observation against the MAC-matched device for manual review, and the IP is never auto-applied onto an occupied address.
- **Topology link form** endpoint pickers now render above the modal scroll layer with an opaque dropdown surface, preventing the source/target menu from being clipped, hidden, or see-through while creating or editing links.
- **Topology links dropdown** now uses fixed source/target/type columns so long link labels no longer shift row spacing.
- **Device pause controls** now update Topology/Inventory state consistently, show paused devices with neutral gray styling instead of red, and expose Paused in the Inventory status filter.
- **Monitoring drilldown pause control** now lets writable users pause/resume an individual active device from the Monitoring popup, while lifecycle-paused devices explain why they cannot be resumed there.
- **IPAM next-free reservation** is now visible from subnet rows and the subnet detail modal, not only inside the generic reserve dialog.
- **IPAM reserve and next-free actions** now use the secondary button treatment from the unified UI styles; the subnet popup keeps "Reserve next IP" in the top bar beside close.
- **Pause controls** in device details, Inventory details, and the Monitoring popup now use the shared secondary button treatment from the design-system preview.
- **Dark-mode secondary buttons** now use the same raised blue family as the Monitoring popup header, so pause/resume controls remain visible before hover without clashing with the modal surface.
- **Device detail status dots** now strobe subtly with a status-coloured glow so the selected device state feels live and interactive.
- **Monitoring status dots** now use a stronger status-coloured strobe in the device table and popup header, while respecting reduced-motion preferences.
- **Monitoring offline alert spacing** now has more even top/bottom padding so the alert bar feels balanced.
- **Monitoring summary cards** no longer show the active filter ring on the default Monitored card; only explicit status filters stay highlighted.
- **Paused device status** now uses a non-pulsing neutral gray treatment across Monitoring, Inventory/detail badges, topbar paused state, and topology labels.
- **Scheduled discovery disappeared-host alerts** now require three consecutive missed scheduled scans before opening a network-change observation, reducing noise from devices that only intermittently respond.

## [1.3.1] - 2026-06-28

### Security
- **Replaced `python-jose` with `PyJWT`** to remove the unmaintained `ecdsa` dependency.
- **Pinned `cryptography>=48.0.1`**, **`starlette>=1.3.1`**, upgraded DOMPurify, and upgraded Vite/plugin-react to address dependency advisories.
- **Password changes and resets now revoke active sessions**, invalidate sibling reset tokens, and require `APP_URL` before sending reset links.
- **RBAC checks tightened** for alert management, IPAM mutations, syslog WebSockets, and configurable `security_view` access.
- **Network tools hardened** against DNS rebinding; `X-Forwarded-For` parsing now uses the rightmost forwarded address.
- **Discovery/SNMP safeguards added** with manual scheduled-discovery single-flight enforcement and an SNMP walk wall-clock deadline.
- **Syslog TCP connection handling fixed** to avoid tracking unbounded per-connection thread references.

### Added
- **Overview favourites drilldown:** clicking a favourite device now opens a monitoring detail popup directly on Overview.
- **Monitoring favourites filter:** a star toggle filters the Monitoring device table to favourites only.
- **TCP/UDP service checks:** monitored port targets can now be TCP or UDP.
- **TCP/UDP tools port check:** the Tools port checker now supports both TCP and UDP.
- **Radial group layout:** topology groups can be arranged with a radial group layout option.

### Changed
- **Inventory default page size** now defaults to 25 rows and migrates old auto-saved 10-row preferences to 25 once, while preserving later manual choices.
- **Port-check naming** now uses generic "Port check" labels and API action names instead of TCP-only wording.
- **Upgrade docs** now `cd /opt/netmap` before pull, recreate, and backup commands.

### Fixed
- **Primary button styling** no longer gets overridden in modal headers.
- **Overview favourites popup** keeps users on Overview instead of navigating to Monitoring.
- **Alert monitor service checks** now honour the configured TCP/UDP check type.

## [1.3.0] - 2026-06-18

### Security
- **Replaced `python-jose` with `PyJWT`** — eliminates the unmaintained `ecdsa` dependency that had no available patch for a Minerva timing attack (CVE). `PyJWT 2.x` uses the `cryptography` backend directly.
- **Pinned `cryptography>=48.0.1`** to resolve the bundled vulnerable OpenSSL advisory.
- **Pinned `starlette>=1.3.1`** to address several Starlette advisories (form-body limit bypass, HTTP method dispatch, path poisoning).
- **Upgraded `dompurify` to 3.4.11** — resolves all six open DOMPurify advisories (IN_PLACE bypasses, hook mutation, cross-realm sanitisation, Trusted Types).
- **Upgraded `vite` to 8.x and `@vitejs/plugin-react` to 6.x** — resolves two Vite Windows dev-server advisories and brings in `esbuild 0.28.x` and `@babel/core 7.29.7+`.
- **XFF header parsing** now takes the rightmost entry from `X-Forwarded-For` instead of the leftmost, preventing attackers from spoofing their IP for rate-limiting and audit attribution.
- **Session revocation on password change/reset** — changing a password, completing a self-service reset, or an admin resetting a user's password now revokes all active refresh tokens for that user.
- **Sibling reset tokens invalidated** — issuing or consuming a password-reset link now invalidates all other pending reset tokens for that user, preventing a stale link from overriding the final password.
- **Password-reset links require `APP_URL`** — reset emails are only sent when `APP_URL` is explicitly configured; the `Host` header is no longer used as a fallback (prevents host-header poisoning).
- **Syslog WebSocket authenticates before reserving the shared slot** — unauthenticated connections can no longer exhaust the connection quota; the slot is only claimed after a valid token is presented.
- **Syslog WebSocket honours the configurable `security_view` permission** — access now uses the RBAC permission cache instead of hardcoded role names.
- **Alert routes use `alert_write` permission** — alert rule management now checks the correct configurable permission instead of `topology_write`.
- **IPAM mutation routes use `ipam_write` permission** — subnet, reservation, DHCP import, and VLAN-import routes now check the configurable `ipam_write` permission via the shared permission dependency, removing the hardcoded NetworkAdmin role bypass.
- **Syslog TCP thread leak fixed** — per-connection threads are no longer appended to the service's tracked thread list, preventing unbounded memory growth under sustained connection churn.
- **DNS rebinding mitigated in network tools** — `ping`, `traceroute`, and `tcp_port_check` now resolve the hostname once and validate the resulting IP before passing it to the subprocess or socket, eliminating the time-of-check/time-of-use gap.
- **Manual scheduled discovery enforces single-flight** — the HTTP endpoint now uses the same lock+set guard as the scheduler loop, preventing concurrent nmap processes for the same schedule from being spawned via rapid API calls.
- **SNMP walk has a wall-clock deadline** — `SnmpClient.walk()` now accepts a `max_wall_seconds` parameter (default 30 s) and stops after that time, preventing a slow or controlled target from holding a worker thread indefinitely.

## [1.3.0] - 2026-06-16

### Changed
- **IP address placeholders** across discovery, device forms, VLAN/IPAM fields, and network tools now use generic `192.168.1.x` examples.
- **Inter font bundled:** The UI now ships Inter (weights 400–600) via `@fontsource/inter` instead of relying on a system-installed font. Typography is consistent across browsers and containers; body text uses weight 400 with antialiasing for a lighter feel.
- **Consistent modals and controls:** Shared modal shell, buttons, search inputs, and status pills are now used across IPAM, Inventory, Monitoring, Topology, Locations, Admin, and related panels — dialogs, toolbars, and forms behave the same way throughout the app.
- **Primary action buttons** use a deeper teal instead of the brighter accent, so `+ Device` and other primary CTAs are less visually loud.
- **Discovery scan SNMP** is now a dedicated toggle button with a labelled configuration panel, instead of a checkbox buried in the form. Post-scan actions separate "Import selected" (primary) from "Update existing" (secondary).
- **Sidebar:** Overview uses a home icon (Monitoring keeps the activity chart icon). The NetMap brand navigates to Overview; collapse is a compact icon on the right.
- **Announcement banner (MOTD)** uses a purple alert style to distinguish it from offline and network-update notices.

### Added
- **Overview — Recently updated:** Users with write access can add a device or run a network scan from the Recently updated panel header (and empty state).
- **Overview favourites drilldown:** Clicking a favourite device on the Overview page now opens a monitoring detail popup without leaving Overview.
- **VLAN filter** in the Monitoring workspace: a dropdown next to the site filter lets you narrow the device list by VLAN ID.
- **Favourites filter** in the Monitoring workspace: a star toggle now filters the device table to favourites only, matching Inventory.

### Fixed
- **Icon Manager server-pack path** no longer shows the internal `dev/` prefix in the help text.
- **Search box focus rings** in Inventory, Locations, and Monitoring now align with the outer search container instead of glowing around the inner input only.
- **Monitoring search** no longer shows a double border from overlapping wrapper and input styles.
- **Monitoring "Reset columns"** removed — column widths are fixed by default.
- **Locations "View larger map" link** no longer has a pill background behind the text.
- **Discovery scan modal actions** no longer sit on a shaded footer bar.
- **Monitoring search** shows a single outer border (no double-border from wrapper + input).
- **Topology ribbon toolbar** normalises button, select, and status chip heights; `+ Device` matches other controls.
- **Inventory MOTD spacing** tightened so the announcement bar sits closer to the stat cards below it.
- **Inventory table** uses the full panel width on wide (1440p) screens with rebalanced column proportions.
- **IPAM subnet drilldown tabs** no longer cause a horizontal scrollbar; tabs use an equal-width grid within the modal.
- **IPAM subnet drilldown address table** no longer inherits the monitoring table’s 1580px minimum width. Columns are equal thirds; IP addresses are left-aligned, Status and Label are centred. Label shows inventory display names (with hostname fallback for registered devices; DHCP entries match inventory by MAC when possible).
- **Overview favourites row** alignment: uptime, RTT, and star columns line up correctly; RTT hides on narrow viewports without breaking the grid.
- **Inventory default page size** now migrates old auto-saved 10-row preferences to 25 rows once, while still allowing users to choose 10 rows afterward.
- **Monitoring group dropdown** was missing groups for devices whose group was set via a topology group relationship rather than the denormalised string field. The monitoring API now falls back to the `TopologyGroup` table by FK when the string field is null.
- **Topology sidebar** open/close no longer recentres or pans the map. Previously `cy.fit()` was being called on sidebar toggle, which would jump the viewport. The sidebar now only calls `cy.resize()` (resize without refit).
- **Topology zone backgrounds** no longer flicker every 30 seconds during live status polling. The zone style effect had `filteredGraph` in its dependency array; since the style values don't depend on device data, it was needlessly re-applying styles on every status poll.
- **Monitoring probe reliability:** ICMP failure messages are now logged at `WARNING` level (visible at the default `info` log level) instead of `DEBUG`, making it easier to diagnose devices showing offline. The probe also logs raw ping output when ICMP succeeds but returns zero replies. The `received` field is now handled null-safely so a parse failure no longer silently shadows the underlying error.
- **ICMP monitoring now works correctly:** `apt-get install iputils-ping` runs `setcap cap_net_raw+ep /bin/ping || true` in its postinstall script — the `|| true` meant `setcap` silently failed in Docker's build sandbox (which doesn't grant `CAP_SETFCAP`), leaving the `ping` binary with no file capability. The Dockerfile now installs `libcap2-bin` and runs `setcap cap_net_raw+ep /bin/ping` explicitly in the same `RUN` layer, which runs with the full build-time capability set and correctly stamps the capability on the binary. Previously only TCP fallback was ever used for monitoring probes.

---

## [1.2.9] - 2026-06-15

### Fixed
- Corrected version identifier to resolve a false "update available" notification caused by a duplicate tag during the 1.2.8 release.

---

## [1.2.8] - 2026-06-14

### Added
- **LLDP Neighbours tool** (Tools workspace): queries a device's LLDP-MIB over SNMP to discover adjacent devices on each switch port. Results are matched to inventory by MAC, management IP, or hostname; unmatched neighbours are flagged. One-click topology link creation from matched pairs.
- **OS field** on devices: stores the operating system string (e.g. "Ubuntu 24.04", "Cisco IOS"), editable inline in device details or via the Add/Edit form. SNMP enrichment preview now suggests `sysDescr` as the OS and `sysName` as the hostname for the source device when those fields are blank.
- **Created timestamp** in device details (read-only).
- **Port ranges and comma-separated ports** in service checks: the port field now accepts `443`, `67,68`, `8080-8090`, or any combination — one check entry is created per port under the same label.
- **Last poll relative time**: the topbar "Last poll" indicator now shows a live "(X min ago)" note that updates every 30 seconds.
- **Service check device picker**: the "Specific device" form now includes a searchable dropdown so you no longer need to pre-click a device in the table before adding a scoped check. The dropdown has an embedded search field that filters in real time.
- **IPAM range reservations**: the Reserve IP dialog now accepts a range in the IP address field (e.g. `192.168.1.10-35`). Entering a range shows a live count preview and creates all IPs in sequence on submit. MAC address field is hidden in range mode.

### Changed
- **Admin Credentials tab renamed to "SNMP Profiles"** for clarity — the tab manages SNMP community strings and auth profiles, not user credentials.
- **Automation tab change observations** now use the card-row layout (type badge, summary, identity, schedule name, Acknowledge/Resolve actions), matching the discovery modal style.
- **Port Monitoring modal** (formerly "Service Checks"): renamed, widened, and redesigned to a horizontal two-column layout with the form on the left and the active-checks list on the right. The device picker supports multi-selection with a live search bar and scrollable device list.
- **IPAM reserved colour** changed from purple to deep teal to better match the green/teal palette.
- **IPAM DHCP range pill** in dark mode is now muted (dimmer border and text) to reduce visual noise.
- **IPAM free-cell hover** colour changed to `#2dba7c` (device green) with matching legend and tooltip dot.
- **Login screen** now displays the app favicon (with dark rounded background) in place of the generic network icon, on both the left branding panel and the login form header. The left panel has a soft teal glow behind the icon.
- Dark mode is now the default theme for new installations and users who have not previously set a preference.
- Frontend `npm run dev` now uses port 5173 and proxies `/api` to the local AIO container on `127.0.0.1:8090` by default, so CSS/React changes can be hot-reloaded from VS Code without rebuilding the container.

### Fixed
- **Public IP monitoring**: registered devices with public IPs were always probed as offline. The background monitor now probes all registered devices regardless of the public-targets gate (that restriction applies only to interactive Tools pings).
- **Monitoring panel height**: the Devices panel no longer has a fixed 520 px cap — it expands to fill available viewport height.
- **Monitoring table spacing**: the device column now uses aligned lanes for device identity, a compact heartbeat strip, and a lighter mini RTT graph, while uptime, RTT, service, checked, and favourite columns stay compact on the right.
- **Monitoring "X minutes ago" timezone offset**: `func.max(checked_at)` from SQLite returns a naive datetime; JavaScript was parsing it as local time, producing large offsets for non-UTC users. Fixed by applying `_as_utc()` to all three `checked_at` datetime fields in the monitoring API response.
- **Port checks now run in parallel**: sequential 2-second TCP timeouts across all devices × all port targets could push the effective monitor cycle far beyond the configured interval. Checks now run concurrently (up to 12 connections), matching the existing ICMP approach.

---

## [1.2.7] - 2026-06-03

### Discovery
- Added scheduled discovery scans with review-only network-change observations for new devices, MAC-matched IP changes, changed device fields, and disappeared hosts.
- Discovery schedules can run automatically or on demand, retain normal scan records, optionally notify through saved notification profiles, and avoid silently mutating inventory.
- Discovery now recognizes existing devices by normalized MAC address when a DHCP/Wi-Fi device returns at a new IP.
- Discovery import can explicitly update the IP address for a MAC-matched device when "Update IP when MAC matches" is selected.

### Monitoring
- Cleaned up the selected-device RTT chart with a lighter line, subtle guide grid, smaller endpoint marker, and dark-mode chart colors.
- Inventory uses the shared Monitoring-style live status pill, while Topology no longer shows a map-level Live/Paused pill.
- Monitoring device analysis now normalizes SQLite-returned timestamps as UTC before Python-side comparisons, preventing 500 errors from mixed naive/aware datetimes.
- Persisted monitoring status now feeds the shared frontend graph and Topology canvas, so status changes update node badges, details, and graph colors consistently instead of only the Inventory table.
- Background monitoring now falls back to a short TCP reachability probe when ICMP ping is unavailable, avoiding all devices being marked `unknown` in restricted container runtimes.
- Fixed a bug where the port-target DB query ran outside its SQLAlchemy session context, causing every monitor cycle to raise an error and never write device status or history rows to the database.
- Reduced the initial startup delay before the first monitor cycle from 30 seconds to 5 seconds so status indicators appear promptly after the container starts.
- Reduced the per-device ICMP probe from 2 packets / 2-second timeout to 1 packet / 1-second timeout, halving the check duration for offline devices without affecting cycle reliability.
- Favourite device status dots on the Overview page now reflect the live polling state from the shared graph rather than the one-time snapshot loaded on mount.

### Topology
- Scaled the topology group background slider so the UI still runs 0-100% while the effective background opacity stays capped at 10%.

### Security / Syslog
- OpenWrt banIP firewall prefixes now parse action, chain/context, and feed/list metadata.
- Corrupt `firewall.db` files encountered during retention cleanup are now recreated automatically instead of leaving startup maintenance errors in the logs.
- Firewall retention cleanup now skips overlapping in-process runs and defers gracefully when SQLite reports `database is locked`, avoiding startup maintenance tracebacks while retrying on the next retention pass.
- Security raw-log search now matches individual prefix terms instead of requiring the full query as an exact phrase.
- Security filters now use draft values with an explicit Search button or Enter key; quick filters and clickable event cells still apply immediately.
- Active network tool subprocess execution now allowlists ping/traceroute commands and rejects control characters in command arguments.

### Admin
- Added an Automation tab to the Admin panel with scheduled scan management (create, enable/pause, run on demand, delete) and a change observations panel (new device, IP change, field change, disappeared) with acknowledge and resolve actions.

### UI / General
- Overview panel headers are now consistent: top-row panels (Network health, Device types, Top groups) all use the standard header height, and the bottom-row Favourites header uses the compact variant so it aligns with Recently updated.
- Monitoring table now has a status filter dropdown (All / Online / Offline / Warning / Unknown) and a sortable status column header (asc = online first, desc = offline first).
- Topology entity dropdowns (Devices, Links, Groups) now have a sticky search bar that clears automatically when switching sections; items filter in real time against name, IP, link endpoints/type, or group name.
- Hovering a row in the entity panel now illuminates the corresponding node/edge on the canvas via a Cytoscape shadow glow (teal for devices and their connected edges, purple for group zones and member nodes, teal for link endpoints).
- Topology entity dropdown rows glow on hover via a subtle ring box-shadow (teal for devices/links, purple for groups).
- Search bar in dark mode now inherits the dropdown background seamlessly instead of rendering with a distinct white box.
- Fixed topology groups dropdown rendering the visibility eye button on a blank second line by correcting the grid column count from 3 to 4.
- Fixed topology links dropdown arrow asymmetry by centering the arrow glyph and widening its column from 14px to 22px.

### Exports / Operations
- Dev AIO compose now defaults `TRUSTED_HOSTS` to `["*"]` so local dev images can be opened through LAN IPs or hostnames without the SPA startup API calls returning 400.
- Network report PDF generation now skips malformed or unreadable `firewall.db` summary data instead of returning HTTP 500.
- Topology PNG export now renders via SVG→canvas using the same drawing logic as the SVG download; device icons, group zone boxes and labels, device name labels, and link labels (with background pill matching live-map style) all export correctly. Export is theme-aware (light/dark mode colours). Edge lines clip to each node's bounding-box boundary so connections to large zone groups terminate at the zone border rather than the center.
- Dev and test builds now track candidate `1.2.7` while production remains `1.2.6`.

---

## [1.2.6] - 2026-06-01

### Discovery
- Added discovery result review for rescans: scan results now show whether each host is new, already known, or has changed inventory fields.
- Discovery import can now add only new devices, fill missing hostname/MAC/vendor values, or explicitly override selected existing fields.
- Discovery can enrich missing MAC/vendor details from router or L3-switch SNMP ARP tables, including a default ARP source from the selected VLAN/group gateway when available.

### SNMP
- Added an SNMPv2c probe tool for system identity, interface state, and ARP table reads.
- Added encrypted SNMP credential profiles managed from Admin -> Credentials.
- Devices can be assigned SNMP profiles, and router/L3-switch details can preview and apply ARP-table enrichment to matching inventory devices.

### Monitoring
- Added the first named service-check foundation: TCP service checks can be managed globally or per device through Monitoring.
- Monitor history now stores richer service result metadata while retaining compatibility with existing port-result rows.
- Admin live-ping changes now update the app shell immediately; Inventory, Topology, and Monitoring clearly show when live polling is disabled.

### Version Display
- Dev and test builds can display channel labels such as `Dev: 1.2.6` or `Test: 1.2.6` when a `VERSION_CHANNEL` file is present.
- Version checking now treats a local candidate version ahead of the latest production tag as up to date.

---

## [1.2.5] - 2026-05-27

### Docker / Runtime
- Fixed startup 502s where nginx could not reach `/tmp/uvicorn.sock` while firewall search-index maintenance ran during FastAPI startup.

---

## [1.2.4] - 2026-05-27

### Topology
- Topology layouts and display preferences now autosave per user and sync across devices.
- Fixed layout reloads overwriting saved node positions with stale canvas state.
- Link creation now uses a searchable endpoint picker.
- Map labels and link selection are easier to use on dense topology views.
- Firewall activity is no longer aggregated across all devices when the topology page opens; selected-device activity loads on demand.
- Updating VLAN DNS settings no longer crashes when IPAM contains separate subnet rows matching the same VLAN and CIDR.

### Performance
- Workspaces now load on demand, so heavier pages like Topology are not bundled into the initial app load.

### Docker / Runtime
- Corrupt `firewall.db` startup state is recovered automatically by recreating only the firewall/syslog event database.

---

## [1.2.3] - 2026-05-25

### Security / Session
- Firewall raw-log search index recovery now rebuilds malformed FTS state before running index health checks, preventing damaged search indexes from blocking application startup.

---

## [1.2.2] - 2026-05-25

### Docker / Runtime
- Added a backwards-compatible AIO entrypoint path so containers still start when an environment references the previous `/app/docker/aio-entrypoint.sh` location.

### Security / Session
- Firewall raw-log search index startup now detects malformed FTS state and rebuilds the derived index instead of blocking application startup.

---

## [1.2.1] - 2026-05-25

### Topology
- Saved topology layouts now persist reliably per user after Docker image upgrades.
- Group anchor positions are preserved with device positions, and invalid saved coordinates are ignored instead of breaking the topology page.

### Docker / Runtime
- AIO image startup files now install to fixed runtime paths and are verified during the image build to prevent missing-entrypoint startup failures.

### Security / Session
- Notification delivery failures now return sanitized messages to the UI while detailed diagnostics stay in server logs.

### Network Tools
- Ping and traceroute target handling now resolves hostnames before execution and passes normalized targets safely to subprocesses.

---

## [1.2.0] - 2026-05-24

### Favourites
- Favourites are now per-user rather than global; each account maintains its own starred device set stored in a new `user_device_favourites` table.
- Favourite state is fetched once per session and overlaid in the frontend, keeping the global monitoring cache intact.

### Admin
- Added SuperAdmin login-lockout unlock controls for user accounts.
- Added a System diagnostics panel with database sizes, WAL sizes, monitoring cache/status counters, syslog retention details, process PID, and manual refresh.
- App name setting now correctly updates the brand name displayed on the login screen (was previously hardcoded to "NetMap").

### Monitoring / Performance
- Heartbeat queries use `ROW_NUMBER()` window function for more efficient per-device latest-event retrieval.
- Monitoring poll uses a `changed_since` cursor so only devices with status changes are returned on subsequent polls, reducing payload size.
- Device status event aggregation and IP pre-parsing moved to SQL, reducing Python-side processing.

### Backend / Performance
- Discovery scans now support private IPv4 and IPv6 `start-end` ranges by converting validated ranges to nmap-safe CIDR targets while preserving the displayed input.
- IPAM subnet utilization now uses per-request numeric IP indexes and binary-search counts instead of repeatedly scanning all known IPs per subnet.
- Firewall `raw_log` search now uses SQLite FTS5 with startup-created sync triggers and existing-row rebuild support.
- Added SuperAdmin-only `/api/v1/system/diagnostics` for lightweight runtime diagnostics.

### Docker / Runtime
- Moved the AIO image entrypoint to `/usr/local/bin/netmap-aio-entrypoint` and nginx template to `/etc/netmap/aio-nginx.conf.template`; the image build now verifies both files exist to prevent startup failures from a missing `/app/docker/aio-entrypoint.sh`.

### Security / Session
- Logout and idle cleanup can revoke sessions via the refresh cookie without requiring a still-valid access token.
- CSRF cleanup clears the root-path cookie used by the SPA.

### Network Tools
- Bounded DNS, ping, traceroute, hostname resolution, and active tool subprocess timeouts to avoid tying up backend workers.

### Topology
- Group boxes no longer drift downward on the map when the spacing or per-row slider is dragged.

---

## [1.1.0] - 2026-05-23

### Inventory
- Redesigned header: icon-box stat chips, merged filter/bulk-edit row, quick status-filter dropdown
- Pagination with per-page selector (persists via `localStorage`)
- DeviceTypeIcon in table, bulk-edit type dropdown, and device details panel
- VLAN and Location cells show small coloured icons

### IPAM
- Removed Conflicts stat chip; conflicts banner is now full-width
- Subnets table fills page width (removed grid wrapper)
- Reservations panel: subnet filter dropdown, delete button on existing reservations, table header icons
- Free-address hover changed from purple to teal; added "click to reserve" hint text

### UI / General
- Light mode panel headers softened to `#edf3f7` across overview, monitoring, and IPAM
- Cancel button styling fixed consistently across all modal and popup contexts
- Topology toolbar dark mode polish

### Frontend (internal)
- `main.tsx` (12,790 lines) fully split into ~55 focused modules
- `src/utils/` — IP math, formatters, sort, topology, relationships, security, CSV, monitoring, download
- `src/components/` — 13 atom components (Modal, DashStat, HealthDonut, IpGrid, HeartbeatBar, etc.)
- `src/features/` — auth views, device/topology/IPAM forms and panels, all 12 workspace pages
- `src/App.tsx`, `src/Sidebar.tsx`, `src/views/` — shell extracted; `main.tsx` is now a 10-line entry point

---

## [1.0.5] - 2026-05-20

- Separate `firewall.db` to isolate syslog flood writes from main app
- SQLite WAL mode + `busy_timeout=5000` on both databases
- nmap discovery runs via `sudo` inside the container
- CSRF cookie `path` fixed to `"/"` so the SPA can read it on all routes
- Syslog blank-entry filter (skips events where all parsed fields are None)
- Firewall logs UI rework: action pills, quick filter buttons, dark mode variants
- Version display reads `/app/VERSION` file; version checker uses GitHub tags API
- Timezone support added to container
- Firewall live-tail fix
- Discovery scan auto-populates group IP range
- UI consistency pass across pages
