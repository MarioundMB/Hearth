<div align="center">

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/banner-light.svg">
  <img src="docs/banner-dark.svg" alt="Hearth – ein ruhiges Bedienpanel für deinen Home-Server" width="100%">
</picture>

<br>

[![Release](https://img.shields.io/github/v/release/MarioundMB/Hearth?style=flat-square&color=f0883e&label=release)](https://github.com/MarioundMB/Hearth/releases)
[![Lizenz: MIT](https://img.shields.io/badge/Lizenz-MIT-f0883e?style=flat-square)](LICENSE)
[![Docker](https://img.shields.io/badge/l%C3%A4uft%20auf-Docker-2496ED?style=flat-square&logo=docker&logoColor=white)](https://docker.com)
[![Kein Build-Schritt](https://img.shields.io/badge/Frontend-kein%20Build--Schritt-4cc38a?style=flat-square)](#technik)

[English](README.md) · **Deutsch**

</div>

Hearth ist der eine Ort für alles auf deinem Home-Server: Container, Domains mit HTTPS, Firewall, VPN, Laufwerke und Backups. Kein extra Proxy-Manager, keine Firewall-Skripte, kein VPN-Container, um den du dich kümmern musst. Ein Befehl zum Installieren, im Browser öffnen, fertig.

Gebaut für einen einzelnen Home-Server oder einen kleinen VPS. Am Handy genauso bedienbar wie am PC, und es hält sich zurück, solange nichts deine Aufmerksamkeit braucht.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/overview-light.png">
  <img src="docs/screenshots/overview-dark.png" alt="Hearth-Übersicht mit Systemlast, Hinweisen, erreichbaren Diensten und Systeminfos">
</picture>

## Schnellstart

```bash
curl -fsSL https://raw.githubusercontent.com/MarioundMB/Hearth/main/install.sh | bash
```

Dann **`http://<server-ip>:4500`** öffnen. Ein kurzer Einrichtungsassistent legt dein Admin-Konto an. Das war's.

Der Installer richtet Docker, Docker Compose und Git ein, falls sie fehlen, erzeugt ein Session-Secret und startet Hearth. Derselbe Befehl aktualisiert eine bestehende Installation, ohne deine `.env` anzufassen. Eine Schritt-für-Schritt-Anleitung vom frischen Server bis zur ersten App steht unter **[Erste Schritte](docs/getting-started.md)** (Englisch).

<details>
<summary>Andere Installationswege</summary>

<br>

**Mit wget:**

```bash
wget -O - https://raw.githubusercontent.com/MarioundMB/Hearth/main/install.sh | bash
```

**Wenn deine Shell dem Skript kein echtes Terminal für Rückfragen gibt** (manche `ssh host '...'`-Aufrufe):

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/MarioundMB/Hearth/main/install.sh)"
```

**Von Hand:**

```bash
git clone https://github.com/MarioundMB/Hearth.git
cd Hearth
cp .env.example .env          # SESSION_SECRET setzen: openssl rand -hex 32
docker compose up -d --build
```

</details>

## Was drin ist

### Container und Stacks

Container starten, stoppen, neu starten und aktualisieren, Logs lesen, Ports, Volumes und Umgebungsvariablen ändern. Container werden nach Stack gruppiert, und Hearth sagt dir, wenn einem Stack etwas fehlt. Diese Hinweise kannst du ausblenden, und Hearth merkt sich das auch nach einem Neustart. Du brauchst einen Port? Hearth findet den nächsten freien, auch unter Berücksichtigung gestoppter Container und des Hosts.

<img src="docs/screenshots/containers.png" alt="Container-Liste nach Stack gruppiert, mit Ports, Status und Schnellaktionen">

### App-Store

Installation mit einem Klick für über 20 selbst gehostete Apps, dazu fertige Stacks: Medien (Jellyfin, Seerr, Sonarr, Radarr, SABnzbd, Prowlarr, Bazarr), Hausautomation, Monitoring und Sicherheit. Jeder Stack bekommt ein eigenes Docker-Netz, zufällige Passwörter statt `changeme`, und belegte Ports rücken auf den nächsten freien.

<img src="docs/screenshots/app-store.png" alt="App-Store mit Stacks und Apps nach Kategorie">

### Netzwerk: Proxy, Firewall, VPN

| | |
|---|---|
| **Reverse Proxy** | Domains per eingebautem Nginx auf Container leiten. Ein vorhandenes Zertifikat wiederverwenden (passende Wildcard- oder SAN-Zertifikate werden vorgeschlagen), eins von Let's Encrypt holen (HTTP-01 oder Cloudflare DNS-01), ein eigenes hochladen oder selbst signieren. Während ein Zertifikat ausgestellt wird, siehst du den Fortschritt direkt in der Liste. Basic Auth, IP-Erlauben- und -Sperrlisten, Sicherheits-Header, WebSockets, Zugriffslogs. |
| **Cloudflare** | Mehrere Zonen, jede mit eigenem Token. Hearth wählt für jede Domain die richtige Zone. Optionales DynDNS hält deine Einträge auf deiner aktuellen öffentlichen IP. |
| **Firewall** | UFW-Regeln mit Vorlagen, Rate-Limiting, Reihenfolge per Drag-and-drop, ausgehende Regeln und ein Live-Log blockierter und erlaubter Verbindungen. |
| **VPN** | WireGuard mit einem Dialog pro Client: umbenennen, QR-Code zeigen, Konfiguration laden oder kopieren, Schlüssel erneuern. Hearth warnt, wenn etwas nicht funktionieren kann, etwa wenn die VPN-Adresse hinter dem Cloudflare-Proxy liegt oder dein Anschluss keine eigene öffentliche IPv4 hat (DS-Lite/CGNAT). |
| **Werbeblocker** | Eigener DNS-Server, der Werbung und Tracking für alle Geräte im Heimnetz blockiert (AdGuard Home, von Hearth eingerichtet und bedient). Filterlisten, eigene Regeln, Pause, Statistik und Protokoll im Panel. |
| **Docker-Netze** | Alle Netze mit Subnetz und Containern sehen, Bridge- oder Macvlan-Netze anlegen, Container mit Alias oder fester IP verbinden. |

<img src="docs/screenshots/networks.png" alt="Docker-Netze mit Typ, Subnetz und verbundenen Containern">

### Laufwerke, Dateien und Backups

- **Dateimanager:** hochladen, herunterladen, verschieben, umbenennen, mehrere Dateien auf einmal löschen (mehrere Downloads kommen als ein `.tar.gz`). Die Seitenleiste zeigt deine echten Laufwerke und wie voll sie sind. Neue Dateien gehören 1000:1000 (einstellbar), damit Container mit PUID/PGID 1000 darauf zugreifen können. Der Zugriff ist auf ein sicheres Verzeichnis beschränkt.
- **Partitionen und RAID:** jedes Laufwerk mit seinen Partitionen sehen, Partitionen anlegen, formatieren, einhängen und beim Start einhängen lassen. Software-RAID (mdadm) wird in einem Schritt angelegt, formatiert und eingehängt und behält seinen Namen über Neustarts. Systemplatte und alles, was gerade benutzt wird, bleiben unangetastet.
- **Backup:** Hearths Einstellungen und die Ordner deiner Wahl gehen zu Google Drive, iCloud Drive, SFTP, WebDAV/Nextcloud, SMB, S3 oder jedem rclone-Ziel. Täglich, wöchentlich oder monatlich, immer verschlüsselt (AES-256, lässt sich mit einfachem `openssl` öffnen), die neuesten N bleiben erhalten.

### Mach es zu deinem

Jedes Theme gibt es in Hell und Dunkel. Wähl pro Konto oder folge dem System. Im **Theme-Editor** baust du dein eigenes: vier Grundfarben oder alle 26 Tokens, Kontrastprüfung beim Bearbeiten, den anderen Modus mit einem Klick abgeleitet, Farben aus einem Bild vorgeschlagen (lokal gelesen, nie hochgeladen). Teil ein Theme als Link oder veröffentliche es im **Community-Hub**, wo du jedes Theme 60 Sekunden lang auf dem ganzen Panel ausprobieren kannst.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/theme-editor.png" alt="Theme-Editor mit Farb-Tokens und Live-Vorschau"></td>
    <td width="50%"><img src="docs/screenshots/community-hub.png" alt="Community-Hub mit Themes in Hell und Dunkel"></td>
  </tr>
  <tr>
    <td align="center"><sub>Theme-Editor mit Live-Vorschau</sub></td>
    <td align="center"><sub>Community-Hub</sub></td>
  </tr>
</table>

### Am Handy

Hearth lässt sich auf Android und iOS als App installieren, mit einem Icon, das sich dem Design deines Handys anpasst. Push-Benachrichtigungen kommen auf Handy und PC, zusätzlich auch an ntfy, Telegram oder Webhooks. Du wählst, welche Ereignisse zählen, legst Ruhezeiten fest, in denen Unwichtiges bis morgens gesammelt wird, und ein Tipp auf die Benachrichtigung bringt dich direkt zur betroffenen Stelle. Ein externer Watchdog-Ping merkt, wenn Hearth selbst ausfällt.

<p align="center"><img src="docs/screenshots/mobile.png" alt="Hearth am Handy: Übersicht und Container" width="560"></p>

### Außerdem

- **Gäste-Ansicht:** eine öffentliche Seite mit deinen laufenden Diensten, ohne Anmeldung. Sicher erreichbar zu machen: Admin-Routen sind auf ihrem Port gesperrt.
- **Aufgaben:** Zertifikate, Image-Downloads, Updates und Stack-Installationen zeigen ihre Schritte und ihren Fortschritt. Fehlgeschlagene Aufgaben behalten Grund und Log und lassen sich wiederholen.
- **Schnellsuche:** <kbd>Strg</kbd> <kbd>K</kbd> springt zu jedem Container, Proxy-Host, jeder App oder Seite.
- **Updates auf Autopilot:** Hearth, Linux-Pakete und Container aktualisieren sich nach deinem Zeitplan. Docker-Pakete werden zurückgehalten, damit deine Container nicht unerwartet neu starten, und ein unterbrochenes Paket-Update bekommt einen **Reparieren**-Knopf.
- **9 Sprachen:** Deutsch, Englisch, Rumänisch, Französisch, Spanisch, Italienisch, Polnisch, Niederländisch, Portugiesisch.

## Hearth, Portainer oder CasaOS?

Alle drei verwalten Container gut. Der Unterschied bei Hearth: Netzwerk (Proxy, Firewall, VPN) und Speicher sind eingebaut, du brauchst also kein zweites und drittes Tool daneben.

| | **Hearth** | Portainer CE | CasaOS |
|---|:---:|:---:|:---:|
| Container verwalten | ✅ | ✅ | ✅ |
| Reverse Proxy mit SSL | ✅ | ❌ | ❌ |
| Firewall (UFW) | ✅ | ❌ | ❌ |
| WireGuard-VPN | ✅ | ❌ | ❌ |
| Werbeblocker (DNS) | ✅ | ❌ | ➖ als App |
| Partitionen, RAID, verschlüsseltes Backup | ✅ | ❌ | ➖ |
| Öffentliche Gäste-Ansicht | ✅ | ❌ | ❌ |
| App-Store | ✅ 20+ Apps und Stacks | ➖ Vorlagen | ✅ |
| Themes in Hell und Dunkel | ✅ Editor und Community | ❌ | ➖ |
| Lizenz | MIT | Zlib | Apache-2.0 |

Für Kubernetes- oder Swarm-Cluster mit mehreren Knoten ist Hearth nicht gedacht.

## Konfiguration

Die Grundeinstellungen stehen in der `.env`, die der Installer für dich anlegt:

| Variable | Standard | Wofür |
|---|---|---|
| `PORT` | `4500` | Admin-Panel |
| `GUEST_PORT` | `3000` | Öffentliche Gäste-Ansicht |
| `PROXY_PORT` | `443` | Reverse Proxy (HTTPS) |
| `DATA_DIR` | `/srv/hearth-data` | Stammordner des Dateimanagers |
| `SESSION_SECRET` | – | Pflicht. Eine lange Zufallszeichenkette für Sitzungen |

Alles andere (Servername, Sprache, Cloudflare, Updates, Benachrichtigungen, Backup) stellst du im Panel unter **Einstellungen** ein.

<details>
<summary><b>Updates im Detail</b></summary>

<br>

Geplante Updates für Hearth, Linux-Pakete und Container laufen zur eingestellten Uhrzeit in der **Zeitzone des Servers**. Das Linux-Update läuft immer zuerst, danach Hearth, nie beides gleichzeitig. Ein Lauf, der verpasst wurde, weil der Server aus war, wird nachgeholt, wenn er innerhalb von 2 Stunden wieder läuft. Fehlgeschlagene Läufe erscheinen als Benachrichtigung.

**Linux-Updates** laufen auf dem Host als eigene systemd-Unit (`hearth-apt-upgrade`), ein Docker-Neustart kann sie also nicht unterbrechen. `docker-ce`, `docker-ce-cli` und `containerd.io` werden standardmäßig übersprungen, weil ihr Update alle Container neu startet. Gibt es dafür ein Update, bietet **Einstellungen › Updates** einen eigenen Knopf **Docker aktualisieren**. Vor jedem Lauf prüft Hearth `dpkg --audit`; nach einem unterbrochenen Lauf bekommst du eine Benachrichtigung und einen **Reparieren**-Knopf (`dpkg --configure -a`). Die Logs findest du unter **Log** an derselben Stelle oder mit `journalctl -u hearth-apt-upgrade` auf dem Host.

**Hearth selbst aktualisieren:** unter **Einstellungen › System** auf **Aktualisieren** klicken und jeden Schritt live verfolgen. Hearth holt den neuesten Code, baut neu und startet neu, danach lädt die Seite von selbst.

**Entwicklermodus:** Updates kommen von `main`. Um einen anderen Branch zu testen, tippst du unter **Einstellungen › System** 7-mal auf die Versionsnummer und bestätigst mit deinem Passwort. Schaltest du den Entwicklermodus aus, steht der Branch wieder auf `main`.

**Wenn das Panel nicht erreichbar ist:**

```bash
cd ~/hearth && git fetch origin && git reset --hard origin/main && docker compose up -d --build hearth
```

</details>

<details>
<summary><b>Cloudflare mit mehreren Domains</b></summary>

<br>

Unter **Reverse Proxy › Einstellungen › Cloudflare** legst du pro Zone einen Eintrag an (Zonen-ID und API-Token mit *Zone → DNS → Bearbeiten*). Ein Standard-Token kann jede Zone ohne eigenes Token bedienen. Für jede Regel wählt Hearth die Zone mit der längsten passenden Endung (`ha.example.com` → `example.com`) und nutzt deren Token für Let's Encrypt DNS-01 und den DNS-Abgleich. Ein Zertifikat kann nur Domains aus einer Zone enthalten. Tokens lassen sich nur schreiben: Das Panel zeigt nur, ob eins gespeichert ist (`••••abcd`). Ein Cloudflare-Tunnel-Token reicht für alle Zonen.

**DynDNS** hält jeden Eintrag, den Hearth bei Cloudflare angelegt hat, auf deiner aktuellen öffentlichen IP. Es prüft alle 1 bis 60 Minuten und meldet sich nur bei Cloudflare, wenn sich die IP geändert hat. Standardmäßig ist es aus.

</details>

<details>
<summary><b>Labels für die Gäste-Ansicht</b></summary>

<br>

So steuerst du, wie ein Container auf der öffentlichen Gäste-Seite erscheint:

| Label | Wirkung |
|---|---|
| `hearth.name` | Anzeigename |
| `hearth.icon` | Emoji oder Bild-URL |
| `hearth.port` | Port der Weboberfläche |
| `hearth.scheme` | `http` (Standard) oder `https` |
| `hearth.url` | Erkannte Adresse überschreiben |
| `hearth.hide=true` | In Gäste- **und** Admin-Ansicht ausblenden |

```yaml
labels:
  - "hearth.name=Jellyfin"
  - "hearth.icon=🎬"
  - "hearth.port=8096"
```

</details>

<details>
<summary><b>Starten, stoppen, neu starten</b></summary>

<br>

```bash
cd ~/hearth && docker compose down     # stoppen
cd ~/hearth && docker compose up -d    # starten
```

</details>

## Sicherheit

- Der Einrichtungsassistent lässt dich nicht mit Standard-Zugangsdaten loslegen. Passkeys und Zwei-Faktor-Anmeldung werden unterstützt.
- Zugriff auf den Docker-Socket entspricht Root-Rechten. Nutze Hearth in Netzen, denen du vertraust, und stell es hinter HTTPS, bevor du es ins Internet stellst (der eingebaute Proxy mit einer echten Domain erledigt das).
- Der Dateimanager ist auf `DATA_DIR` beschränkt; Pfad-Ausbrüche werden auf dem Server blockiert.
- Push-Benachrichtigungen brauchen HTTPS mit gültigem Zertifikat.
- Eine Sicherheitslücke gefunden? Bitte nach [SECURITY.md](SECURITY.md) vorgehen statt ein öffentliches Issue zu öffnen.

## Technik

- **Backend:** Node.js, Express, Dockerode, Nginx
- **Frontend:** reines HTML, CSS und JavaScript. Kein Framework, kein Build-Schritt.
- **Aussehen:** IBM Plex Sans und Mono, ein gemeinsamer Satz Design-Tokens für jedes Theme

```
hearth/
├── server.js            alle API-Routen
├── lib/                 Themes, Prüfungen, Hilfsfunktionen
├── public/              Admin-Panel, Gäste-Ansicht, Login, Einrichtung, Icons
├── community/           Community-Themes
├── nginx/               Proxy-Grundkonfiguration
├── docker-compose.yml
└── install.sh           Installer mit einem Befehl
```

## Mitmachen

Fehlerberichte, Ideen und Pull Requests sind willkommen. [CONTRIBUTING.md](CONTRIBUTING.md) erklärt die lokale Entwicklungsumgebung (`docker-compose.local.yml`) und was in einen guten PR gehört. Ein Theme gebaut, das dir gefällt? Veröffentliche es aus dem Theme-Editor, nach der Prüfung erscheint es im Community-Hub.

<div align="center">
<br>
<sub>Gemacht für Home-Server · <a href="https://github.com/MarioundMB/Hearth/issues">Problem melden</a> · Wenn dir Hearth hilft, freut sich das Projekt über einen ⭐</sub>
</div>
