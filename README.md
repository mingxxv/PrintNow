# PrintNow

PrintNow is a small local PWA for printing **PDFs**, **Word (.docx)** documents, and **pasted text** from a phone, tablet, or computer to a USB printer attached to a Debian Chromebook.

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
- Installs as a home-screen PWA over HTTPS, with an offline fallback page.
- Does not store a print history. Job files live briefly under `/var/lib/print-app/data` and are removed after 30 minutes, after finishing, or on restart.

Not supported on purpose: photos/images, color (the M28w is mono), manual duplex, accounts, and remote access outside the home network.

## Requirements on the Chromebook

- Native Debian 13 Linux with systemd (not Crostini).
- CUPS already configured with the M28w and a working test print.
- A domain you control (for example `print.example.com`).
- A router DHCP reservation for the Chromebook, so its LAN IP never changes.
- A DNS provider that allows an A record pointing at a private LAN IP (Cloudflare: use **DNS only**, not proxied).

## How it works

- **Node.js 20+ / Express** serves the UI and API.
- Uploaded files are validated by content, converted to PDF (LibreOffice headless for DOCX, PDFKit for pasted text), and previewed with `pdftoppm`.
- Jobs are submitted with `lp` / tracked with `lpstat`; the printer queue is used directly through CUPS.
- A single serial worker converts documents one at a time, which matters on a slow Chromebook.
- TLS is handled directly by Node. `acme.sh` gets and renews a Let’s Encrypt certificate using a DNS-01 challenge, and the app reloads it on `SIGHUP`.
- Nothing listens publicly: port forwarding is not needed. The domain’s A record simply points at the Chromebook’s private LAN IP, so only devices on the home Wi-Fi can reach it.

## Setup on the Chromebook

### 1. Prepare the network

1. In the router’s DHCP settings, reserve the Chromebook’s current LAN IP (for example `192.168.1.50`).
2. In your DNS provider, create an **A record**:
   - Name: `print` (or whatever subdomain you want)
   - Value: the Chromebook’s reserved LAN IP, e.g. `192.168.1.50`
   - TTL: default is fine.
   - Cloudflare: set the orange cloud to **DNS only** (grey). Do not proxy it.
3. Check that the CUPS printer exists:

   ```bash
   lpstat -d
   lpstat -p "YOUR_QUEUE_NAME"
   ```

### 2. Install the app

From the repository checkout on the Chromebook:

```bash
cd ~/PrintNow        # wherever the repo lives
sudo ./deploy/install.sh
```

The installer:

- Installs missing Debian packages (`nodejs`, `npm`, `poppler-utils`, `unzip`, `curl`, `libreoffice-writer-nogui`, `fonts-dejavu-core`).
- Creates a `printapp` system user and copies the app to `/opt/print-app`.
- Detects the default CUPS queue and writes `/etc/print-app/print-app.env` (mode 600).
- Installs the `print-app` systemd service; it is started after the TLS certificate is set up.

If automatic queue detection picked the wrong printer, edit `PRINTER_QUEUE` in `/etc/print-app/print-app.env` and restart later.

### 3. Create the HTTPS certificate

Put your domain, email, acme.sh DNS hook, and DNS API token in `/etc/print-app/acme.env`:

```bash
sudo install -m 600 /dev/null /etc/print-app/acme.env
sudo nano /etc/print-app/acme.env
```

Example for Cloudflare (Cloudflare API token needs permission to edit the DNS zone):

```bash
DOMAIN=print.example.com
ACME_EMAIL=you@example.com
ACME_DNS=dns_cf
CF_Token=your-cloudflare-api-token
```

See `deploy/acme.env.example` for the format. You can instead pass the variables directly to the command:

```bash
sudo DOMAIN=print.example.com ACME_EMAIL=you@example.com ACME_DNS=dns_cf \
     CF_Token=... ./deploy/setup-tls.sh
```

Then run:

```bash
sudo ./deploy/setup-tls.sh
```

This installs `acme.sh` under `/root/.acme.sh`, requests a certificate with a DNS-01 challenge, installs it under `/etc/print-app/tls`, and starts `print-app`. The service must be able to read `fullchain.pem` and `key.pem` (the script sets ownership to `root:printapp` and mode 640).

