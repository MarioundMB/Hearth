# Hearth – Logo „Terminal im Kamin“

Kaminbogen mit Herdplatte, darin ein Prompt `>_`, auf dem Unterstrich brennt eine kleine Flamme.

| Datei | Wofür |
|---|---|
| `hearth-mark-dark.svg` | Zeichen auf dunklem Grund |
| `hearth-mark-light.svg` | Zeichen auf hellem Grund |
| `hearth-wordmark-dark.svg` / `-light.svg` | Zeichen plus Schriftzug „Hearth“ (IBM Plex Sans 600) |
| `favicon.svg` | Favicon, wechselt per `prefers-color-scheme` selbst zwischen hell und dunkel |
| `favicon.ico` | Fallback 16/32/48 px |
| `apple-touch-icon.png` | 180 px, iOS |
| `icon-192.png`, `icon-512.png` | PWA-Manifest |
| `icon-maskable-512.png` | PWA-Manifest, `"purpose": "maskable"` |
| `hearth-app-icon.svg` | App-Icon als Vektor (dunkle Kachel) |

Farben dunkel: Linien `#e7e8ea`, Prompt und Flamme `#f0883e` (= `--accent`), Unterstrich `#ffb36b`.
Farben hell: Linien `#1c1b1a`, Prompt und Flamme `#d4701f`, Unterstrich `#c25a14`.
In der App das Zeichen inline einbinden und die Farben über die Theme-Tokens setzen (`--ink`, `--accent`), damit Community-Themes das Logo mitfärben.
Schutzraum: mindestens 1/4 der Zeichenbreite rundum. Kleinste Größe 16 px.

## Handy-Icons (neu)

| Datei | Wofür |
|---|---|
| `icon-monochrome-512.png` / `hearth-icon-monochrome.svg` | Manifest `"purpose": "monochrome"`. Für eingefärbte Android-Icons (Material You). Chrome nutzt das für Web-Apps bisher nicht als Haupt-Icon, es liegt bereit. |
| `badge-96.png` / `hearth-badge.svg` | Symbol in der Android-Statusleiste bei Web-Push (`badge` in `showNotification`). Weiß auf transparent. |
| `ios-dark-1024.png`, `ios-tinted-1024.png` | Dunkel- und Tönungs-Variante nach Apple-Vorgabe. Web-Apps können sie heute nicht hinterlegen, iOS färbt selbst. Nur für einen späteren nativen Wrapper. |
| `manifest-icons.json` | Fertiger Icon-Teil fürs Web-App-Manifest. |

Im `<head>`:

```html
<link rel="icon" href="/icons/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/icons/favicon.ico" sizes="48x48">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#0f1012" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#f6f5f3" media="(prefers-color-scheme: light)">
```
