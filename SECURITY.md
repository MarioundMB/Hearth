# Security Policy

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities. Instead, use GitHub's private reporting:

**[Report a vulnerability](https://github.com/MarioundMB/Hearth/security/advisories/new)** (Security tab → "Report a vulnerability")

Include steps to reproduce, affected version, and impact if known. We'll acknowledge reports as soon as possible and keep you updated as the issue is investigated and fixed.

## Supported Versions

Hearth ships continuous rolling releases from `main` via the built-in self-updater. Only the latest version is supported — please update before reporting an issue to confirm it still reproduces.

## Scope notes

Hearth requires Docker socket access to manage containers, which is root-equivalent on the host by design — this is documented in the [README](README.md#-security-notes) and is not itself a vulnerability. Reports about privilege boundaries *within* Hearth (e.g. auth bypass, path traversal in the file manager, proxy/firewall rule injection) are very welcome.

## How Hearth handles secrets

- **Cloudflare API tokens** (one per zone in `cfZones[]`, plus an optional default `cfApiToken`) and the **Cloudflare Tunnel token** are write-only. The API never returns them, not even to admins: `GET /api/settings` and `GET /api/cloudflare/zones` only say whether a token is set, with a masked hint (`••••abcd`). To change a token you type a new one; leaving the field empty keeps the stored value.
- Tokens are not written to logs. Error texts from Cloudflare and `acme.sh` are scrubbed of every configured token before they are logged or shown.
- Tokens are not part of any export (firewall export, stack export). They are stored in plain text only in `hearth.config.json` in the data directory, so protect that file and its backups like a password store. `acme.sh` keeps the token of the last DNS-01 run in `/root/.acme.sh/account.conf` inside the Hearth container (not on a volume).
- Give each Cloudflare token the smallest scope that works: *Zone → DNS → Edit* for the zones it serves.
- Task logs (`hearth.tasks.json`, shown under **Tasks → Log**) contain the output of `acme.sh`, `apt` and image pulls. They are scrubbed of every configured token before they are stored.
- Themes are data, not stylesheets (since 1.6.0). A theme is a set of colour values for a light and a dark mode. Hearth accepts only hex colours (`#rgb`/`#rrggbb`, plus `rgba()` for the backdrop), rejects unknown keys, checks contrast, and writes the CSS itself. Pasted CSS is only read for its two `:root[data-mode=…]` blocks; selectors, `url()`, `@import` and anything else never reach the page.
- **Theme share links** carry the theme in the URL fragment (`#theme=…`). Browsers never send the fragment to the server, so it is not in access logs or proxy logs; Hearth removes it from the address bar as soon as the page has read it. The link is only data: 26 colours per mode as hex digits and a name. Before anything is shown, the browser checks the format, the length (at most 2000 characters) and every contrast rule with the same code the server uses; a name with `<` or `>` and anything that is not hex is refused. *Apply* sends the theme to `POST /api/theme`, which checks it again and needs an admin. *Try* in the hub changes only the open browser tab for 60 seconds.
- **Colours from an image** are computed in the browser on a small canvas. The image is not uploaded or stored.
- The submission status under **Community hub → My submissions** is read from the public GitHub API without a token. Hearth sends only the label `community-theme` and a date; the theme names it looks for stay on the server. A rejection reason is shown only if it comes from a comment by `github-actions[bot]`, so other people's comments cannot put text into your panel.
- **VPN checks and DynDNS** ask `api.ipify.org` and `api6.ipify.org` for the public addresses and, in the LAN, the router over UPnP (`GetExternalIPAddress` only; Hearth never opens ports this way). Only UPnP answers from a private IPv4 address are followed, and only on that same host. The DNS records Hearth keeps up to date are listed in `cfManagedRecords` (zone, record ID, name, type; no tokens). Cloudflare tokens stay on the server as before: the VPN check returns the zone name and the record state only.
- **VPN client configs** contain the client's private key. They are only served after login (`/api/vpn/peers/:name/conf` and `/qr`); renaming, deleting and renewing keys need an admin; the client dialog keeps the QR code blurred until you click it. The detail API (`GET /api/vpn/peers/:name`) returns address, endpoint, allowed IPs and DNS, never a key. **Renew keys** creates a new key pair inside the WireGuard container and swaps the peer live; the old QR code and `.conf` stop working at once. Do this when a device is lost or a config was shared by mistake.
- **Push notifications (Web Push):** the VAPID key pair is created once and stored in `hearth.vapid.json` next to the config (mode 0600). Only the public key is sent to the browser; the private key is never returned by any API, logged or exported. Push subscriptions are accepted only for `https://` endpoints with a public host name (no IP addresses, `localhost` or `.local`), at most 20, and only from admins. A push service that reports a subscription as gone (404/410) removes it.
- **ntfy, Telegram and webhook settings** are write-only like the Cloudflare tokens: the API returns only whether a value is set and a masked hint (`ntfy.sh/••••ab12`, `••••ab12`). The ntfy and webhook URLs count as secrets, because the topic or path usually is the password. Error texts from these services are scrubbed of every configured value before they are stored or shown.
- **New-device detection** sets an `httpOnly` cookie `hearth_device` with a random ID at login. The server keeps only its SHA-256 hash (at most 20 per account) in `knownDevices`. Notifications about a login name the browser, operating system and IP address, never a password or session.
- The **service worker** (`/sw.js`) handles push and shows an offline page. It never caches API responses or pages with data; notification targets are limited to paths on the same origin.
- **Partition manager** (Settings › Storage) runs `lsblk`, `blkid`, `sfdisk`, `wipefs`, `mkfs.*`, `mount` and `umount` on the host through a short-lived privileged container (`nsenter` into PID 1, like the RAID tools). Commands are argument lists without a shell; labels allow only `A–Z a–z 0–9 - _`, mount targets only `/mnt/<name>`. All routes need an admin. Before every change the server reads the drives again and refuses: the disk holding `/`, `/boot`, `/boot/efi`, `/usr`, `/var`, `/home`, the Docker root or `DATA_DIR`; partitions that are mounted, swap, RAID or LVM members, opened LUKS volumes, or listed in `/etc/fstab` by someone else; read-only disks. Delete, format and new partition table also need the device name typed in, checked on the server. Only one disk action runs at a time. `/etc/fstab` is backed up to `/etc/fstab.hearth-bak` before each write, and Hearth only adds or removes lines marked `# hearth` (always with `nofail`). Every change is logged with the user name.
- Certificates never leave the server as PEM: `GET /api/certs` lists only names, issuer and expiry. Private keys are only read by nginx.