Confirm everything is running:

```bash
sudo systemctl status print-app
sudo journalctl -u print-app -n 50 --no-pager
```

### 4. Put the app on her devices

- **iPhone / iPad:** open `https://print.example.com/` in **Safari** → Share → **Add to Home Screen**.
- **Android:** open it in **Chrome** → menu → **Install app** (or **Add to Home screen**).
- Launch it from the **Print** icon once to check it opens without browser controls and shows “Printer ready”. The default home-screen label is **Print**; set `APP_NAME=PrintNow` if you want it to match the project name.

Some routers have “DNS rebinding protection” that blocks public names resolving to private IPs; if the page will not load on a phone, disable that protection for this domain or add the A record to the router’s local DNS.

## Configuration

Edit `/etc/print-app/print-app.env`, then run `sudo systemctl restart print-app`:

| Variable | Default | Notes |
| --- | --- | --- |
| `APP_NAME` | `Print` | Home-screen name and page title. |
| `DEFAULT_PAPER` | `A4` | `A4` or `Letter`. |
| `PRINTER_QUEUE` | auto-detected | CUPS queue name, from `lpstat -d`. |
| `PORT` / `HTTP_PORT` | `443` / `80` | HTTPS and HTTP-redirect ports. |
| `DATA_DIR` | `/var/lib/print-app/data` | Ephemeral job data. |
| `MAX_UPLOAD_MB` | `50` | File size limit. |
| `MAX_PAGES` | `500` | Per-document page limit. |
| `MAX_COPIES` | `99` | Copies limit. |
| `JOB_TTL_MS` | `1800000` | 30 minutes: how long a prepared document stays available. |

`TLS_CERT_PATH` and `TLS_KEY_PATH` must stay pointed at the certificate files created by `deploy/setup-tls.sh`.

## Updating the app

```bash
git pull
sudo ./deploy/install.sh
```

The installer keeps the existing `/etc/print-app/print-app.env`, reinstalls dependencies, and restarts the service if a certificate is already present. If you change files under `public/`, bump `SHELL_CACHE` in `public/sw.js` so installed PWAs refresh their cached shell.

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

For a local HTTPS check (no ACME needed), create a self-signed pair and set `TLS_CERT_PATH` / `TLS_KEY_PATH` to it; the server will then listen on 443 by default.

### Project layout

```
server.js                 HTTP/HTTPS server, TLS reload, shutdown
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
public/                   CSS, client JS, PWA manifest assets, service worker
deploy/
  install.sh              Debian/Chromebook installer
  print-app.service       hardened systemd unit
  setup-tls.sh            acme.sh DNS-01 certificate setup
  acme.env.example
test/                     node:test unit + integration tests
scripts/generate-icons.mjs
```

## Troubleshooting

- **“Printer not set up”**: run `lpstat -d` and make sure `PRINTER_QUEUE` in `/etc/print-app/print-app.env` matches. Restart the service.
- **Jobs stay “Printing…”**: check `lpstat -l -o "$(lpstat -d | awk '{print $NF}')"` and `sudo journalctl -u print-app -n 100 --no-pager`. The M28w may be off, out of paper, or paused.
- **PWA install prompt does not appear on Android**: confirm the page is loaded over `https://` with a valid certificate, and that the certificate’s domain matches the address bar.
- **Page will not load on a phone**: verify the phone is on the home Wi-Fi, that the DNS A record points to the Chromebook’s reserved IP, and whether the router blocks DNS rebinding. The offline page appears when the app is installed but the server cannot be reached.
- **Pasted text has missing characters**: text is rendered with DejaVu Sans; emoji and some non-Latin scripts may not be available. Save that document as a PDF and upload it instead.
- **DOCX layout looks different**: LibreOffice converts it to PDF locally; check the first-page preview before printing.
- **TLS certificate**: `sudo /root/.acme.sh/acme.sh --list`; the cert should auto-renew through acme.sh’s cron entry.

## Security and privacy

The app is designed for a home LAN with no login. It is not intended to be exposed to the internet. Uploads are processed locally, never leave the Chromebook, and are deleted quickly; the service has no database and keeps no print history. The systemd unit runs as an unprivileged user with only the capability to bind ports 80/443.
