# PrintNow

PrintNow is a small local web app for printing **PDFs**, **Word (.docx)** documents, and **pasted text** from a phone, tablet, or computer to a USB printer attached to a Debian Chromebook.

It was built around an HP LaserJet Pro MFP M28w, CUPS, and a low-power Chromebook: big touch targets, plain-language screens, no accounts, and no front-end build step.

## What it does

- Runs on the Chromebook and talks to the existing CUPS printer queue.
- Accepts:
  - PDF (`.pdf`)
  - Word (`.docx`)
  - typed or pasted text
- Shows a first-page preview before printing.
- Simple settings: copies; **More options** contains paper size (A4/Letter) and page range.
- Reports printer status and job progress, and can cancel an active job.
- Runs over plain HTTP on the home Wi-Fi at `http://printnow.local/`.
- Does not store a print history. Job files live briefly under `/var/lib/print-app/data` and are removed after 30 minutes, after finishing, or on restart.

Not supported on purpose: photos/images, color (the M28w is mono), manual duplex, accounts, HTTPS, and remote access outside the home network.

### Home-screen shortcut

PrintNow includes a web app manifest and icons, so **Add to Home Screen** works on iPhone/iPad and Android. Because the app is served over HTTP rather than HTTPS, the browser does not register the service worker and Android Chrome will not offer the full “Install app” PWA prompt — it creates a home-screen shortcut instead. The offline fallback page and service worker remain in the repo for localhost/HTTPS development, but they are not active on `http://printnow.local/`.

## Requirements on the Chromebook

- Native Debian 13 Linux with systemd (not Crostini).
- CUPS already configured with the M28w and a working test print.
- Avahi (`avahi-daemon`) for `printnow.local` mDNS resolution — installed by the installer.
- Phone/tablet on the same home Wi-Fi, with router client isolation / AP isolation turned off.

No domain, DNS record, certificate, or router port forwarding is needed.

## How it works

- **Node.js 20+ / Express** serves the UI and API over plain HTTP on port 80.
- Uploaded files are validated by content, converted to PDF (LibreOffice headless for DOCX, PDFKit for pasted text), and previewed with `pdftoppm`.
- Jobs are submitted with `lp` / tracked with `lpstat`; the printer queue is used directly through CUPS.
- A single serial worker converts documents one at a time, which matters on a slow Chromebook.
- The installer sets the Chromebook hostname to `printnow` and runs Avahi, which publishes `printnow.local` on the local network.
- Nothing is exposed to the internet.

## Setup on the Chromebook

### 1. Check the printer

```bash
lpstat -d
lpstat -p "YOUR_QUEUE_NAME"
```

Make sure the M28w prints a test page over USB.

### 2. Install the app

From the repository checkout on the Chromebook:

```bash
cd ~/PrintNow        # wherever the repo lives
sudo ./deploy/install.sh
```

The installer:

- Installs missing Debian packages (`nodejs`, `npm`, `poppler-utils`, `unzip`, `fontconfig`, `avahi-daemon`, `avahi-utils`, `libreoffice-writer-nogui`, `fonts-dejavu-core`).
- Creates a `printapp` system user and copies the app to `/opt/print-app`.
- Detects the default CUPS queue and writes `/etc/print-app/print-app.env` (mode 600).
- Sets the Chromebook hostname to `printnow` and starts Avahi so `http://printnow.local/` resolves on the LAN.
- Installs and starts the `print-app` systemd service.

If automatic queue detection picked the wrong printer, edit `PRINTER_QUEUE` in `/etc/print-app/print-app.env` and run `sudo systemctl restart print-app`.

Check the service:

```bash
sudo systemctl status print-app
sudo systemctl status avahi-daemon
sudo journalctl -u print-app -n 50 --no-pager
```

### 3. Put the app on her devices

- **iPhone / iPad:** open `http://printnow.local/` in **Safari** → Share → **Add to Home Screen**.
- **Android:** open it in **Chrome** → menu → **Add to Home screen**.
- Launch it from the home-screen icon once to check it opens and shows “Printer ready”.

The default home-screen label is **Print**; set `APP_NAME=PrintNow` in `/etc/print-app/print-app.env` if you want it to match the project name.

### If `printnow.local` does not resolve

