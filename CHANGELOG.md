# Changelog

Alle nennenswerten Änderungen an Hearth werden hier festgehalten (menschenlesbar, pro Version).
Format angelehnt an [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

### Changed
- **Handy-Ansicht überarbeitet:** Aus den großen Karten sind kompakte Listen geworden, zehn Container passen
  auf knapp zwei statt gut vier Bildschirmlängen.
  - Tippen auf eine Zeile oder „⋯“ öffnet alle Werte und Aktionen als Blatt von unten.
- **Navigation am Handy neu geordnet:** Unten stehen Übersicht, Apps, Netzwerk, Dateien und Einstellungen,
  „Mehr“ entfällt. Oben wechselst du zwischen den Seiten des Bereichs, Hearth merkt sich die letzte.
  - Die Einstellungen öffnen als Liste statt als seitlich scrollende Leiste. Jeder Bereich hat eine eigene
    Adresse (`#settings/backup`).
  - Zurück führt an die alte Stelle der Seite. Auf Android schließt es zuerst einen offenen Dialog.
  - Die Glocke mit Zähler sitzt jetzt oben im Kopf.
- **Mehr Bewegung:** Am Handy gleitet die Pille zum neuen Tab, Seiten schieben sich in die passende Richtung,
  Dialoge kommen von unten und lassen sich nach unten wegwischen. Am PC ziehen Knöpfe leicht zum Mauszeiger,
  ein Licht folgt ihm im Hintergrund, und die Markierung in der Seitenleiste gleitet mit. Ist im System
  „Bewegung reduzieren“ an, bleibt alles ruhig.
- **Rückmeldung am Knopf:** Hat etwas geklappt, zeichnet sich auf dem gedrückten Knopf ein Haken. Dauert es
  länger, dreht sich dort ein Ring.
- Dialoge wachsen am PC aus der angeklickten Zeile, der Hintergrund wird unscharf. Die Schnellsuche erscheint
  ohne Animation, und Zeilen bauen sich nur beim ersten Besuch einer Seite nacheinander auf.
- Hinter einem offenen Dialog bleibt die Seite stehen.
- **Einstellungen in vier Gruppen:** Oberfläche, Updates, Schutz und Daten, Server.
- Handy: Nach unten ziehen lädt die Seite neu. Die Knöpfe in Dialogen sind größer.
- Handy: Die untere Leiste hat mehr Platz, Icon und Text sitzen nicht mehr gedrängt.
- Handy: Größere Schalter, abgeschnittene Texte in den Einstellungen behoben, „+“ verdeckt keine Einträge mehr.

### Added
- **Werbeblocker** (Netzwerk › Werbeblocker): eigener DNS-Server, der Werbung und Tracking für alle
  Geräte im Heimnetz blockiert. Hearth richtet dafür AdGuard Home als Container `hearth-dns` ein und
  bedient es komplett aus dem Panel: pausieren, Filterlisten, eigene Regeln, Statistik, Protokoll.
  - DNS hört nur auf der LAN-Adresse, Port 53 ist nur für Heimnetz und VPN offen, die Oberfläche von
    AdGuard Home ist von außen nicht erreichbar.
  - Das Protokoll behält einen Tag und kürzt IP-Adressen, solange du es nicht änderst.
  - Bekommt der Server eine neue Adresse, weist Hearth darauf hin und stellt um.
- **Sonocrate im App Store:** eigener Musikserver mit Web-App. Das Installationsfenster fragt nach
  der Platte mit deiner Musik, den Ordner darin wählst du danach in Sonocrate.
  Das Image kommt von Docker Hub, dadurch erkennt Hearth auch neue Versionen.
- Anmeldung: „Einfügen“ neben dem Authenticator-Code übernimmt den kopierten Code mit einem Tipp (nur über HTTPS). Der Code steht mittig im Feld.

### Fixed
- **Benachrichtigungen am Handy** ließen sich nicht öffnen: Das Fenster ging sofort wieder zu.
- **Einstellungen überstehen einen Stromausfall:** Fiel der Strom genau beim Speichern aus, konnte die
  Konfiguration leer sein. Hearth startete dann wie neu, samt Einrichtungsassistent. Jetzt bleibt immer
  ein vollständiger Stand erhalten. Ist die Datei trotzdem beschädigt, lädt Hearth den vorherigen Stand
  (`hearth.config.json.bak`), hebt die beschädigte Datei auf und meldet es.
- **Abgemeldet nach fehlgeschlagenem Download:** Verweigerte eine Registry den Zugriff (Image privat oder
  Name falsch), landete man beim Laden eines Images oder Erstellen eines Containers auf der
  Anmeldeseite. Jetzt bleibst du angemeldet und siehst, woran es lag. Dasselbe galt für ein falsches
  Passwort beim Ändern des Passworts und beim Entwicklermodus.
- Brach ein Image-Download mittendrin ab, etwa am Limit von Docker Hub, meldete Hearth trotzdem Erfolg.
- Anmeldung: Das Feld für den Authenticator-Code nimmt nur noch Ziffern an und öffnet am Handy den
  Ziffernblock. Kopierte Codes mit Leerzeichen („123 456“) werden beim Einfügen nicht mehr abgeschnitten.
- App Store: Apps, die nicht von Docker Hub kommen, behalten nach der Installation ihr Icon.
- Nach einem Update ohne neue Versionsnummer zeigten Browser und Cloudflare weiter die alte
  Oberfläche. Jetzt hat jeder Stand eigene Adressen für Skripte und Stile.
- Übersicht: Fehlgeschlagene Aufgaben hießen „Image {subject} laden“. Jetzt steht dort der Name.
- **Passkey anlegen** schlug bei manchen Benutzernamen fehl, zum Beispiel bei `admin`. Vorhandene Passkeys
  gelten weiter.
- Zwei Bibliotheken mit gemeldeten Sicherheitslücken aktualisiert (`@simplewebauthn/server`, `uuid` in
  `dockerode`). Hearth nutzt die betroffenen Funktionen nicht.

## [1.7.2] - 2026-12-16

### Fixed
- **Dateimanager im halben Fenster:** Die Namen waren nicht mehr zu sehen, weil die unsichtbaren
  Knöpfe den Platz belegten. Bei schmaler Liste liegen die Knöpfe jetzt beim Überfahren über dem
  Datum, der Name bleibt lesbar. Gekürzte Namen zeigt der Tooltip ganz.
- **Container, Reverse Proxy, Images, Docker-Netze und Firewall im halben Fenster:** Tabellen ragten
  aus der Seite, Ports brachen auf drei Zeilen um. Jetzt passt alles ohne waagrechtes Scrollen:
  - Ports stehen auf einer Zeile, die Spalten sind in jedem Stack gleich breit.
  - Unter 1280 px fällt bei den Containern „Gestartet“ weg. Beim Reverse Proxy steht ein
    eingeschränkter Zugriff unter der Domain, bei der Firewall die Richtung unter der Aktion.
- Firewall: Lange Kommentare brechen um, statt die Tabelle auch im großen Fenster zu verbreitern.
- Container-Seite: Ein Container, der ständig neu startet, zählte doppelt („-1 gestoppt“).

## [1.7.1] - 2026-12-16

### Added
- **Besitzer setzen** im Dateimanager: Einträge auswählen und auf das Personen-Symbol tippen. Das
  setzt den Besitzer auf 1000:1000 (oder den eingestellten), auf Wunsch mit allem darin. Gehört ein
  Eintrag jemand anderem, steht das in der Liste, zum Beispiel „root“.
- Einstellungen › System › **Besitzer neuer Dateien**: andere Benutzer- und Gruppen-ID als 1000:1000.

### Fixed
- **Neue Ordner gehörten root** (#25), und Container wie Sonarr konnten nicht hineinschreiben. Jetzt
  gehört 1000:1000, was neu entsteht:
  - im Dateimanager angelegte, hochgeladene und kopierte Dateien und Ordner (Ordner 775, Dateien 664;
    Kopien bleiben ausführbar, private Dateien bleiben privat),
  - frisch formatierte Laufwerke und RAIDs beim Einhängen, solange sie leer sind,
  - Ordner, die es für ein Volume eines Containers noch nicht gibt (Docker legte sie als root an).
    Hat der Container `PUID`/`PGID` gesetzt, gelten diese Werte.
  - Unverändert bleiben Systemordner (`/etc`, `/usr`, `/var`, `/root` …), der Docker-Ordner, Hearths
    eigene Dateien und alles, was es schon gab.
- „Voller Host-Zugriff“ unter Einstellungen › System ließ sich dort nicht speichern, weil der
  Abschnitt keinen Speichern-Knopf hat. Der Schalter speichert jetzt sofort.
- Die Aktionsleiste im Dateimanager passt am Handy auf den Bildschirm.

### Migration
- Neues Feld `fileOwner: { uid: 1000, gid: 1000 }`. Vorhandene Dateien und Ordner ändert das Update
  nicht; Ordner, die noch root gehören, stellst du mit „Besitzer setzen“ um.

## [1.7.0] - 2026-12-14

Alles aus den Beta-Versionen 1.7.0-beta.1 bis beta.6 ist jetzt in `main`.

### Added
- **Entwicklermodus:** Einen anderen Update-Branch als `main` kannst du
  nur noch im Entwicklermodus wählen. Zum Einschalten tippst du 7-mal auf die Versionsnummer unter
  Einstellungen › System und bestätigst mit deinem Passwort (nur Admins). Ausschalten setzt den Branch zurück auf `main`.
- **Backup** (Einstellungen › Backup): Hearth sichert seine Einstellungen und die Ordner, die du
  auswählst, auf einen Server deiner Wahl.
  - Ziele: Google Drive (Token aus `rclone authorize "drive"`), iCloud Drive (Apple-ID, Passwort,
    Bestätigungscode), SFTP, WebDAV/Nextcloud, SMB, S3-kompatibel (AWS, Cloudflare R2, MinIO,
    Wasabi …) oder eine eigene rclone-Konfiguration für alles andere (OneDrive, Dropbox …).
    Übertragen wird mit rclone, das jetzt im Image ist.
  - Zeitplan täglich, wöchentlich (Wochentage wählbar) oder monatlich (Tag 1–31, in kürzeren
    Monaten der letzte Tag), zur gewählten Uhrzeit in der Zeitzone des Servers. War der Server zur
    Zeit aus, holt Hearth die Sicherung bis zu 2 Stunden später nach.
  - Ein Archiv pro Lauf (`hearth-backup-JJJJ-MM-TT_hhmmss.tar.gz.enc`), immer mit AES-256
    verschlüsselt und mit `openssl` und `tar` ohne Hearth zu öffnen. Hearth behält die neuesten N
    (Standard 7) und löscht keine anderen Dateien im Ordner.
  - „Verbindung testen“, „Jetzt sichern“, Liste der Sicherungen auf dem Server. Jeder Lauf ist eine
    Aufgabe mit Fortschritt; schlägt er fehl, gibt es eine Benachrichtigung (neues Ereignis
    „Backup fehlgeschlagen“).
- **Theme-Editor:** eigene Seite unter Einstellungen › Erscheinungsbild › „Eigenes bauen“ und im
  Community-Hub. Links die Farben, rechts eine Live-Vorschau (Seitenleiste, Knöpfe, Systemleiste,
  Tabelle mit Status, Warnung, Schalter, Dialog). Ausgangspunkt ist Hearth oder ein Hub-Theme.
  - „Einfach“: Hintergrund, Text, Akzent und Rahmen wählen, den Rest leitet Hearth ab.
    „Alle 26“: jedes Token mit Farbwähler und Hex-Wert.
  - Neben jeder Textfarbe steht das Kontrastverhältnis. Die Prüfliste zeigt jedes Problem mit
    „Beheben“. Dunkel und Hell zeigen je einen Fehlerzähler.
  - „Hellen/Dunklen Modus hieraus ableiten“ baut den anderen Modus mit passendem Akzent.
  - „Speichern und nutzen“ aktiviert das Theme und merkt es sich unter den eigenen Themes
    (bearbeiten und löschen in den Einstellungen). Exportieren lädt das Theme als `.json`.
    Veröffentlichen geht erst, wenn beide Modi fehlerfrei sind.
  - Hub-Themes und eigene Themes haben „Anpassen“: Sie öffnen sich im Editor.
- **Theme veröffentlichen:** Der Dialog aus dem Theme-Editor zeigt:
  - die Vorschau dunkel und hell
  - die bestandenen Prüfungen, auch ob der Name im Hub noch frei ist
  - die Felder Name, GitHub-Name (optional) und Beschreibung

  „Auf GitHub einreichen“ öffnet das Issue-Formular mit allen Feldern, das CSS eingeschlossen. Ist die
  Adresse dafür zu lang, liegt das CSS in der Zwischenablage, und der Dialog sagt, wohin damit. Ohne
  GitHub lässt sich das Theme als Datei exportieren. Hearth merkt sich jede Einreichung mit Name und
  Zeitpunkt.
- **Community-Hub als eigene Seite** mit den Tabs Themes, Stacks und „Meine Einreichungen“.
  - Theme-Karten zeigen links den dunklen, rechts den hellen Modus, mit „Nutzen“ und „Anpassen“.
    Das aktive Theme ist markiert. Die erste Karte heißt „Eigenes Theme bauen“.
  - „Meine Einreichungen“ holt den Stand über die öffentliche GitHub-API: wird geprüft (Issue
    offen), veröffentlicht (PR gemergt) oder abgelehnt, dann mit dem Grund aus dem Kommentar der
    Prüf-Action. Kein Token nötig. Hearth fragt höchstens alle 10 Minuten (von Hand jede Minute),
    nutzt ETags und hält sich an das Rate-Limit von GitHub.
- Die Kontrastberechnung ist ein gemeinsames Modul für Server und Browser (`lib/theme-core.js`).
  Was der Editor ohne Problem anzeigt, nimmt der Server an.

- **VPN-Prüfungen:**
  - Liegt die VPN-Adresse in einer Cloudflare-Zone und steht dort auf „Proxied“, warnt die VPN-Seite
    (Cloudflare leitet kein UDP weiter) und bietet „Auf DNS only stellen“ an. Fehlt der Eintrag oder
    zeigt er auf eine alte IP, legt Hearth ihn auf Knopfdruck als „DNS only“ an bzw. korrigiert ihn.
  - Beim Setzen der Server-Adresse bietet der Dialog an, den A-Eintrag bei Cloudflare gleich als
    „DNS only“ anzulegen.
  - DS-Lite- und CGNAT-Erkennung: öffentliche IP (ipify) und WAN-Adresse des Routers (UPnP, nur
    lesend) werden verglichen, dazu 100.64.0.0/10 und die DS-Lite-Adresse 192.0.0.2. Der Hinweis nennt
    „Dual Stack beim Anbieter anfragen“ und „VPN über IPv6“ (mit Knopf für den AAAA-Eintrag).
  - Doppeltes NAT (Router hinter Router) bekommt einen eigenen Hinweis.
  - Die VPN-Einstellungen sagen, ob dein Heimnetz 192.168.0.0/24 oder 192.168.1.0/24 nutzt. Diese
    Netze sind in fremden WLANs häufig und kollidieren dort.
- **DynDNS** (Proxy-Einstellungen › Cloudflare): hält alle von Hearth angelegten Einträge auf der
  aktuellen öffentlichen IP, Intervall 1–60 Minuten, „Jetzt prüfen“, Ergebnis in den Aufgaben.
  Anfangs aus.
- **VPN-Clients:** Statt drei Symbolknöpfen hat jede Zeile nur noch „Öffnen“; ein Klick auf Zeile
  oder Namen öffnet den Client-Dialog.
  - Den Namen änderst du im Kopf mit dem Stift (Enter speichert, Esc bricht ab). Erlaubt sind a–z,
    0–9 und `-`, höchstens 32 Zeichen; Leerzeichen werden zu `-`, doppelte Namen lehnt Hearth ab.
    Der Name landet auch als Kommentar in der WireGuard-Konfiguration und im Dateinamen der
    `.conf`. Schlüssel und Verbindung bleiben dabei unverändert.
  - Der QR-Code ist erst unscharf und wird per Klick sichtbar. Daneben stehen VPN-Adresse,
    Endpunkt, übertragene Daten, Zugriff (AllowedIPs) und Anlagedatum, dazu „.conf herunterladen“
    und „Konfiguration kopieren“.
  - „Schlüssel neu erzeugen“ tauscht das Schlüsselpaar im laufenden Betrieb, ohne andere Clients zu
    trennen. Der alte QR-Code und die alte Datei gelten danach nicht mehr.
  - „Letzter Kontakt“ kommt aus dem letzten Handshake. Hatte ein Client über 14 Tage keinen Kontakt
    (oder nie, seit er angelegt wurde), steht in der Zeile und auf der Übersicht „Lange nicht
    gesehen. Noch gebraucht?“.
- **Themes per Link teilen:** Der Theme-Editor und die eigenen Themes in den Einstellungen haben
  „Link zum Teilen kopieren“.
  - Das Theme steht kompakt im Fragment der Adresse (`/admin#theme=1.…`, etwa 450 Zeichen). Der
    Browser schickt das Fragment nie an den Server, es landet also in keinem Log.
  - Wer den Link öffnet, sieht eine Vorschau (dunkel und hell, Kontrast geprüft) mit „Übernehmen“
    oder „Verwerfen“. „Übernehmen“ aktiviert das Theme und legt es unter den eigenen Themes ab. Ein
    eigenes Theme mit gleichem Namen wird dabei nicht überschrieben.
  - Abgeschnittene, veränderte oder unlesbare Links lehnt Hearth mit Grund ab.
  - Wer noch nicht angemeldet ist, kommt nach der Anmeldung zum selben Link zurück.
- **Ausprobieren im Community-Hub:** Ein Theme liegt 60 Sekunden auf dem ganzen Panel, mit
  Countdown, „Behalten“ und „Zurück“. Ohne Klick geht es von selbst zurück. Nur im Browser,
  gespeichert wird erst mit „Behalten“.
- **Farben aus Bild** im Theme-Editor: Hearth liest ein Bild lokal (nichts wird hochgeladen) und
  schlägt 3–5 Farben vor, kräftige zuerst. Ein Klick setzt sie als Akzent oder Grund des gerade
  bearbeiteten Modus, danach gilt die normale Kontrastprüfung.
- **Hearth als App (PWA):** Manifest mit eigenem Icon (normal, maskable, monochrom), Start in
  `/admin`. Beim ersten Öffnen am Handy erklärt ein Hinweis die Installation (iOS: Teilen › „Zum
  Home-Bildschirm“, Android: Menü › „App installieren“). Der Service Worker macht nur Push und eine
  Offline-Seite; API-Antworten speichert er nicht.
- **Benachrichtigungen aufs Handy und an den PC** (Web-Push mit VAPID), unter Einstellungen ›
  Benachrichtigungen:
  - Jedes Gerät steht mit Name und Datum in der Liste, mit „Test senden“, Umbenennen und Entfernen.
    Der Browser fragt erst nach dem Tippen auf „Einschalten“ um Erlaubnis.
  - Geht Push nicht (kein HTTPS, ungültiges Zertifikat, iPhone ohne installierte App, blockiert),
    steht der Grund unter dem Knopf.
  - Weitere Wege: ntfy (Adresse mit Thema, optional Token), Telegram-Bot (mit „Chat suchen“) und
    Webhook (JSON), je mit Test und letztem Zustellstatus.
  - Ereignisse mit Wichtigkeit Leise/Normal/Wichtig/Kritisch, je an- und abschaltbar: Container
    gestoppt oder in Neustart-Schleife, Updates verfügbar, Update fertig oder fehlgeschlagen,
    Zertifikat fehlgeschlagen oder läuft in 14 Tagen ab, Speicher über 90 % oder Temperatur über
    80 °C, neue Anmeldung von unbekanntem Gerät oder 5 Fehlversuche in 10 Minuten, VPN-Gerät
    verbunden.
  - Gleiche Meldungen innerhalb von 30 Minuten fasst Hearth zusammen („3× in 30 Min.“).
  - Ruhezeiten (Standard 23–07 Uhr): Leise und Normal kommen morgens gesammelt, Wichtig und Kritisch
    sofort (abschaltbar).
  - Tippen auf eine Meldung öffnet die betroffene Stelle (Container, Logs, Updates, Sicherheit, VPN).
  - Wächter von außen: Hearth ruft jede Minute eine Ping-Adresse auf (z. B. healthchecks.io), die
    Seite zeigt den letzten erfolgreichen Ping.
  - Alle Meldungen stehen weiterhin im Archiv.
- **Nächster freier Port:** Suchfeld im Kopf der Container-Seite. Startport eingeben (leer = 8080),
  Enter drücken: Hearth nennt den nächsten freien Port und was die übersprungenen belegt (Container,
  auch gestoppte, Hearth selbst oder ein anderes Programm auf dem Server). Dazu „Kopieren“,
  „Nächster“ und „Neuer Container damit“ (trägt den Port im Dialog ein).
- **Partitionsmanager** unter Einstellungen › Speicher: jedes Laufwerk mit Modell, Größe, Art
  (NVMe, SSD, Festplatte, USB) und einem Balken aus Partitionen und freiem Platz, je Partition
  Dateisystem, Bezeichnung, Belegung und Mountpunkt.
  - Partitionstabelle anlegen (GPT), Partition im freien Bereich anlegen (ganzer Bereich oder Größe
    in GB, gleich formatieren und unter `/mnt/<Bezeichnung>` einhängen), formatieren (ext4, XFS,
    Btrfs, exFAT, FAT32, NTFS, je nachdem, was auf dem Server installiert ist), löschen,
    einhängen, aushängen und „Beim Start einhängen“ (eigene Zeile in `/etc/fstab` mit `nofail`).
  - Die Platte mit `/`, `/boot`, Docker oder den Hearth-Daten bleibt unverändert, ebenso
    Partitionen, die eingehängt, Swap, Teil eines RAID oder LVM sind oder von Hand in `/etc/fstab`
    stehen. Löschen, Formatieren und Neu-Partitionieren brauchen den Gerätenamen als Bestätigung.

- **Seerr im Media-Stack** (Anfragen für Filme und Serien, Nachfolger von Overseerr und
  Jellyseerr). Ein laufendes Overseerr oder Jellyseerr wird als vorhanden erkannt.
- Stacks bekommen ein eigenes Docker-Netz (`hearth-<stack>`); die Dienste erreichen sich dort
  unter ihrem Namen (`http://prometheus:9090`, `mqtt://mosquitto:1883`). Früher von Hearth
  installierte Dienste desselben Stacks werden beim nächsten Installieren mit angeschlossen.
- Monitoring: Grafana hat Prometheus schon als Datenquelle, Prometheus fragt cAdvisor und den
  Node Exporter ab.
- **Docker-Netze** (Netzwerk › Docker-Netze): alle Netze mit Art, Subnetz, Containern und Herkunft
  (Docker, Stack, Compose, eigenes). Netze anlegen, als Bridge (Subnetz und Gateway frei oder
  automatisch, optional „Ohne Internet“) oder als Macvlan an einer Netzwerkkarte des Servers
  (Container mit eigener Adresse im Heimnetz). Hearth lehnt Subnetze ab, die sich mit anderen
  Netzen oder dem Netz des Servers überschneiden.
  - Im Netz: Container verbinden, mit weiterem Namen (Alias) und fester IP, und trennen. Vor dem
    Trennen vom letzten Netz warnt Hearth. Hearth selbst wird nie getrennt.
  - Löschen geht nur bei leeren Netzen, nie bei den Netzen von Docker. „Ungenutzte löschen“ zeigt
    vorher die Liste und lässt Netze von Stacks und Compose-Projekten stehen.
- **Netzwerk-Modus eines Containers:** Beim Anlegen („Neuer Container“) und Bearbeiten wählst du
  bridge, host, none oder eines deiner Docker-Netze; ein Hinweis darunter sagt, was der Modus
  bedeutet (z. B. dass Port-Mappings bei host nicht gelten). Beim Einlesen von `docker run`
  (`--network`, auch `--net=host`) und Compose (`network_mode`, `networks`) wird das Netz übernommen.
  Gibt es das Netz nicht, lehnt Hearth vorher ab, statt einen halb angelegten Container zu hinterlassen.

### Changed
- Weniger Last im Hintergrund (übernommen aus `feature/async-stack-deploy`): Der Monitor fragt die
  Laufwerke höchstens alle 12 s und die Docker-Version einmal pro Stunde ab und pausiert, solange
  der Tab im Hintergrund ist. Die Containerliste wird nur neu gezeichnet, wenn sich etwas geändert
  hat. Proxy-Logs lesen nur noch das Ende der Datei, die Proxy-Statistik zählt Zeilen gestreamt.
- Die automatische Port-Wahl beim Anlegen (App-Store, neuer Container) zählt jetzt auch Ports
  gestoppter Container und Ports, auf denen auf dem Server schon etwas hört. Mehrere Ports in einem
  Container bekommen nicht mehr denselben Ersatzport. Beim Bearbeiten behält ein Container seine
  eigenen Ports.
- Die Theme-Prüfung (`validateTheme`) liegt jetzt in `lib/theme-core.js`. Server und Browser prüfen
  damit mit demselben Code, auch geteilte Links.
- Community-Stacks stehen jetzt im App-Store unter „Stacks aus der Community“. Der Hub verweist dorthin.
- Der kleine Ladekreis (Dreieck mit Lauflicht) wurde gefüllt schwarz gezeichnet. Jetzt läuft das
  Licht an der Kante entlang; mit „Bewegung reduzieren“ steht es still.
- Proxy-Einstellungen: „Public IP“ und „Detect“ sind übersetzt.
- **Neues Logo „Terminal im Kamin“:** ein Kaminbogen auf der Herdplatte, darin ein Prompt `>_`, auf
  dem Unterstrich eine kleine Flamme. Steht in der Seitenleiste, in der Kopfzeile am Handy, auf
  Login, Einrichtung und Gäste-Ansicht. Es nimmt die Farben des Themes an (Linien Textfarbe,
  Prompt und Flamme Akzent), also auch die eines eigenen Themes.
- Favicon wechselt selbst zwischen hell und dunkel, dazu `favicon.ico` und ein Icon für den
  Home-Bildschirm (iOS). Die Browserleiste am Handy hat die Grundfarbe des gewählten Modus.
  Alle App-Icons liegen unter `/icons/`. Alte Adressen (`/favicon.ico`, `/favicon.svg`) leiten
  dorthin um.
- Banner und Social-Preview im Repository zeigen das neue Logo.

### Fixed
- **RAID verwalten:** Stoppen, Laufwerk hinzufügen, Laufwerk als defekt markieren und entfernen
  liefen über Shell-Befehle ohne Prüfung. Jetzt gelten dieselben Regeln wie beim Anlegen: kein
  Systemlaufwerk, nichts in Benutzung, eine Aktion gleichzeitig, Eintrag im Protokoll. Ein
  eingehängtes Array lässt sich nicht stoppen, entfernen geht nur bei defekten oder Ersatz-Laufwerken.
  Die Auswahl beim Hinzufügen zeigt nur freie Laufwerke; alle Texte sind übersetzt.
- **RAID anlegen** (#23): Das Array hieß nach einem Neustart oft `md127` statt `md0`, weil Hearth
  das initramfs nicht erneuert hat. Zusätzlich hängte `mdadm --detail --scan | tee -a` bei jedem
  Array alle Arrays an `mdadm.conf` an, sodass doppelte Zeilen entstanden. Jetzt:
  - Hearth ergänzt nur die ARRAY-Zeile des neuen Arrays, wenn ihre UUID fehlt (Sicherung
    `mdadm.conf.bak`), und erneuert das initramfs (`update-initramfs -u`, `dracut -f` oder
    `mkinitcpio -P`). Fehler dabei zeigt die Aufgabe an.
  - Optional „Formatieren und einhängen“ (an): ext4 oder xfs, Mountpunkt (Vorschlag `/mnt/md0`),
    Eintrag in `/etc/fstab` per UUID mit `defaults,nofail`, danach `mount -a` und Prüfung.
  - Die Erstsynchronisation läuft als Aufgabe mit Prozent und Restzeit; das Array ist
    währenddessen schon nutzbar.
  - Bestätigung durch Eintippen des Array-Namens. Die Laufwerke prüft Hearth wie im
    Partitionsmanager: Systemplatte, Platte mit Hearths Daten und alles, was in Benutzung ist,
    lassen sich nicht wählen (vorher nahm der Server jedes `/dev/…`).
  - Löschen räumt auf: aushängen, fstab- und ARRAY-Zeile entfernen, Superblöcke löschen,
    initramfs erneuern. Steht das Array von Hand in `/etc/fstab`, lehnt Hearth ab.
  - Jedes Array zeigt Mountpunkt, Dateisystem und Belegung.
- „Neuer Container“ hat den Netzwerk-Modus ignoriert, auch wenn er aus `docker run` oder Compose kam;
  der Container landete immer im Standard-Netz. `docker run` mit `--flag=wert` wurde nicht erkannt.
- Container bearbeiten: Nach dem Speichern war ein Container nur noch in seinem Haupt-Netz; weitere
  Netze fehlten. Hearth verbindet sie jetzt wieder, auch beim Update, jeweils mit Alias und fester IP.
- Fehleingaben bekamen den Status 500 statt 400 („Image ist erforderlich“, „Ordner haben keinen
  Textinhalt“, „Quelle und Ziel sind identisch“ usw.). Sie kommen jetzt als 400 mit ihrer Meldung;
  echte Serverfehler bleiben 500.
- Dateimanager: Die Seitenleiste „Volumes“ zeigte jeden Ordner der obersten Ebene mit dem Füllstand
  der Platte, auf der er liegt. Bei `FILES_ROOT=/host` stand so überall die Systemplatte, und
  Platten, die tiefer eingehängt sind (`/mnt/daten`, `/media/usb`, `/raid`), fehlten. Sie heißt jetzt
  „Laufwerke“ und zeigt die Wurzel plus jedes echte eingehängte Dateisystem darunter, je Gerät
  einmal, mit eigenem Füllstand. Boot-Partitionen, Docker-, Snap- und Systemdateisysteme bleiben
  draußen; ein hängender Netzwerk-Mount blockiert die Liste nicht.
- Self-Update: Bei gleicher Versionsnummer, aber anderem Code (z. B. Wechsel des Update-Branches
  von `main` auf einen anderen Branch) holte der Updater den Code, meldete dann „aktuell“ und
  startete nicht neu. Auf der Platte lag der neue Code, laufen tat der alte. Jetzt entscheidet
  der Commit, der gerade läuft, gegen den Commit des Branches; die Versionsnummer nur, wenn der
  laufende Commit unbekannt ist. Der Updater gibt den Commit beim Bauen mit (`GIT_SHA`), die
  Prüfung nach dem Neustart vergleicht ebenfalls den Commit, und Einstellungen › Updates zeigt
  bei gleicher Version die beiden Commits. Die Version in den Einstellungen nennt den laufenden
  Commit mit.
- **Stacks**, die nach der Installation nicht liefen oder sich nicht fanden:
  - Stacks mit Datenbank (Nextcloud, Immich, Paperless) erreichten ihre Datenbank nie: im
    Standard-Netz von Docker lösen Containernamen nicht auf.
  - Grafana, Prometheus, Node-RED und Seerr laufen nicht als root und konnten in den von Docker
    angelegten Ordner nicht schreiben. Hearth legt die Ordner jetzt mit dem passenden Besitzer an
    (nur neue oder leere Ordner).
  - Prometheus startete ohne `prometheus.yml` nicht, Mosquitto hörte ohne `mosquitto.conf` nur
    innerhalb des Containers. Beide Dateien legt Hearth an, wenn sie fehlen.
  - Ports, die belegt sind (z. B. Grafana auf 3000 neben Hearths Gäste-Ansicht, SABnzbd auf 8080),
    wandern auf den nächsten freien; die Oberfläche sagt, wohin.
  - Node Exporter maß ohne `--path.*` den eigenen Container statt des Hosts; jetzt mit `pid: host`.
    Hearths Firewall bekommt eine Regel für Port 9100, nur aus dem Netz des Monitoring-Stacks.
  - cAdvisor kommt von `ghcr.io/google/cadvisor` (gcr.io bekommt keine neuen Versionen mehr).
  - Immich (Community): Port 2283 statt 3001, Uploads unter `/data`, Datenbank-Image mit
    VectorChord und Valkey wie in der offiziellen Compose-Datei; Redis ist nicht mehr optional.
  - Nextcloud (Community): Redis ist Pflicht, wenn `REDIS_HOST` gesetzt ist; MariaDB mit den von
    Nextcloud verlangten Optionen.
  - Ein Redis oder Postgres eines Stacks galt als „installiert“ für alle anderen Stacks. Datenbank
    und Cache werden nur noch über ihren Namen erkannt.
  - „Fehlende installieren“ installiert Datenbank, Redis und MQTT vor der App.
  - Die Texte im Stack-Dialog standen fest auf Deutsch; jetzt in allen Sprachen.

### Security
- Nur noch für Admins: QR-Code und `.conf` eines VPN-Clients (enthalten den privaten Schlüssel),
  der Fortschritt von System-Updates und der Update-Stream von Hearth. Viewer bekamen sie bisher
  auch. Im VPN-Dialog sieht ein Viewer nur noch Name, Adresse und letzten Kontakt.
- Das Label `hearth.icon` eines Containers wird nur noch als Bild genommen, wenn es eine
  http(s)-Adresse oder ein Pfad auf Hearth ist.
- Übernommen aus dem Branch `feature/async-stack-deploy`, der nie gemergt wurde.

- Stacks: keine festen Passwörter mehr (`changeme`, `postgres`, `paperless`). Grafana, LLDAP,
  Mosquitto, Nextcloud, Immich und Paperless bekommen beim Installieren zufällige Passwörter.
  Nach der Installation sagt Hearth, wo das Passwort steht (beim Container unter
  Umgebungsvariablen).
- Authelia ist aus dem Stack „Security“ entfernt: ohne eigene Konfiguration (Domain, Schlüssel,
  Benutzer) startete es nicht und lief in einer Neustart-Schleife.

### Migration
- Neues Feld `devMode`. Wer schon einen anderen Branch als `main` eingestellt hatte (z. B. `beta`),
  ist danach im Entwicklermodus und behält seinen Branch. Gibt es den Branch auf GitHub nicht mehr,
  wechselt Hearth beim nächsten Update-Check wie bisher auf `main`.
- Neues Feld `backup` (aus, kein Server, täglich 03:00, Hearth-Einstellungen, 7 Sicherungen
  behalten) und `schedulerState.backup`. Die Zugangsdaten für rclone schreibt Hearth erst beim
  Speichern eines Servers nach `hearth.backup-rclone.conf` (Modus 600) neben die Konfiguration.
- Neues Benachrichtigungs-Ereignis `backup` (an, wichtig); bestehende Einstellungen bleiben.
- Neues Feld `raidConfCleaned: false`. Einmal nach dem Start entfernt Hearth doppelte ARRAY-Zeilen
  aus `mdadm.conf` (Sicherung `mdadm.conf.bak`), erneuert dann das initramfs und setzt das Feld
  auf `true`. Ohne mdadm passiert nichts.
- Neues Feld `stackSecrets: {}` (erzeugte Passwörter je Stack). Vorhandene Container bleiben
  unverändert; die Änderungen greifen bei der nächsten Installation eines Dienstes.
- Die Community-Stacks werden aus `main` geladen; ihre Korrekturen kommen erst nach dem Merge an.
  Schon als eigener Stack importierte Kopien behalten ihre alte Definition.
- Partitionsmanager: keine neuen Config-Felder. Vor jeder Änderung an `/etc/fstab` legt Hearth
  `/etc/fstab.hearth-bak` an und ändert nur Zeilen mit dem Kommentar `# hearth`.
- Neue Felder `notify` (Ereignisse, Ruhezeiten, Kanäle, Wächter), `pushSubs: []` und
  `knownDevices: []`. Ohne eigene Einstellung gelten die Standardwerte; vorhandene Einstellungen
  bleiben unverändert. Das alte „Externe Benachrichtigungen (Bald)“ entfällt.
- Neben der Config entstehen `hearth.vapid.json` (Push-Schlüssel, einmalig erzeugt, Rechte 0600)
  und `hearth.notify-state.json` (Zusammenfassen und Ruhezeiten).
- Nach dem Update lernt Hearth das erste Gerät jedes Kontos still, erst weitere neue Geräte lösen
  „Neue Anmeldung“ aus. Dafür setzt die Anmeldung ein zweites Cookie `hearth_device`.
- Neues Feld `vpnClients: {}` (Anzeigename und Anlagedatum je Client). Bestehende Clients behalten
  ihren Ordnernamen (`peer_phone` …) als Kennung und zeigen ihn ohne `peer_` als Namen.
- `GET /api/vpn/status` liefert pro Client zusätzlich `label`, `createdAt` und `stale`. Die Datei aus
  `GET /api/vpn/peers/:name/conf` heißt jetzt `<name>.conf`.

## [1.6.0] - 2026-12-12

### Changed
- **Neues Aussehen.** Ruhig und flach: keine Verläufe, kein Leuchten, kein Rastermuster, keine
  Emojis in Knöpfen und Überschriften. Schrift ist IBM Plex Sans und Mono, direkt von Hearth
  ausgeliefert (keine Anfrage an Google Fonts mehr).
- **Seitenleiste statt Reiter:** Übersicht, Apps (Container, App-Store, Images), Netzwerk (Reverse
  Proxy, Firewall, VPN), System (Dateien, Einrichtung, Einstellungen). Unten Aufgaben,
  Benachrichtigungen, Gäste-Ansicht, Hell/Dunkel und Abmelden. Die Seite steht in der Adresse
  (`/admin#proxy`), Zurück im Browser funktioniert.
- **Listen sind Tabellen:** Container (nach Stack gruppiert), Images (mit „Verwendet von“),
  Proxy-Hosts (Domain, Ziel, Zertifikat, Zugriff, Status, Aktiv), Weiterleitungen, Streams,
  404-Hosts, Firewall-Regeln, Aliase und VPN-Clients. Auf dem Handy werden daraus Karten.
- **Firewall:** Status und Regelanzahl unter dem Titel, Schnellfreigaben als Chips, eigene Regeln mit
  Schalter und Ziehgriff, externe Regeln eingeklappt. Ein- und Ausschalten steht unten in einem
  eigenen Bereich; Ausschalten fragt nach.
- **VPN:** Server-Adresse, Protokoll, Port und Anzahl als Leiste; fehlt die Server-Adresse, steht ein
  Hinweis darüber. Die Clients zeigen Adresse, letzte Verbindung und Datenmenge.
- **Dateien:** Zurück, Vorwärts und Hoch stehen links neben dem Pfad. Datei-Icons nach Typ (Ordner,
  Text, Bild, Video, Audio, Archiv, Code), Aktionen als einheitliche Icon-Knöpfe. Das Symbol für
  Einstellungen ist ein Zahnrad.
- Die Systemwerte (CPU, RAM, Speicher, Netzwerk, Temperatur) stehen als flache Leiste nur noch auf
  Übersicht und Container. Die rechte Spalte mit Diagrammen ist weg.
- **Einstellungen sind eine eigene Seite** mit Menü links, eine Rubrik auf einmal.
- **Dialoge** haben überall Kopf, optionale Reiter, Inhalt und Fuß (Abbrechen und die Hauptaktion
  rechts). Löschen, Herunterfahren und Ähnliches fragt in einem eigenen Dialog nach; der Knopf sagt,
  was passiert. Herunterfahren und das Löschen eines RAID-Arrays verlangen den Namen zur Bestätigung.
- **Gäste-Ansicht** neu: Dienste als Zeilen mit Logo oder Anfangsbuchstabe, Servername oben.
- Deutsche Texte in Du-Form; Knöpfe sagen, was passiert („Image laden“, „Ungenutzte löschen“,
  „Proxy-Host anlegen“). Die anderen Sprachen ziehen nach.

### Added
- **Hell und Dunkel** für jedes Theme. Wahl zwischen Hell, Dunkel und „Wie das System“ unter
  Einstellungen → Erscheinungsbild oder mit dem Knopf unten in der Seitenleiste. Die Wahl gilt fürs
  Konto, auf jedem Gerät. Beim Laden blitzt nichts in der falschen Farbe auf.
- **Übersicht:** was gerade Aufmerksamkeit braucht (fehlgeschlagene Aufgaben, Neustart-Schleifen,
  Updates), erreichbare Dienste und Systemdaten auf einen Blick.
- **Schnellsuche** mit Strg K (oder ⌘ K): Container, Proxy-Hosts, Apps, Seiten und Aktionen wie
  „… neu starten“. `/` springt auf der Container-Seite ins Suchfeld.
- **Erster Start:** Ist der Server leer, zeigt die Übersicht drei Schritte (App installieren, Domain
  verbinden, absichern) und beliebte Apps zum Installieren.
- **Mehrfachauswahl im Dateimanager:** Häkchen pro Zeile, „Alle auswählen“, Strg/⌘ + Klick,
  Umschalt + Klick für Bereiche, Strg/⌘ A, Esc und Entf. Ausgewählte Einträge lassen sich gemeinsam
  herunterladen (als ein `.tar.gz`), kopieren, ausschneiden und löschen.
- **Handy (unter 1024 px):** Kopfzeile, vier Reiter unten (Übersicht, Container, Netzwerk, Mehr),
  „+“ unten rechts, Tippflächen mindestens 44 px.

### Migration
- Bestehende Konten starten im **dunklen** Modus (wie bisher), neue Konten mit „Wie das System“.
  Wer bisher das Community-Theme „Hearth Light“ nutzte, bekommt stattdessen den hellen Modus.
- **Themes brauchen jetzt einen hellen und einen dunklen Modus.** Ein bisher aktives Theme mit nur
  einem Modus wird abgeschaltet, aber nicht gelöscht (`customThemeLegacy` in der Konfiguration).
  Unter Einstellungen → Erscheinungsbild steht ein Hinweis; mit einem zweiten Block lässt es sich
  wieder anwenden.
- Der Community-Katalog enthält nur noch Themes mit beiden Modi. Für ältere Hearth-Versionen liegt
  bei jedem Eintrag weiterhin das alte CSS bei.
- `GET /api/containers` liefert zusätzlich `imageId`.
- `GET /api/files/download` nimmt `path` auch mehrfach; die Einträge müssen im selben Ordner liegen.
- `GET /api/vpn/status` liefert pro Client zusätzlich `address`, `handshake` (Unix-Sekunden, 0 = nie),
  `rx` und `tx` (Bytes). Clients, die nur in WireGuard stehen, haben dazu `pubkey`.

### Security
- Ordner-Download: Ein Ordnername, der mit `-` beginnt, wurde bisher als Option an `tar` übergeben.
  Hearth übergibt Namen jetzt als `./name`. Der Dateiname im Download-Header wird außerdem korrekt
  kodiert.
- Themes sind jetzt reine Farbwerte. Hearth prüft jede Farbe (nur `#rgb`/`#rrggbb`), den Kontrast
  (Text mindestens 4,5:1 in beiden Modi) und erzeugt das CSS selbst. Eigenes CSS mit Selektoren,
  `url()` oder `@import` wird nicht mehr ausgeliefert.

## [1.5.68] - 2026-12-12

### Added
- **Zertifikat beim Anlegen eines Proxy-Hosts wählen:** ein vorhandenes Zertifikat (ein passendes
  Wildcard- oder SAN-Zertifikat wird automatisch vorgeschlagen), ein neues von Let's Encrypt (DNS-01
  über die passende Cloudflare-Zone), ein eigenes hochladen oder kein HTTPS. Bestehende Hosts lassen
  sich im HTTPS-Reiter auf ein vorhandenes Zertifikat umstellen.
- Nach dem Speichern schließt der Dialog sofort. Die Zeile zeigt einen Fortschrittsring mit den
  Schritten DNS-Eintrag, Zertifikat und Nginx neu laden. Schlägt das Zertifikat fehl, bleibt die
  Zeile rot mit Grund, „Erneut versuchen“ und „Protokoll“, und der neue Host bleibt so lange aus.
- **Aufgaben:** eine Liste auf dem Server (läuft, fehlgeschlagen, erledigt) mit API und
  Live-Updates (`/api/tasks`, `/api/tasks/stream`). Zertifikate, Image-Pulls (mit Fortschritt),
  Container-Updates, Stack-Installationen, Hearth- und Linux-Updates laufen darüber. Oben im Panel
  steht „n Aufgaben laufen“ mit Zähler für Fehlgeschlagene. Fehlgeschlagene bleiben, bis du sie
  ausblendest, auch über einen Neustart.
- **Neustart-Schleife:** Ein Container, der ständig abstürzt und neu startet, zeigt „Startet ständig
  neu“ mit Anzahl der Neustarts und Exit-Code statt „Läuft“ oder „Gestoppt“.
- **Keine Verbindung zum Server:** ein Banner mit Countdown und „Jetzt versuchen“. Die letzten Werte
  bleiben ausgegraut stehen, statt zu verschwinden.
- **Stack-Vorschläge ausblenden:** pro Stack auf der Container-Seite, plus Hauptschalter und Liste
  der ausgeblendeten unter Einstellungen → Verhalten → Vorschläge. Gespeichert auf dem Server.

### Fixed
- **Jeder neue Host holte ein neues Zertifikat**, auch wenn ein Wildcard- oder SAN-Zertifikat schon
  passte. Neue Hosts schlagen jetzt das vorhandene vor.
- **Erneuern löschte das funktionierende Zertifikat vorher.** Schlug Let's Encrypt fehl, hatte der
  Host gar keins mehr. Das alte bleibt jetzt, bis das neue installiert ist.
- Geteilte Let's-Encrypt-Zertifikate werden auch dann erneuert, wenn ihr ursprünglicher Host
  gelöscht wurde.
- **Bei einer frischen Installation startete nginx nicht** (seit 1.5.15). Das Standard-Zertifikat
  wurde nicht erzeugt („Cannot access 'IPV4_RE' before initialization“), nginx brach ab und der
  Reverse Proxy blieb aus, bis Hearth neu gestartet wurde.
- **nginx lieferte nach einem Upload noch das alte Zertifikat aus.** Ab nginx 1.27.4 bleiben
  Zertifikate über einen Reload hinweg im Speicher, solange Inode und Änderungszeit gleich
  bleiben. Hearth ersetzt Zertifikatsdateien jetzt immer durch eine neue Datei (Upload,
  selbstsigniert, Let's Encrypt).
- Die Anzeige „Startet ständig neu“ sprang zwischen zwei Abstürzen auf „Läuft“, und der Exit-Code
  fehlte, solange der Container gerade wieder lief.

### Security
- Zertifikate verlassen den Server nie als PEM: `/api/certs` liefert nur Namen, Aussteller und
  Ablaufdatum. Aufgaben-Protokolle (z. B. acme.sh-Ausgaben) werden vor dem Speichern von Tokens
  bereinigt.

### Migration
- Neue Felder `hiddenStackSuggestions: []` und `showStackSuggestions: true` werden angelegt.
- Neue, optionale Felder an Regeln (`certType: 'shared' | 'none'`, `certRef`, `awaitingCert`,
  `certState`, `certError`, `certTaskId`); fehlen sie, gilt das bisherige Verhalten.
  Ein Zertifikat, das beim Neustart noch geholt wurde, wird als fehlgeschlagen markiert.
- Aufgaben liegen in `hearth.tasks.json` neben der Config.

## [1.5.67] - 2026-12-12

### Added
- **Mehrere Cloudflare-Zonen** (Issue #2) — statt einem Token und einer Zone-ID gibt es eine Liste
  `cfZones` (Zone-ID, Name, eigenes Token) unter Reverse Proxy → Einstellungen → Cloudflare, mit
  Hinzufügen, Bearbeiten, Entfernen und „Prüfen“ pro Zone. `cfApiToken` bleibt als optionales
  Standard-Token für Zonen ohne eigenes. Die Zone jeder Regel wird über `zoneForDomain()` gefunden
  (längstes passendes Suffix, auch für `*.domain`) und im Regel-Dialog und in der Liste angezeigt.
- Let's Encrypt per DNS-01 nutzt Token und Zone der jeweiligen Domain. Für eine Domain ohne Zone und
  für Zertifikate mit Domains aus mehreren Zonen gibt es eine klare Fehlermeldung, bevor acme.sh läuft.
- Der DNS-Sync legt Einträge in der richtigen Zone an, merkt sich die Zone (`cfDnsZoneId`) und löscht
  dort wieder, auch wenn sich die Zuordnung später ändert. Er funktioniert jetzt auch für
  Redirect-Regeln.

### Fixed
- DNS-Sync für **Redirect-Regeln** speicherte die Eintrags-ID nicht. Jede Änderung legte einen neuen
  Eintrag an, und beim Löschen blieb er bei Cloudflare stehen.
- Der Domain-Check berücksichtigt alle Zonen statt nur der einen.

### Security
- **Cloudflare-Tokens werden nicht mehr an das Frontend gesendet**, auch nicht an Admins (bisher kamen
  `cfApiToken` und `cfTunnelToken` mit `GET /api/settings` im Klartext). Das Panel zeigt nur, ob ein
  Token gespeichert ist (`••••abcd`). Ein leeres Feld behält das gespeicherte Token.
- Fehlertexte von Cloudflare und acme.sh werden vor dem Loggen und Anzeigen von Tokens bereinigt.

### Migration
- `cfApiToken` + `cfZoneId` → `cfZones: [{ zoneId }]`. Der Name wird über `GET /zones/{id}`
  nachgeschlagen, das Token bleibt als Standard-Token, `cfZoneId` entfällt. Bestehende DNS-Einträge
  bekommen `cfDnsZoneId`. Solange der Name nicht ermittelt ist, gilt die einzige Zone für alle Domains
  (wie bisher).

## [1.5.66] - 2026-12-12

### Fixed
- **dpkg nach docker-ce-Update kaputt** (Issue #1) — apt lief per `nsenter` in der cgroup des
  Hilfscontainers. Startete das docker-ce-Paket Docker neu, wurde apt mitten im Konfigurieren
  beendet. apt läuft jetzt über `systemd-run --unit=hearth-apt-upgrade --collect --wait --pipe` als
  eigenes Unit auf dem Host und übersteht einen Docker- und Hearth-Neustart. Die Ausgabe geht live
  ans Panel und ins Journal des Units. Exit-Code und Zeitpunkte stehen in
  `/var/lib/hearth/hearth-apt-upgrade.status`, damit Hearth das Ergebnis auch nach einem eigenen
  Neustart meldet. Hosts ohne systemd führen das Skript wie bisher direkt aus.
- **„Linux-Pakete prüfen“ zeigte nie die Anzahl** — die Route las `{ stdout }` aus einem String und
  meldete deshalb immer „?“.
- **Conffile-Rückfragen konnten apt blockieren** — apt läuft jetzt mit `--force-confdef --force-confold`.
- Ein manuelles Hearth-Update wird abgelehnt, solange ein Linux-Update läuft. Startet ein
  Linux-Update Docker neu, holt Hearth den Hearth-Teil des Nachtlaufs nach dem Neustart nach.

### Added
- **Docker-Pakete ausnehmen** (Standard: an) — `docker-ce`, `docker-ce-cli`, `containerd.io` (sowie
  `docker.io`/`containerd` aus den Distributionspaketen) werden nur für den automatischen Lauf auf
  `hold` gesetzt und danach wieder freigegeben. Eigene Holds des Admins bleiben unberührt. Ein
  verfügbares Docker-Update erscheint mit eigenem Knopf **Docker aktualisieren**.
- **dpkg-Prüfung vor jedem Lauf** — ist `dpkg --audit` nicht leer, bricht der Lauf ab. Es kommt eine
  Benachrichtigung mit dem Knopf **Reparieren**: `dpkg --configure -a` mit `policy-rc.d` (exit 101),
  danach `apt-get -f install`. Eine vorhandene `policy-rc.d` wird gesichert und zurückgelegt.
- **Protokoll** in Einstellungen → Updates: zeigt `journalctl -u hearth-apt-upgrade`.

### Migration
- `autoUpdateLinux` bekommt `excludeDocker: true`, wenn das Feld fehlt.

## [1.5.65] - 2026-12-12

### Fixed
- **Auto-Update lief zur falschen Uhrzeit** — der Hearth-Container setzt keine Zeitzone, die
  eingestellte Zeit galt deshalb in UTC („03:00“ war in Deutschland 04:00 bzw. 05:00). Die Zeiten
  gelten jetzt in der Zeitzone des Servers (aus `/etc/timezone` bzw. `/etc/localtime` des Hosts),
  und die Einstellungen zeigen sie an.
- **Linux-Auto-Update lief nie, wenn das Hearth-Auto-Update aus war** — beide hingen am selben
  Schalter. Jetzt sind sie unabhängig.
- **Linux- und Hearth-Update liefen gleichzeitig** (siehe Issue #1). Die Reihenfolge ist jetzt fest:
  erst Linux, dann Hearth. Schlägt Linux fehl, läuft das Hearth-Update trotzdem.
- **Fehlgeschlagene Linux-Updates blieben unbemerkt** — jetzt gibt es eine Benachrichtigung mit
  Exit-Code und den letzten Zeilen der Ausgabe.
- **„Hearth updated to undefined“** — die Meldung nennt jetzt die neue Version. Nach dem Neustart prüft
  Hearth, ob es wirklich mit der neuen Version läuft, und meldet sonst einen Fehler.
- **Benachrichtigungen gingen bei jedem Neustart verloren** — aktive Benachrichtigungen werden jetzt in
  `hearth.notifications-active.json` neben der Konfiguration gespeichert.
- **Geplante Läufe konnten ausfallen** — der Minutentakt konnte die eingestellte Minute überspringen,
  und ein Lauf während eines Neustarts entfiel ganz. Der letzte Lauf wird jetzt in
  `schedulerState` gespeichert; verpasste Läufe werden bis zu 2 Stunden später nachgeholt, aber nie
  doppelt ausgeführt. Container-Updates laufen nacheinander statt alle gleichzeitig.
- **Container-Updates verloren Einstellungen** — beim Neuerstellen auf dem neuen Image gingen u. a.
  `command`, `entrypoint`, `user`, Geräte, GPUs, Capabilities, `extra_hosts`, Healthcheck, feste IP
  und Netzwerk-Aliase verloren, und ENV-Werte/Labels des alten Images wurden fest übernommen. Gilt für
  das manuelle und das geplante Update.

### Added
- Automatische Tests (`npm test`, `node:test`) und ein GitHub-Workflow, der sie bei jedem PR ausführt.

## [1.5.64] - 2026-11-01

### Privacy
- **Traffic-Logs des Reverse Proxys werden automatisch gelöscht** — die Logs pro Proxy-Regel
  (`/var/log/nginx/hearth-<id>.log`, mit IP-Adresse und User-Agent) wuchsen bisher endlos und
  verschwanden erst beim Neu-Erstellen des Containers. Hearth löscht jetzt stündlich alle Einträge,
  die älter als die eingestellte Frist sind (Standard 7 Tage, 1–365, unter Reverse Proxy →
  Einstellungen → Traffic-Logs). Logs gelöschter Regeln werden ganz entfernt. Die Statistik im
  Traffic-Log-Fenster zählt entsprechend nur noch die Aufbewahrungsfrist.

## [1.5.49] - 2026-07-21

### Docs
- **README (EN/DE): echte Produkt-Screenshots** — neue 📸-Screenshots-Sektion (Container-Dashboard,
  App-Store, Reverse Proxy, Firewall, VPN, Gäste-Ansicht) unter `docs/screenshots/`.
- **Neues Getting-Started-Tutorial** unter `docs/getting-started.md` — Schritt für Schritt von der
  Installation bis zur ersten App aus dem Store, im README unter "Contents" verlinkt.

## [1.5.48] - 2026-07-20

### Security
- **Viewer-Rolle konnte volle Admin-Aktionen ausführen** (Broken Access Control): 76 zustandsändernde
  Routen (Container, Firewall, Reverse Proxy, VPN, Dateimanager, RAID, System-Updates, Terminal-Token
  u.a.) prüften nur `requireAuth` statt `requireAdmin` — ein als "Viewer" (read-only) angelegter Account
  konnte z.B. per `PUT /api/containers/:id` einen privilegierten Container mit `/`-Bind-Mount anlegen und
  damit Root auf dem Host erreichen. Eigene Konto-Aktionen (2FA, Passkeys, eigenes Passwort) bleiben
  bewusst `requireAuth`.
- **Stored XSS über das `hearth.url`-Label**: Jeder Container (App-Store, Docker-Hub-Pull, eigenes
  Compose) konnte `hearth.url="javascript:…"` setzen; `esc()` escaped nur HTML-Sonderzeichen, keine
  URL-Schemes. Betraf sowohl die Admin-Container-Liste als auch die öffentliche Gäste-Ansicht. Neue
  `safeUrl()`-Hilfsfunktion in `common.js` lässt nur noch `http(s):`-URLs durch.
- **Path Traversal in `/api/files/copy`**: Das Ziel wurde nach dem Zusammenbauen nicht erneut durch
  `safeResolve()` geprüft (anders als bei mkdir/rename) — ein Dateiname wie `../../../../app/server.js`
  konnte Dateien außerhalb von `DATA_DIR` überschreiben. Gleiches Muster (schwächerer Prefix-Check ohne
  Trennzeichen) im Upload-Handler behoben.
- **Shell-Injection über `req.params.num`** in `DELETE /api/firewall/rules/num/:num` (ungeprüft in einen
  `ufw delete`-Befehl im privilegierten, host-vernetzten Firewall-Container eingesetzt) und über
  Verzeichnisnamen in `/api/files/volumes` (`df -k "$p"` per `exec` statt `execFile`).
- **`/admin` und `/admin.html` waren ohne Login erreichbar**: Eine unauthentifizierte Route registrierte
  sich vor der eigentlich vorgesehenen, session-geprüften `/admin`-Route und machte diese zu totem Code.
- Login und 2FA-Verify hatten keinerlei Brute-Force-Schutz — jetzt IP-basiertes Rate-Limit (10 Versuche /
  15 Min). Zusätzlich: Session wird bei Login neu generiert (Session-Fixation), Cookie nutzt
  `secure: 'auto'`, Cloudflare-Secrets (`cfApiToken`/`cfZoneId`/`cfTunnelToken`) werden in
  `GET /api/settings` nur noch an Admins ausgeliefert, IP-Allow-/Denylist im Reverse Proxy wird jetzt vor
  dem Schreiben in die nginx-Config validiert.

## [1.5.44] - 2026-07-19

### Added
- VPN: Neuer "⚙ Einstellungen"-Button im VPN-Tab selbst (nicht im globalen Einstellungen-Modal)
  für Server-Adresse (VPN_HOST) und Port. Jede Änderung stößt eine kurze Neuerstellung des
  `hearth-vpn`-Containers an (bestehende Verbindungen werden kurz getrennt) und passt bei einer
  Port-Änderung zusätzlich die UFW-Regel an.
- "Server"-Anzeige im VPN-Tab nutzt jetzt die echten, vom Backend aufgelösten Werte statt der
  alten (kaputten) Heuristik, die aus `wg show` eine "endpoint"-Zeile herauszulesen versuchte.

### Fixed — größeres Redesign der Peer-Persistenz
- **Peers, die über "+ Client" angelegt wurden, überlebten keinen Container-Neustart** (Host-Reboot,
  Docker-Update, oder — wie hier beim Testen der Port-Funktion entdeckt — jede Änderung an
  SERVERURL/SERVERPORT/PEERS). Ursache: Das `linuxserver/wireguard`-Image regeneriert seine
  `wg_confs/wg0.conf` bei jedem Start komplett neu, ausschließlich basierend auf der `PEERS`-Env-
  Variable — manuell per `wg set` + Datei-Anhängen hinzugefügte Peers fallen dabei durch und
  verschwinden aus der aktiven Config (die Dateien bleiben liegen, sind aber nicht mehr aktiv).
  Add/Rename/Delete laufen jetzt stattdessen über die `PEERS`-Variable + Container-Neuerstellung —
  der offizielle, vom Image selbst erkannte Mechanismus. Kostet dafür bei jeder Änderung einen
  kurzen Verbindungsabbruch (wie beim Port), garantiert aber Neustart-Festigkeit.
- Setup-Assistent: Peer-Zähler hatte denselben veralteten `peer_`-Präfix-Bug wie in 1.5.34, jetzt
  auch hier korrigiert.
- Container-Neuerstellung (`recreateVpnContainer`) hatte zwei eigene Bugs, die erst beim Live-Testen
  auffielen: (1) Die Referenz auf den alten Container nutzte dessen Namen statt der unveränderlichen
  ID — nach dem Umbenennen zielte ein späterer "lösche den alten"-Aufruf versehentlich auf den
  bereits fertigen *neuen* Container. (2) Der alte Container wurde vor der Neuerstellung nicht
  gestoppt, was fehlschlug ("port already allocated"), sobald sich der Port nicht ändert (nur beim
  ursprünglichen Port-Wechsel-Test unbemerkt geblieben, weil sich der Port dort ja tatsächlich
  änderte). Beide gefixt und am echten Server verifiziert.
- Monitoring-Sidebar zeigte den `hearth-cloudflared`-Tunnel-Container fälschlich als "aktiven
  Nutzer-Container" mit (z. B. "3/3" statt "2/2"), weil ihm (bewusst, wegen einer separaten
  Namenskollision mit der Self-Update-Erkennung) das `hearth.self`-Label fehlte. Self-Update-Logik
  schließt "cloudflared" jetzt explizit aus, wodurch das Label sicher ergänzt werden konnte.

## [1.5.42] - 2026-07-19

### Fixed
- VPN: Der Admin-Port (4500/4501) war per UFW absichtlich auf das echte LAN beschränkt
  (`hearth-rule-adminpanel-lan`). Da `hearth-vpn` nicht im Host-Netzwerk läuft, maskiert seine
  eigene PostUp-Regel jeden VPN-Client auf die eigene Docker-Bridge-IP, bevor der Traffic den
  Host erreicht — UFW sah also nie die echte LAN-Quelle und blockierte den Zugriff auf den
  Admin-Port über VPN (andere LAN-Geräte ohne diese Beschränkung blieben erreichbar).
  `enforceLanOnlyPort` erkennt jetzt automatisch das Docker-Netz von `hearth-vpn` (per Container-
  Inspektion, nicht hartkodiert) und nimmt dessen Subnetz zusätzlich in die Freigabe auf —
  betrifft jede Installation mit VPN, nicht nur diesen Server, und heilt sich beim nächsten
  5-Minuten-Resync oder Neustart automatisch selbst.

## [1.5.41] - 2026-07-19

### Changed
- VPN: `#view-vpn` padding-bottom von 100px auf 260px erhöht.

## [1.5.40] - 2026-07-19

### Added
- VPN: Client-Zeilen sind jetzt anklickbar (wie bei Containern) und öffnen ein
  "Client bearbeiten"-Modal mit QR-Code, .conf-Download, Umbenennen und Löschen an einem Ort,
  statt einzelner Buttons pro Zeile.
- Backend: `PATCH /api/vpn/peers/:name` (umbenennen — reines Datei-Rename + Kommentar-Update,
  keine Neuverbindung nötig) und `DELETE /api/vpn/peers/:name` (live per `wg set ... remove`,
  Verzeichnis löschen, Eintrag aus `wg0.conf` entfernen).

### Fixed
- VPN: Die "nächste freie IP"-Suche beim Anlegen eines Clients prüfte nur den *live*
  `wg show`-Status. Verliert ein Peer aus irgendeinem Grund kurzzeitig seine live Allowed-IP
  (persistierte `wg0.conf` bleibt davon unberührt), konnte ein neuer Client versehentlich
  dieselbe IP bekommen — WireGuard entzieht dem älteren Peer dann stillschweigend seine Route.
  Die Suche prüft jetzt zusätzlich die IPs aus `wg0.conf` gegen.

## [1.5.39] - 2026-07-19

### Fixed
- VPN: 1.5.38 hatte `#view-vpn { min-height: 100px }` gesetzt statt des gewünschten
  `padding-bottom: 100px` — korrigiert.

## [1.5.38] - 2026-07-19

### Fixed
- VPN: `#view-vpn` bekommt `min-height: 100px`, damit die Seite bei wenig Inhalt (z. B. keine
  oder wenige Clients) nicht zu knapp/abgeschnitten wirkt.

## [1.5.37] - 2026-07-19

### Added
- VPN: Neuer "+ Client"-Button erstellt einen neuen VPN-Peer live (Keypair-Generierung,
  freie IP im Subnetz suchen, `wg set` auf die laufende Schnittstelle anwenden — ohne
  Container-Neustart, bestehende Verbindungen bleiben also aktiv) und persistiert ihn
  zusätzlich in `wg_confs/wg0.conf`, damit er auch einen Neustart übersteht. Direkt danach
  öffnet sich das QR-/`.conf`-Modal zur Übergabe an den neuen Client.
- Frische Installationen starten jetzt mit 0 vorgefertigten Peers statt 1 (`VPN_PEERS`
  Default in `docker-compose.yml` und `.env.example`) — Clients werden über den neuen
  Button angelegt statt beim Container-Start vorgeneriert. Bestehende Installationen sind
  davon nicht betroffen.

### Fixed
- Setup-Assistent: Der VPN-Peer-Zähler suchte ebenfalls nach dem falschen `peer_`-Verzeichnisformat
  (gleiche Ursache wie in 1.5.34) und zeigte dadurch fälschlich 0 Peers an.

## [1.5.36] - 2026-07-19

### Fixed
- VPN: QR-Code-Modal war auf kürzeren Fenstern/Bildschirmen abgeschnitten — Titel, QR-Bild,
  Hinweistext und Footer (Download/Schließen) scrollten gemeinsam mit dem Hintergrund-Overlay,
  wodurch Footer-Buttons unerreichbar sein konnten. Kopf- und Fußbereich des Modals bleiben jetzt
  fix sichtbar, nur der QR-Code-Bereich scrollt bei Bedarf, und die Bildgröße schrumpft vorher
  proaktiv mit der Fensterhöhe (`clamp(140px, 32vh, 220px)`) statt zu überlaufen.

## [1.5.35] - 2026-07-19

### Fixed
- VPN: QR-Code aus 1.5.34 wurde zwar wieder gefunden, aber unscharf angezeigt — das von
  `linuxserver/wireguard` mitgelieferte PNG ist nur 207×207px und wurde vom Browser auf die
  220px-Anzeigegröße (bzw. auf Retina-Displays effektiv 440px) hochskaliert. Der QR-Code wird
  jetzt serverseitig direkt aus dem .conf-Inhalt mit dem bereits vorhandenen `qrcode`-Paket in
  440×440px erzeugt, statt die kleine mitgelieferte Datei aus dem Container auszulesen.

## [1.5.34] - 2026-07-19

### Fixed
- VPN: Peer-Erkennung suchte nach Verzeichnissen im Format `peer_<name>`, das echte
  `linuxserver/wireguard`-Image legt sie aber als `peer1`, `peer2`, ... an (ohne Unterstrich).
  Dadurch wurden Peers nie über das Verzeichnis gefunden, sondern nur über einen unzuverlässigen
  `wg show`-Fallback mit abgeschnittenem Public Key als Namen — und die daraus gebauten Pfade für
  QR-Code und .conf-Download existierten gar nicht.
  - QR-Code wurde dadurch nie angezeigt (Datei nicht gefunden → leerer Response).
  - .conf-Download lieferte statt eines echten Configs nur die Fehlermeldung von `cat` aus,
    zusätzlich mit `Content-Type: text/plain`, wodurch der Browser `.txt` an den Dateinamen anhängte
    (z. B. `peer1.conf.txt`) und WireGuard die Datei nicht erkannte.
  - Fix: Verzeichnisname wird jetzt unverändert als Peer-Name übernommen und für Pfad-Konstruktion
    wiederverwendet; `.conf`-Download nutzt `application/octet-stream` statt `text/plain`; fehlender
    Config-Inhalt liefert jetzt korrekt 404 statt einer kaputten Datei.
  - Nebenbei: Docker-Exec-Streams (`vpnExec`, QR-Route) demultiplexen jetzt korrekt über
    `docker-modem`s `demuxStream` statt naiv 8 Bytes von jedem Chunk abzuschneiden (robust auch
    bei größeren/binären Antworten, die über mehrere Chunks verteilt ankommen).
