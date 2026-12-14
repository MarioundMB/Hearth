<div align="center">
  <img src="docs/banner.svg" alt="Hearth — Selbst gehostetes Docker-Management-Panel" width="100%"/>
</div>

<div align="center">

[![License: MIT](https://img.shields.io/badge/License-MIT-c4f042.svg?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20-339933.svg?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![Docker](https://img.shields.io/badge/Docker-required-2496ED.svg?style=flat-square&logo=docker&logoColor=white)](https://docker.com)

**Lesen in:** &nbsp; [🇬🇧 English](README.md) &nbsp;|&nbsp; 🇩🇪 Deutsch

</div>

---

Hearth ist ein leichtgewichtiges, selbst gehostetes Docker-Management-Panel — eine saubere, moderne Alternative zu CasaOS oder Portainer für Home-Server und kleine VPS-Umgebungen. Container verwalten, Domains über einen eingebauten Reverse Proxy mit SSL routen, die Firewall steuern und per WireGuard-VPN verbinden — alles aus einem Dashboard, ohne mehrere Einzeltools zu kombinieren.

## 📸 Screenshots

<p align="center">
  <img src="docs/screenshots/containers.png" alt="Hearth Container-Dashboard mit laufenden Containern, Stacks und Live-Systemmonitoring" width="92%"/>
  <br/><em>Container-Dashboard — Stacks, 1-Klick-Updates und Live-Systemmonitoring</em>
</p>

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/app-store.png" alt="App-Store mit kuratierten Stacks, Kategorien und Suche"/>
      <p align="center"><em>App-Store — 1-Klick-Installation &amp; kuratierte Stacks</em></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/reverse-proxy.png" alt="Reverse-Proxy-Tab mit Domain-zu-Container-Routing und Let's-Encrypt-SSL"/>
      <p align="center"><em>Reverse Proxy — Domains, SSL, WebSocket</em></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/firewall.png" alt="Firewall-Tab mit UFW-Regeln, Quick-Presets und externen Regeln"/>
      <p align="center"><em>Firewall — UFW-Regeln mit Quick-Presets</em></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/vpn.png" alt="VPN-Tab mit WireGuard-Serverstatus und Client-Verwaltung"/>
      <p align="center"><em>VPN — WireGuard-Clients &amp; QR-Codes</em></p>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/guest-view.png" alt="Öffentliche Gäste-Ansicht mit Online-Diensten ohne Login" width="92%"/>
  <br/><em>Gäste-Ansicht — öffentliche Statusseite deiner Dienste, ganz ohne Login</em>
</p>

### Inhalt

- [Screenshots](#-screenshots)
- [Features](#-features)
- [Hearth vs. Portainer vs. CasaOS](#-hearth-vs-portainer-vs-casaos)
- [Installation](#-installation)
- [Erste Schritte (Tutorial)](docs/getting-started.md)
- [Konfiguration](#️-konfiguration)
- [Reverse Proxy](#-reverse-proxy)
- [Firewall](#-firewall)
- [Selbst-Update](#-selbst-update)
- [Gäste-Ansicht Labels](#️-gäste-ansicht-labels)
- [Sicherheitshinweise](#-sicherheitshinweise)
- [Tech Stack](#️-tech-stack)
- [Mitwirken](#-mitwirken)

## ✨ Features

| | |
|---|---|
| 🐳 **Container-Verwaltung** | Starten, Stoppen, Neustart, Löschen, Logs, Ports/Volumes/Env bearbeiten; nächsten freien Port finden (prüft auch gestoppte Container und den Server) |
| 🔀 **Reverse Proxy** | Eingebautes Nginx — Domains auf Container routen, SSL/Let's Encrypt, WebSocket |
| 🛡 **Firewall** | UFW-basiert — Rate Limiting, Regel-Reihenfolge, Live-Logs, Outbound-Regeln |
| 🔒 **VPN** | WireGuard-Integration — ein Dialog pro Client: umbenennen, ohne die Verbindung zu trennen, QR-Code per Klick aufdecken, Konfiguration herunterladen oder kopieren, Schlüssel neu erzeugen. Markiert Clients, die 14 Tage nicht online waren. Warnt, wenn die VPN-Adresse hinter dem Cloudflare-Proxy liegt (kein UDP), wenn der Anschluss keine eigene öffentliche IPv4 hat (DS-Lite/CGNAT) und wenn das Heimnetz mit häufigen WLAN-Netzen kollidiert |
| 📁 **Dateimanager** | Upload, Download, Umbenennen, Kopieren, Verschieben, Löschen; mehrere Einträge auswählen und gemeinsam bearbeiten (mehrere laden als ein `.tar.gz`); die Seitenleiste zeigt die echten Laufwerke mit Füllstand — auf ein sicheres Verzeichnis begrenzt |
| 🌐 **Gäste-Ansicht** | Öffentliche Seite mit laufenden Diensten — kein Login nötig |
| 📦 **App-Store** | 1-Klick-Installation für 20+ beliebte Self-Hosted-Apps |
| 📊 **Monitoring** | Live CPU, RAM, Netzwerk, Speicher, Temperaturen |
| 💽 **Partitionsmanager** | Jedes Laufwerk mit Partitionen und freiem Platz; Partitionen anlegen, formatieren, einhängen und löschen, beim Start einhängen. Systemplatte und alles, was in Benutzung ist, bleiben unberührt. Software-RAID (mdadm): Array anlegen, gleich formatieren und einhängen, heißt nach dem Neustart weiter gleich, Synchronisation mit Fortschritt unter Aufgaben |
| 💾 **Backup** | Hearths Einstellungen und ausgewählte Ordner auf Google Drive, iCloud Drive, SFTP, WebDAV/Nextcloud, SMB, S3 oder jedes rclone-Ziel sichern — täglich, wöchentlich oder monatlich zur gewählten Uhrzeit, immer verschlüsselt (AES-256, mit `openssl` zu öffnen), die neuesten N bleiben |
| 🔁 **Selbst-Update** | Eingebauter Updater mit Live-Log — jeder Schritt wird angezeigt |
| 🔔 **Benachrichtigungen** | Push aufs Handy und an den PC (als App installierbar), dazu ntfy, Telegram und Webhooks. Ereignisse und Wichtigkeit wählbar, Ruhezeiten sammeln Unwichtiges bis morgens, Wiederholungen werden zusammengefasst, Tippen öffnet die betroffene Stelle. Ein Wächter-Ping von außen merkt, wenn Hearth selbst ausfällt. Alles bleibt auch im Archiv |
| 🌓 **Hell & Dunkel** | Jedes Theme hell und dunkel — pro Konto, oder wie das System |
| 🧭 **Community-Hub** | Community-Themes mit Vorschau dunkel/hell: 60 Sekunden auf dem ganzen Panel ausprobieren, nutzen oder im Editor anpassen. „Meine Einreichungen“ zeigt, ob ein eingereichtes Theme geprüft, veröffentlicht oder abgelehnt wurde (mit Grund) |
| 🎨 **Theme-Editor** | Eigenes Theme mit Live-Vorschau bauen: vier Grundfarben oder alle 26 Tokens, Kontrast wird laufend geprüft, den anderen Modus leitet ein Klick ab, Akzent und Grund schlägt ein Bild vor (wird nur lokal gelesen, nie hochgeladen). Teilen per Link, ganz ohne GitHub |
| 🔎 **Schnellsuche** | Strg K springt zu jedem Container, Proxy-Host, jeder App und Seite |
| 🌍 **9 Sprachen** | DE · EN · RO · FR · ES · IT · PL · NL · PT |

---

## 🆚 Hearth vs. Portainer vs. CasaOS

Portainer und CasaOS sind großartige Projekte — Hearth zieht die Grenze nur anders: Netzwerk-Funktionen (Reverse Proxy, Firewall, VPN) sind eingebaut statt ein eigener Extra-Stack.

| | **Hearth** | Portainer CE | CasaOS |
|---|:---:|:---:|:---:|
| Container-Verwaltung | ✅ | ✅ | ✅ |
| Eingebauter Reverse Proxy + SSL | ✅ | ❌ | ❌ |
| Eingebaute Firewall (UFW) | ✅ | ❌ | ❌ |
| Eingebautes WireGuard-VPN | ✅ | ❌ | ❌ |
| Öffentliche Gäste-Ansicht (kein Login) | ✅ | ❌ | ❌ |
| 1-Klick-App-Store | ✅ (20+ Apps) | ➖ (Templates) | ✅ |
| Mehrsprachige UI | ✅ (9 Sprachen) | ➖ | ➖ |
| Frontend | Vanilla JS, kein Build-Schritt | Vue, Build-Schritt | Vue, Build-Schritt |
| Lizenz | MIT | Zlib | Apache-2.0 |

Kein Ersatz für große Multi-Node-Kubernetes/Swarm-Cluster — Hearth ist für einen einzelnen Home-Server oder kleinen VPS gebaut.

---

## 🚀 Installation

### Ein-Zeilen-Install (Empfohlen)

```bash
curl -fsSL https://raw.githubusercontent.com/MarioundMB/Hearth/main/install.sh | bash
```

> **Alternative — wget:**
> ```bash
> wget -O - https://raw.githubusercontent.com/MarioundMB/Hearth/main/install.sh | bash
> ```
>
> **Alternative — falls deine Shell dem Skript kein echtes Terminal für Eingaben gibt (z. B. manche `ssh host '...'`-Aufrufe):**
> ```bash
> bash -c "$(curl -fsSL https://raw.githubusercontent.com/MarioundMB/Hearth/main/install.sh)"
> ```

Das Installationsskript übernimmt automatisch:
- Installation von **Docker**, **Docker Compose** und **Git** falls nicht vorhanden
- Generierung eines sicheren Session-Secrets
- Erstellen der Datenverzeichnisse
- Build und Start von Hearth

Nach der Installation **`http://<server-ip>:4500`** im Browser öffnen — ein Setup-Wizard führt durch die Erstkonfiguration.

> ℹ️ Derselbe Befehl **aktualisiert** auch eine bestehende Installation, ohne die `.env` zu verändern.

### Manuelle Installation

```bash
git clone https://github.com/MarioundMB/Hearth.git
cd Hearth
cp .env.example .env
# .env bearbeiten und SESSION_SECRET setzen (generieren mit: openssl rand -hex 32)
docker compose up -d --build
```

---

## ⚙️ Konfiguration

Alle Einstellungen werden in `.env` gespeichert (vom Installer automatisch erstellt):

| Variable | Standard | Beschreibung |
|---|---|---|
| `PORT` | `4500` | Admin-UI Port |
| `GUEST_PORT` | `3000` | Port der öffentlichen Gäste-Ansicht |
| `PROXY_PORT` | `443` | HTTPS-Port des Reverse Proxy |
| `DATA_DIR` | `/srv/hearth-data` | Wurzelverzeichnis des Dateimanagers |
| `SESSION_SECRET` | — | Erforderlich — zufälliger String für sichere Sessions |

Weitere Einstellungen (Server-Name, Sprache, Auto-Refresh, Cloudflare, nächtliches Auto-Update usw.) sind im Admin-Panel unter **⚙ Einstellungen** verfügbar.

Geplante Updates (Hearth, Linux-Pakete, Container) laufen zur eingestellten Uhrzeit in der **Zeitzone des Servers** (aus `/etc/timezone` bzw. `/etc/localtime` des Hosts). Das Linux-Update läuft immer zuerst, danach Hearth, nie beide gleichzeitig. War der Server zur geplanten Zeit aus, wird der Lauf nachgeholt, wenn er innerhalb von 2 Stunden wieder läuft. Fehlgeschlagene Läufe erscheinen als Benachrichtigung.

**Linux-Updates** laufen auf dem Host als eigenes systemd-Unit (`hearth-apt-upgrade`). Ein Docker-Neustart während des Updates kann sie deshalb nicht mehr abbrechen. Die Docker-Pakete selbst (`docker-ce`, `docker-ce-cli`, `containerd.io`) werden standardmäßig übersprungen, weil ihr Update Docker und alle Container neu startet. Ist dafür ein Update da, bietet **⚙ Einstellungen → Updates** einen eigenen Knopf **Docker aktualisieren**. Vor jedem Lauf prüft Hearth `dpkg --audit`. Wurde ein früherer Lauf unterbrochen, kommt eine Benachrichtigung mit dem Knopf **Reparieren** (`dpkg --configure -a`, ohne Dienste neu zu starten). Das vollständige Protokoll jedes Laufs steht dort unter **Protokoll**, auf dem Host mit `journalctl -u hearth-apt-upgrade`.

---

## 🔀 Reverse Proxy

Hearth enthält einen eingebauten Nginx-Reverse-Proxy mit vollständiger SSL-Unterstützung:

- Domains über den Tab **Reverse Proxy** auf Container weiterleiten
- **SSL-Zertifikate** — ein vorhandenes weiterverwenden (passende Wildcard- oder SAN-Zertifikate werden vorgeschlagen), Let's Encrypt (HTTP-01 oder Cloudflare DNS-01), eigene hochladen, selbstsigniert oder kein HTTPS
- **Stacks** — Media (Jellyfin, Seerr, Sonarr, Radarr, SABnzbd, Prowlarr, Bazarr), Hausautomation, Monitoring und Sicherheit mit einem Klick: jeder Stack bekommt ein eigenes Docker-Netz, damit sich die Dienste über ihren Namen finden, zufällige Passwörter statt `changeme`, belegte Ports wandern auf den nächsten freien
- **Docker-Netze** — alle Netze mit Subnetz und Containern, Bridge-Netze anlegen (auf Wunsch ohne Internet) oder Macvlan-Netze mit eigener Adresse im Heimnetz, Container mit Alias oder fester IP verbinden und trennen, ungenutzte Netze löschen; beim Anlegen und Bearbeiten eines Containers bridge, host, none oder eines deiner Netze als Netzwerk-Modus wählen
- **Aufgaben** — Zertifikate, Image-Pulls, Updates und Stack-Installationen erscheinen oben unter **Aufgaben** mit Schritten und Fortschritt; fehlgeschlagene behalten Grund und Protokoll und lassen sich wiederholen
- **Passwortschutz** und **IP-Erlaubnisliste/-Sperrliste** pro Regel
- **Security-Header**, statisches Asset-Caching, eigene nginx-Snippets
- **Traffic-Logs** mit Statuscode-Aufschlüsselung — werden nach 7 Tagen automatisch gelöscht (einstellbar, sie enthalten IP-Adressen)
- Vollständige WebSocket-Unterstützung

**Cloudflare mit mehreren Domains:** Unter **Reverse Proxy → Einstellungen → Cloudflare** legst du pro Cloudflare-Zone einen Eintrag an (Zone-ID plus API-Token mit *Zone → DNS → Bearbeiten*; ein Standard-Token kann alle Zonen ohne eigenes Token bedienen). Für jede Regel wählt Hearth die Zone über die längste passende Endung (`ha.example.de` → `example.de`, `*.example.de` → `example.de`) und nutzt deren Token für Let's Encrypt per DNS-01 und den DNS-Sync. Der Regel-Dialog zeigt die erkannte Zone. Ein Zertifikat kann nur Domains aus einer Zone enthalten; für eine Domain ohne Zone gibt es eine klare Fehlermeldung statt eines acme.sh-Fehlers. Tokens lassen sich nur schreiben: Das Panel zeigt nur, ob eins gespeichert ist (`••••abcd`). Ein bestehendes Setup mit einem Token wird automatisch übernommen. Ein Cloudflare-Tunnel-Token reicht für alle Zonen.

**DynDNS:** Im selben Dialog hält DynDNS alle Einträge, die Hearth bei Cloudflare angelegt hat (Proxy-Hosts mit DNS-Sync, die VPN-Adresse), auf deiner aktuellen öffentlichen IP. Es prüft alle 1–60 Minuten und spricht nur mit Cloudflare, wenn sich die IP geändert hat; eine Änderung steht unter **Aufgaben**. Es ist anfangs aus und lässt sich nicht einschalten, solange eine feste öffentliche IP eingetragen ist.

---

## 🛡 Firewall

UFW-Regeln direkt aus dem Admin-Panel verwalten:

- **Rate Limiting** — Brute-Force mit `ufw limit` blockieren (>6 Verbindungen/30s)
- **Drag & Drop** Reihenfolge — First-Match-Wins, vollständig steuerbar
- **Live-Log-Stream** — geblockte/erlaubte Verbindungen in Echtzeit sehen
- Outbound-Regeln und Interface-Binding (z.B. `wg0` für VPN-only-Regeln)

> Benötigt den `hearth-firewall` Hilfs-Container (in `docker-compose.yml` enthalten).

---

## 🔁 Selbst-Update

Über **Update** in ⚙ Einstellungen aktualisiert sich Hearth selbst. Ein Live-Log-Modal zeigt dabei jeden Schritt:

1. Branch-Validierung — wechselt automatisch zu `main` falls der konfigurierte Branch nicht mehr existiert
2. `git fetch` + Code-Reset auf den neuesten Commit
3. Docker-Rebuild und Container-Neustart
4. Seite lädt automatisch neu sobald die neue Version läuft

Build-Cache und veraltete Images werden nach jedem Update automatisch bereinigt.

**Entwicklermodus:** Updates kommen aus `main`. Einen anderen Branch (z. B. zum Testen) wählst du nur im Entwicklermodus: 7-mal auf die Versionsnummer unter Einstellungen › System tippen und mit deinem Passwort bestätigen. Ausschalten setzt den Branch zurück auf `main`.

**Manuelles Update** (z.B. wenn das Panel selbst nicht erreichbar ist):
```bash
cd ~/hearth && git fetch origin && git reset --hard origin/main && docker compose up -d --build hearth
```

---

## 🏷️ Gäste-Ansicht Labels

Steuern, wie Container auf der öffentlichen Gäste-Seite erscheinen:

| Label | Effekt |
|---|---|
| `hearth.name` | Anzeigename |
| `hearth.icon` | Emoji oder Bild-URL |
| `hearth.port` | Welcher Port die Web-UI ist |
| `hearth.scheme` | `http` (Standard) oder `https` |
| `hearth.url` | Automatisch ermittelte URL überschreiben |
| `hearth.hide=true` | Aus Gäste- **und** Admin-Ansicht ausblenden |

**Beispiel:**
```yaml
labels:
  - "hearth.name=Jellyfin"
  - "hearth.icon=🎬"
  - "hearth.port=8096"
```

---

## 🔒 Sicherheitshinweise

- Der **Setup-Wizard** verhindert den Betrieb mit Standard-Zugangsdaten
- Docker-Socket-Zugriff gewährt root-äquivalente Rechte auf dem Host — nur in vertrauenswürdigen Netzwerken verwenden
- Für den Zugriff aus dem Internet: Hearth hinter einem Reverse Proxy mit HTTPS betreiben (oder den eingebauten Proxy mit einer echten Domain nutzen)
- Der **Dateimanager** ist auf `DATA_DIR` begrenzt — Path Traversal wird serverseitig blockiert

---

## 🏗️ Tech Stack

- **Backend:** Node.js · Express · Dockerode · Nginx
- **Frontend:** Vanilla HTML / CSS / JS — kein Build-Schritt, keine Frameworks
- **Auth:** Session-Cookies (`express-session`) · bcrypt Passwort-Hashing

```
hearth/
├── server.js              # Backend — alle API-Routen
├── Dockerfile
├── docker-compose.yml
├── nginx/nginx.conf       # Nginx-Basiskonfiguration
├── install.sh             # Ein-Zeilen-Installer
└── public/
    ├── admin.html         # Admin-Panel
    ├── index.html         # Gäste-Ansicht
    ├── login.html / setup.html
    ├── css/style.css
    └── js/
        ├── admin.js · guest.js · common.js
        └── i18n.js        # 9 Sprachen
```

---

## 🔄 Stoppen / Neustarten

```bash
# Stoppen
cd ~/hearth && docker compose down

# Neustarten
cd ~/hearth && docker compose up -d
```

---

## 🤝 Mitwirken

Bug-Reports, Feature-Ideen und Pull Requests sind willkommen — siehe [CONTRIBUTING.md](CONTRIBUTING.md) für die lokale Dev-Umgebung (`docker-compose.local.yml`) und was ein PR enthalten sollte. Sicherheitslücke gefunden? Bitte [SECURITY.md](SECURITY.md) statt eines öffentlichen Issues nutzen.

---

<div align="center">
  <sub>Mit ❤️ für Home-Server gebaut · <a href="https://github.com/MarioundMB/Hearth/issues">Problem melden</a> · Wenn dir Hearth nützt, freuen wir uns über einen ⭐</sub>
</div>
