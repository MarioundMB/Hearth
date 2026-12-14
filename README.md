<div align="center">
  <img src="docs/banner.svg" alt="Hearth — Self-hosted Docker Management Panel" width="100%"/>
</div>

<div align="center">

[![License: MIT](https://img.shields.io/badge/License-MIT-c4f042.svg?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20-339933.svg?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![Docker](https://img.shields.io/badge/Docker-required-2496ED.svg?style=flat-square&logo=docker&logoColor=white)](https://docker.com)

**Read in:** &nbsp; 🇬🇧 English &nbsp;|&nbsp; [🇩🇪 Deutsch](README.de.md)

</div>

---

Hearth is a lightweight, self-hosted Docker management panel — a clean, modern alternative to CasaOS or Portainer for home servers and small VPS setups. Manage containers, route domains through a built-in reverse proxy with SSL, control your firewall, and connect over WireGuard VPN — all from one dashboard, without stitching together separate tools.

## 📸 Screenshots

<p align="center">
  <img src="docs/screenshots/containers.png" alt="Hearth container dashboard with running containers, stacks and live system monitoring" width="92%"/>
  <br/><em>Container dashboard — stacks, one-click updates and live system monitoring</em>
</p>

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/app-store.png" alt="App Store with curated stacks, categories and search"/>
      <p align="center"><em>App Store — 1-click installs &amp; curated stacks</em></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/reverse-proxy.png" alt="Reverse proxy tab with domain-to-container routing and Let's Encrypt SSL"/>
      <p align="center"><em>Reverse proxy — domains, SSL, WebSocket</em></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/firewall.png" alt="Firewall tab with UFW rules, quick presets and external rules"/>
      <p align="center"><em>Firewall — UFW rules with quick presets</em></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/vpn.png" alt="VPN tab with WireGuard server status and client management"/>
      <p align="center"><em>VPN — WireGuard clients &amp; QR codes</em></p>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/guest-view.png" alt="Public guest view showing online services without login" width="92%"/>
  <br/><em>Guest view — a public status page for your services, no login required</em>
</p>

### Contents

- [Screenshots](#-screenshots)
- [Features](#-features)
- [Hearth vs. Portainer vs. CasaOS](#-hearth-vs-portainer-vs-casaos)
- [Installation](#-installation)
- [Getting Started (Tutorial)](docs/getting-started.md)
- [Configuration](#️-configuration)
- [Reverse Proxy](#-reverse-proxy)
- [Firewall](#-firewall)
- [Self-Update](#-self-update)
- [Guest View Labels](#️-guest-view-labels)
- [Security Notes](#-security-notes)
- [Tech Stack](#️-tech-stack)
- [Contributing](#-contributing)

## ✨ Features

| | |
|---|---|
| 🐳 **Container Management** | Start, stop, restart, delete, view logs, edit ports/volumes/env; find the next free host port (checks stopped containers and the host too) |
| 🔀 **Reverse Proxy** | Built-in Nginx — route domains to containers, SSL/Let's Encrypt, WebSocket |
| 🛡 **Firewall** | UFW-based — rate limiting, rule ordering, live logs, outbound rules |
| 🔒 **VPN** | WireGuard integration — one dialog per client: rename it without dropping the connection, reveal the QR code on click, download or copy the config, renew its keys. Flags clients not seen for 14 days. Warns when the VPN address sits behind the Cloudflare proxy (no UDP), when the connection has no public IPv4 of its own (DS-Lite/CGNAT), and when your home subnet collides with common Wi-Fi networks |
| 📁 **File Manager** | Upload, download, rename, copy, move, delete; select several entries and act on all at once (several download as one `.tar.gz`); the sidebar lists the real drives with their fill level — locked to a safe directory |
| 🌐 **Guest View** | Public page showing your running services — no login required |
| 📦 **App Store** | 1-click install for 20+ popular self-hosted apps |
| 📊 **Monitoring** | Live CPU, RAM, network, storage, temperatures |
| 💽 **Partition manager** | See every drive with its partitions and free space; create, format, mount and delete partitions, mount at boot. The system disk and anything in use stay untouched. Software RAID (mdadm): create an array, format and mount it in one step, survives reboots under the same name, shows sync progress under Tasks |
| 💾 **Backup** | Back up Hearth's settings and chosen folders to Google Drive, iCloud Drive, SFTP, WebDAV/Nextcloud, SMB, S3 or any rclone remote — daily, weekly or monthly at the time you pick, always encrypted (AES-256, opens with `openssl`), keeps the newest N |
| 🔁 **Self-Update** | Built-in updater with live log stream — see every step as it happens |
| 🔔 **Notifications** | Push to your phone and PC (installable as an app), plus ntfy, Telegram and webhooks. Choose the events and their importance, quiet hours collect the minor ones until morning, repeats are grouped, a tap opens the affected place. An external watchdog ping notices when Hearth itself is down. Everything also stays in the archive |
| 🌓 **Light & Dark** | Every theme in a light and a dark mode — per account, or follow the system |
| 🧭 **Community hub** | Community themes with a dark/light preview: try one on the whole panel for 60 seconds, use it, or open it in the editor. „My submissions“ shows whether a submitted theme is in review, published or rejected (and why) |
| 🎨 **Theme editor** | Build your own theme with a live preview: four base colours or all 26 tokens, contrast checked as you go, the other mode derived in one click, accent and background suggested from a picture (read locally, never uploaded). Share a theme as a link, no GitHub needed |
| 🔎 **Quick Search** | Ctrl K jumps to any container, proxy host, app or page |
| 🌍 **9 Languages** | DE · EN · RO · FR · ES · IT · PL · NL · PT |

---

## 🆚 Hearth vs. Portainer vs. CasaOS

Portainer and CasaOS are great projects — Hearth just draws the line differently: networking (reverse proxy, firewall, VPN) is built in instead of being a separate stack.

| | **Hearth** | Portainer CE | CasaOS |
|---|:---:|:---:|:---:|
| Container management | ✅ | ✅ | ✅ |
| Built-in reverse proxy + SSL | ✅ | ❌ | ❌ |
| Built-in firewall (UFW) | ✅ | ❌ | ❌ |
| Built-in WireGuard VPN | ✅ | ❌ | ❌ |
| Public guest view (no login) | ✅ | ❌ | ❌ |
| 1-click app store | ✅ (20+ apps) | ➖ (templates) | ✅ |
| Multi-language UI | ✅ (9 languages) | ➖ | ➖ |
| Frontend | Vanilla JS, no build step | Vue, build step | Vue, build step |
| License | MIT | Zlib | Apache-2.0 |

Not a fit for large multi-node Kubernetes/Swarm fleets — Hearth is built for a single home server or small VPS.

---

## 🚀 Installation

### One-Line Install (Recommended)

```bash
curl -fsSL https://raw.githubusercontent.com/MarioundMB/Hearth/main/install.sh | bash
```

> **Alternative — wget:**
> ```bash
> wget -O - https://raw.githubusercontent.com/MarioundMB/Hearth/main/install.sh | bash
> ```
>
> **Alternative — if your shell doesn't give the script a real terminal for prompts (e.g. some `ssh host '...'` invocations):**
> ```bash
> bash -c "$(curl -fsSL https://raw.githubusercontent.com/MarioundMB/Hearth/main/install.sh)"
> ```

The installer automatically:
- Installs **Docker**, **Docker Compose** and **Git** if needed
- Generates a secure session secret
- Creates data directories
- Builds and starts Hearth

After installation, open **`http://<server-ip>:4500`** — a setup wizard guides you through the initial configuration.

> ℹ️ The same command also **updates** an existing installation without touching your `.env`.

### Manual Installation

```bash
git clone https://github.com/MarioundMB/Hearth.git
cd Hearth
cp .env.example .env
# Edit .env and set SESSION_SECRET (generate with: openssl rand -hex 32)
docker compose up -d --build
```

---

## ⚙️ Configuration

All settings are in `.env` (created by the installer):

| Variable | Default | Description |
|---|---|---|
| `PORT` | `4500` | Admin UI port |
| `GUEST_PORT` | `3000` | Public guest view port |
| `PROXY_PORT` | `443` | Reverse proxy HTTPS port |
| `DATA_DIR` | `/srv/hearth-data` | File manager root directory |
| `SESSION_SECRET` | — | Required — random string for secure sessions |

Additional settings (server name, language, auto-refresh, Cloudflare, nightly auto-update, etc.) are available in the admin panel under **⚙ Settings**.

Scheduled updates (Hearth, Linux packages, containers) run at the configured time in the **server's time zone** (read from the host's `/etc/timezone` or `/etc/localtime`). The Linux update always runs first, then Hearth, never both at once. A run missed because the server was off is caught up if it comes back within 2 hours. Failed runs show up as a notification.

**Linux updates** run on the host as their own systemd unit (`hearth-apt-upgrade`), so a Docker restart during the update can't interrupt them. Docker's own packages (`docker-ce`, `docker-ce-cli`, `containerd.io`) are skipped by default, because updating them restarts Docker and every container; when an update for them is available, **⚙ Settings → Updates** offers a separate **Update Docker** button. Before each run Hearth checks `dpkg --audit`; if an earlier run was interrupted, you get a notification and a **Repair** button (`dpkg --configure -a` without restarting services). The full log of every run is under **Log** in the same place, or on the host with `journalctl -u hearth-apt-upgrade`.

---

## 🔀 Reverse Proxy

Hearth includes a built-in Nginx reverse proxy with full SSL support:

- Route domains to containers via the **Reverse Proxy** tab
- **SSL certificates** — reuse an existing one (a matching wildcard or SAN certificate is suggested), Let's Encrypt (HTTP-01 or Cloudflare DNS-01), custom upload, self-signed, or no HTTPS
- **Stacks** — Media (Jellyfin, Seerr, Sonarr, Radarr, SABnzbd, Prowlarr, Bazarr), Home Automation, Monitoring and Security in one click: each stack gets its own Docker network so services find each other by name, random passwords instead of `changeme`, ports that are taken move to the next free one
- **Docker networks** — list every network with its subnet and containers, create bridge networks (optionally without internet) or macvlan networks with their own LAN address, connect and disconnect containers with an alias or a fixed IP, delete unused networks; when creating or editing a container, pick bridge, host, none or one of your networks as its network mode
- **Tasks** — certificates, image pulls, updates and stack installs show up under **Tasks** at the top with their steps and progress; failed ones keep their reason and log and can be retried
- **Basic Auth** and **IP allowlist/denylist** per rule
- **Security headers**, static asset caching, custom nginx snippets
- **Traffic logs** with status code breakdown — automatically deleted after 7 days (configurable, they contain IP addresses)
- Full WebSocket support

**Cloudflare with several domains:** under **Reverse Proxy → Settings → Cloudflare** you add one entry per Cloudflare zone (zone ID plus an API token with *Zone → DNS → Edit*; a default token can serve every zone without its own). For each rule Hearth picks the zone by the longest matching suffix (`ha.example.com` → `example.com`, `*.example.com` → `example.com`) and uses that zone's token for Let's Encrypt DNS-01 and the DNS sync. The rule dialog shows the detected zone. A certificate can only contain domains from one zone; a domain without a zone gets a clear error instead of an acme.sh failure. Tokens are write-only: the panel only shows whether one is stored (`••••abcd`). An existing single-token setup is migrated automatically. One Cloudflare Tunnel token is enough for all zones.

**DynDNS:** in the same dialog, DynDNS keeps every record Hearth created at Cloudflare (proxy hosts with DNS sync, the VPN address) on your current public IP. It checks every 1–60 minutes and only talks to Cloudflare when the IP changed; a change shows up under **Tasks**. It is off by default and cannot be switched on while a fixed public IP is entered.

---

## 🛡 Firewall

Manage UFW rules from the admin panel:

- **Rate limiting** — block brute-force with `ufw limit` (>6 connections/30s)
- **Drag & drop** rule ordering — first-match-wins, fully controllable
- **Live log stream** — see blocked/allowed connections in real time
- Outbound rules and interface binding (e.g. `wg0` for VPN-only rules)

> Requires the `hearth-firewall` helper container (included in `docker-compose.yml`).

---

## 🔁 Self-Update

Click **Update** in ⚙ Settings to update Hearth in place. A live log modal shows each step:

1. Branch validation — falls back to `main` automatically if the configured branch no longer exists
2. `git fetch` + code reset to the latest commit
3. Docker rebuild and container restart
4. Page reloads automatically once the new version is live

Build cache and dangling images are cleaned up automatically after each update.

**Developer mode:** updates come from `main`. You can only pick another branch (e.g. for testing) in developer mode: tap the version number under Settings › System 7 times and confirm with your password. Turning it off resets the branch to `main`.

**Manual update** (e.g. when the panel itself is unreachable):
```bash
cd ~/hearth && git fetch origin && git reset --hard origin/main && docker compose up -d --build hearth
```

---

## 🏷️ Guest View Labels

Control how containers appear on the public guest page:

| Label | Effect |
|---|---|
| `hearth.name` | Display name |
| `hearth.icon` | Emoji or image URL |
| `hearth.port` | Which port is the web UI |
| `hearth.scheme` | `http` (default) or `https` |
| `hearth.url` | Override the auto-detected URL |
| `hearth.hide=true` | Hide from guest **and** admin view |

**Example:**
```yaml
labels:
  - "hearth.name=Jellyfin"
  - "hearth.icon=🎬"
  - "hearth.port=8096"
```

---

## 🔒 Security Notes

- The **setup wizard** prevents running with default credentials
- Docker socket access grants root-equivalent privileges — only use on trusted networks
- For public internet access, place Hearth behind a reverse proxy with HTTPS (or use the built-in proxy with a real domain)
- The **file manager** is locked to `DATA_DIR` — path traversal is blocked server-side
- **Push notifications** need HTTPS with a valid certificate (e.g. a proxy host with Let's Encrypt); over plain HTTP the settings explain why the button does not work

---

## 🏗️ Tech Stack

- **Backend:** Node.js · Express · Dockerode · Nginx
- **Frontend:** Vanilla HTML / CSS / JS — no build step, no frameworks
- **Auth:** Session cookies (`express-session`) · bcrypt password hashing

```
hearth/
├── server.js              # Backend — all API routes
├── Dockerfile
├── docker-compose.yml
├── nginx/nginx.conf       # Nginx base config
├── install.sh             # One-line installer
└── public/
    ├── admin.html         # Admin panel
    ├── index.html         # Guest view
    ├── login.html / setup.html
    ├── css/style.css
    └── js/
        ├── admin.js · guest.js · common.js
        └── i18n.js        # 9 languages
```

---

## 🔄 Stop / Restart

```bash
# Stop
cd ~/hearth && docker compose down

# Restart
cd ~/hearth && docker compose up -d
```

---

## 🤝 Contributing

Bug reports, feature ideas and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for how to set up a local dev environment (`docker-compose.local.yml`) and what to include in a PR. Found a security issue? Please read [SECURITY.md](SECURITY.md) instead of opening a public issue.

---

<div align="center">
  <sub>Built with ❤️ for home servers · <a href="https://github.com/MarioundMB/Hearth/issues">Report an issue</a> · If Hearth is useful to you, consider giving it a ⭐</sub>
</div>