- Check `systemctl status avahi-daemon` and `hostname` (it should print `printnow`).
- Some routers block multicast/mDNS traffic or enable client isolation. Turn that off for the home Wi-Fi.
- Some Android devices have unreliable `.local` resolution. As a fallback, find the Chromebook’s current IP with `hostname -I` and open `http://<chromebook-ip>/`. For a stable fallback, reserve that IP in the router’s DHCP settings.
- If you change the hostname away from `printnow`, the `.local` address changes with it.

## Configuration

Edit `/etc/print-app/print-app.env`, then run `sudo systemctl restart print-app`:

| Variable | Default | Notes |
| --- | --- | --- |
| `APP_NAME` | `Print` | Home-screen name and page title. |
| `DEFAULT_PAPER` | `A4` | `A4` or `Letter`. |
| `PRINTER_QUEUE` | auto-detected | CUPS queue name, from `lpstat -d`. |
| `PORT` | `80` | HTTP port in production; dev default is `8080`. |
| `DATA_DIR` | `/var/lib/print-app/data` | Ephemeral job data. |
| `MAX_UPLOAD_MB` | `50` | File size limit. |
| `MAX_PAGES` | `500` | Per-document page limit. |
| `MAX_COPIES` | `99` | Copies limit. |
| `JOB_TTL_MS` | `1800000` | 30 minutes: how long a prepared document stays available. |

## Updating the app

```bash
git pull
sudo ./deploy/install.sh
```

The installer keeps the existing `/etc/print-app/print-app.env`, updates it to HTTP/port 80 if needed, reinstalls dependencies, and restarts the service.

## Development

```bash
npm install
npm start          # http://127.0.0.1:8080
npm test
```

The development server uses plain HTTP on port 8080 and has no printer by default. Tests use a fake `lp` / `lpstat` / `cancel` implementation in `test/fixtures`.

Useful local overrides:

```bash
PORT=8080 \
DATA_DIR=/tmp/print-data \
PRINTER_QUEUE=fake-queue \
LP_BIN="$PWD/test/fixtures/lp" \
LPSTAT_BIN="$PWD/test/fixtures/lpstat" \
CANCEL_BIN="$PWD/test/fixtures/cancel" \
FAKE_CUPS_STATE=/tmp/print-cups \
npm start
```

### Project layout

```
server.js                 HTTP server and shutdown
src/
  app.js                  Express app, API routes, security headers
  config.js               environment config
  jobs.js                 job store, preparation pipeline, print state
  printer.js              CUPS wrapper and lpstat parsing
  queue.js                serial queue
  lib/
    pdf-utils.js          PDF validation, preview, DOCX conversion
    text-to-pdf.js        pasted-text PDF generation
    validate.js           print option validation
    run.js                safe child-process helper
  errors.js, logger.js
views/index.ejs           app shell
public/                   CSS, client JS, manifest, icons, service worker
deploy/
  install.sh              Debian/Chromebook installer (Avahi + service)
  print-app.service       hardened systemd unit
test/                     node:test unit + integration tests
scripts/generate-icons.mjs
```

## Troubleshooting

- **“Printer not set up”**: run `lpstat -d` and make sure `PRINTER_QUEUE` in `/etc/print-app/print-app.env` matches. Restart the service.
- **Jobs stay “Printing…”**: check `lpstat -l -o "$(lpstat -d | awk '{print $NF}')"` and `sudo journalctl -u print-app -n 100 --no-pager`. The M28w may be off, out of paper, or paused.
- **Page will not load on a phone**: confirm the phone is on the home Wi-Fi, try the Chromebook’s IP instead of `printnow.local`, and check whether the router has client isolation or multicast/mDNS blocking enabled.
- **Pasted text has missing characters**: text is rendered with DejaVu Sans; emoji and some non-Latin scripts may not be available. Save that document as a PDF and upload it instead.
- **DOCX layout looks different**: LibreOffice converts it to PDF locally; check the first-page preview before printing.

## Security and privacy

PrintNow is designed for a home LAN with no login and plain HTTP. It is not intended to be exposed to the internet, and traffic between the phone and Chromebook is not encrypted. Uploads are processed locally, never leave the Chromebook, and are deleted quickly; the service has no database and keeps no print history. The systemd unit runs as an unprivileged user with only the capability to bind port 80.
