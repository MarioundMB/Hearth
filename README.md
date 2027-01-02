<div align="center">

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/banner-light.svg">
  <img src="docs/banner-dark.svg" alt="Hearth – a calm control panel for your home server" width="100%">
</picture>

<br>

[![Release](https://img.shields.io/github/v/release/MarioundMB/Hearth?style=flat-square&color=f0883e&label=release)](https://github.com/MarioundMB/Hearth/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-f0883e?style=flat-square)](LICENSE)
[![Docker](https://img.shields.io/badge/runs%20on-Docker-2496ED?style=flat-square&logo=docker&logoColor=white)](https://docker.com)
[![No build step](https://img.shields.io/badge/frontend-no%20build%20step-4cc38a?style=flat-square)](#tech-stack)

**English** · [Deutsch](README.de.md)

</div>

Hearth is the one place for everything on your home server: containers, domains with HTTPS, firewall, VPN, drives and backups. No separate proxy manager, no firewall scripts, no VPN container to babysit. Install it with one command, open it in your browser and you're done.

It's built for a single home server or a small VPS, works on your phone just as well as on your PC, and stays out of your way when nothing needs your attention.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/overview-light.png">
  <img src="docs/screenshots/overview-dark.png" alt="Hearth overview with system load, attention list, reachable services and system info">
</picture>

## Quick start

```bash
curl -fsSL https://raw.githubusercontent.com/MarioundMB/Hearth/main/install.sh | bash
```

Then open **`http://<server-ip>:4500`**. A short setup wizard creates your admin account. That's it.

The installer sets up Docker, Docker Compose and Git if they're missing, generates a session secret and starts Hearth. Running the same command again updates an existing install without touching your `.env`. A step-by-step walkthrough from a fresh server to your first app is in **[Getting started](docs/getting-started.md)**.

<details>
<summary>Other ways to install</summary>

<br>

**With wget:**

```bash
wget -O - https://raw.githubusercontent.com/MarioundMB/Hearth/main/install.sh | bash
```

**If your shell gives the script no real terminal for prompts** (some `ssh host '...'` calls):

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/MarioundMB/Hearth/main/install.sh)"
```

**By hand:**

```bash
git clone https://github.com/MarioundMB/Hearth.git
cd Hearth
cp .env.example .env          # set SESSION_SECRET: openssl rand -hex 32
docker compose up -d --build
```

</details>

## What's inside

### Containers and stacks

Start, stop, restart and update containers, read their logs, change ports, volumes and environment. Containers are grouped by stack, and Hearth tells you when a stack is incomplete. You can hide those hints, and Hearth remembers that across restarts. Need a port? Hearth finds the next free one, including ports held by stopped containers and the host.

<img src="docs/screenshots/containers.png" alt="Container list grouped by stack, with ports, status and quick actions">

### App Store

One-click installs for 20+ self-hosted apps, plus ready-made stacks: Media (Jellyfin, Seerr, Sonarr, Radarr, SABnzbd, Prowlarr, Bazarr), Home Automation, Monitoring and Security. Each stack gets its own Docker network, random passwords instead of `changeme`, and ports that are already taken move to the next free one.

<img src="docs/screenshots/app-store.png" alt="App Store with stacks and apps by category">

### Network: proxy, firewall, VPN

| | |
|---|---|
| **Reverse proxy** | Route domains to containers with built-in Nginx. Reuse an existing certificate (matching wildcard or SAN certificates are suggested), get one from Let's Encrypt (HTTP-01 or Cloudflare DNS-01), upload your own or go self-signed. While a certificate is being issued you see the progress right in the list. Basic Auth, IP allow and deny lists, security headers, WebSockets, traffic logs. |
| **Cloudflare** | Several zones, each with its own token. Hearth picks the right zone for every domain. Optional DynDNS keeps your records on your current public IP. |
| **Firewall** | UFW rules with presets, rate limiting, drag-and-drop order, outbound rules and a live log of blocked and allowed connections. |
| **VPN** | WireGuard with one dialog per client: rename it, show the QR code, download or copy the config, renew its keys. Hearth warns you when something can't work, for example when the VPN address sits behind the Cloudflare proxy or your line has no public IPv4 (DS-Lite/CGNAT). |
| **Ad blocker** | Your own DNS server that blocks ads and tracking for every device at home (AdGuard Home, set up and run by Hearth). Filter lists, your own rules, pause, statistics and log in the panel. |
| **Docker networks** | See every network with subnet and containers, create bridge or macvlan networks, connect containers with an alias or a fixed IP. |

<img src="docs/screenshots/networks.png" alt="Docker networks with type, subnet and connected containers">

### Drives, files and backups

- **File manager:** upload, download, move, rename, delete several files at once (several downloads come as one `.tar.gz`). The sidebar shows your real drives and how full they are. New files belong to 1000:1000 (adjustable), so containers with PUID/PGID 1000 can use them. Access is locked to one safe directory.
- **Partitions and RAID:** see every drive with its partitions, create, format and mount them, and mount them at boot. Software RAID (mdadm) is created, formatted and mounted in one step and keeps its name across reboots. The system disk and anything in use stay untouched.
- **Backup:** Hearth's settings and the folders you choose go to Google Drive, iCloud Drive, SFTP, WebDAV/Nextcloud, SMB, S3 or any rclone remote. Daily, weekly or monthly, always encrypted (AES-256, opens with plain `openssl`), keeping the newest N.

### Make it yours

Every theme comes in a light and a dark mode. Pick one per account or follow your system. In the **theme editor** you build your own: four base colours or all 26 tokens, a contrast check as you go, the other mode derived in one click, colours suggested from a picture (read locally, never uploaded). Share a theme as a link, or publish it to the **Community Hub**, where you can try any theme on the whole panel for 60 seconds.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/theme-editor.png" alt="Theme editor with colour tokens and a live preview"></td>
    <td width="50%"><img src="docs/screenshots/community-hub.png" alt="Community Hub with themes in light and dark"></td>
  </tr>
  <tr>
    <td align="center"><sub>Theme editor with live preview</sub></td>
    <td align="center"><sub>Community Hub</sub></td>
  </tr>
</table>

### On your phone

Hearth installs as an app on Android and iOS, with an icon that adapts to your phone's theme. Push notifications reach your phone and PC, and you can also send them to ntfy, Telegram or webhooks. Choose which events matter, set quiet hours that collect the minor ones until morning, and tap a notification to land right where the problem is. An external watchdog ping notices when Hearth itself is down.

<p align="center"><img src="docs/screenshots/mobile.png" alt="Hearth on a phone: overview and containers" width="560"></p>

### And also

- **Guest view:** a public page showing your running services, no login needed. Safe to expose: admin routes are blocked on its port.
- **Tasks:** certificates, image pulls, updates and stack installs show their steps and progress. Failed tasks keep their reason and log and can be retried.
- **Quick search:** <kbd>Ctrl</kbd> <kbd>K</kbd> jumps to any container, proxy host, app or page.
- **Updates on autopilot:** Hearth, Linux packages and containers update on a schedule you set. Docker's own packages are held back so your containers don't restart unexpectedly, and an interrupted package update gets a **Repair** button.
- **9 languages:** English, German, Romanian, French, Spanish, Italian, Polish, Dutch, Portuguese.

## Hearth, Portainer or CasaOS?

All three manage containers well. Hearth's difference is that networking (proxy, firewall, VPN) and storage come built in, so you don't need a second and third tool next to it.

| | **Hearth** | Portainer CE | CasaOS |
|---|:---:|:---:|:---:|
| Container management | ✅ | ✅ | ✅ |
| Reverse proxy with SSL | ✅ | ❌ | ❌ |
| Firewall (UFW) | ✅ | ❌ | ❌ |
| WireGuard VPN | ✅ | ❌ | ❌ |
| Ad blocker (DNS) | ✅ | ❌ | ➖ as an app |
| Partitions, RAID, encrypted backup | ✅ | ❌ | ➖ |
| Public guest view | ✅ | ❌ | ❌ |
| App store | ✅ 20+ apps and stacks | ➖ templates | ✅ |
| Themes, light and dark | ✅ editor and community | ❌ | ➖ |
| License | MIT | Zlib | Apache-2.0 |

Hearth is not meant for multi-node Kubernetes or Swarm clusters.

## Configuration

Basic settings live in `.env`, which the installer creates for you:

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `4500` | Admin panel |
| `GUEST_PORT` | `3000` | Public guest view |
| `PROXY_PORT` | `443` | Reverse proxy (HTTPS) |
| `DATA_DIR` | `/srv/hearth-data` | Root folder of the file manager |
| `SESSION_SECRET` | – | Required. A long random string for sessions |

Everything else (server name, language, Cloudflare, updates, notifications, backup) is set in the panel under **Settings**.

<details>
<summary><b>Updates in detail</b></summary>

<br>

Scheduled updates for Hearth, Linux packages and containers run at the time you set, in the **server's time zone**. The Linux update always runs first, then Hearth, never both at once. A run missed because the server was off is caught up if it comes back within 2 hours. Failed runs show up as a notification.

**Linux updates** run on the host as their own systemd unit (`hearth-apt-upgrade`), so restarting Docker can't interrupt them. `docker-ce`, `docker-ce-cli` and `containerd.io` are skipped by default because updating them restarts every container. When an update is available for them, **Settings › Updates** offers a separate **Update Docker** button. Before each run Hearth checks `dpkg --audit`; after an interrupted run you get a notification and a **Repair** button (`dpkg --configure -a`). Logs are under **Log** in the same place, or `journalctl -u hearth-apt-upgrade` on the host.

**Updating Hearth itself:** click **Update** under **Settings › System** and watch every step live. Hearth fetches the latest code, rebuilds and restarts, then the page reloads.

**Developer mode:** updates come from `main`. To test another branch, tap the version number under **Settings › System** 7 times and confirm with your password. Turning developer mode off resets the branch to `main`.

**When the panel is unreachable:**

```bash
cd ~/hearth && git fetch origin && git reset --hard origin/main && docker compose up -d --build hearth
```

</details>

<details>
<summary><b>Cloudflare with several domains</b></summary>

<br>

Under **Reverse Proxy › Settings › Cloudflare** add one entry per zone (zone ID and an API token with *Zone → DNS → Edit*). A default token can serve every zone without its own. For each rule Hearth picks the zone by the longest matching suffix (`ha.example.com` → `example.com`) and uses its token for Let's Encrypt DNS-01 and DNS sync. A certificate can only hold domains from one zone. Tokens are write-only: the panel only shows whether one is stored (`••••abcd`). One Cloudflare Tunnel token covers all zones.

**DynDNS** keeps every record Hearth created at Cloudflare on your current public IP. It checks every 1 to 60 minutes and only contacts Cloudflare when the IP changed. It's off by default.

</details>

<details>
<summary><b>Guest view labels</b></summary>

<br>

Control how a container appears on the public guest page:

| Label | Effect |
|---|---|
| `hearth.name` | Display name |
| `hearth.icon` | Emoji or image URL |
| `hearth.port` | Port of the web interface |
| `hearth.scheme` | `http` (default) or `https` |
| `hearth.url` | Override the detected address |
| `hearth.hide=true` | Hide from the guest **and** admin view |

```yaml
labels:
  - "hearth.name=Jellyfin"
  - "hearth.icon=🎬"
  - "hearth.port=8096"
```

</details>

<details>
<summary><b>Start, stop, restart</b></summary>

<br>

```bash
cd ~/hearth && docker compose down     # stop
cd ~/hearth && docker compose up -d    # start
```

</details>

## Security

- The setup wizard won't let you run with default credentials. Passkeys and two-factor login are supported.
- Access to the Docker socket is equivalent to root. Use Hearth on networks you trust, and put it behind HTTPS before exposing it to the internet (the built-in proxy with a real domain does that).
- The file manager is locked to `DATA_DIR`; path traversal is blocked on the server.
- Push notifications need HTTPS with a valid certificate.
- Found a vulnerability? Please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Tech stack

- **Backend:** Node.js, Express, Dockerode, Nginx
- **Frontend:** plain HTML, CSS and JavaScript. No framework, no build step.
- **Look:** IBM Plex Sans and Mono, a single set of design tokens for every theme

```
hearth/
├── server.js            all API routes
├── lib/                 themes, validation, helpers
├── public/              admin panel, guest view, login, setup, icons
├── community/           community themes
├── nginx/               proxy base config
├── docker-compose.yml
└── install.sh           one-line installer
```

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the local dev setup (`docker-compose.local.yml`) and what a good PR includes. Built a theme you like? Publish it from the theme editor and it shows up in the Community Hub after review.

<div align="center">
<br>
<sub>Made for home servers · <a href="https://github.com/MarioundMB/Hearth/issues">Report a problem</a> · If Hearth is useful to you, a ⭐ helps</sub>
</div>
