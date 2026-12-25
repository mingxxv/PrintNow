#!/usr/bin/env bash
set -euo pipefail

# Install/update the Print app on a Debian 13 Chromebook.
# Run from a checkout:  sudo ./deploy/install.sh
# Useful overrides: PRINTER_QUEUE, DEFAULT_PAPER, APP_NAME.

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run this with sudo: sudo $0" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_DIR="/opt/print-app"
if [ "$REPO_DIR" = "$APP_DIR" ] || [ "${REPO_DIR#"$APP_DIR"/}" != "$REPO_DIR" ]; then
  echo "Run this installer from your checkout, not from inside $APP_DIR." >&2
  exit 1
fi
APP_USER="printapp"
CONFIG_DIR="/etc/print-app"
ENV_FILE="$CONFIG_DIR/print-app.env"
TLS_DIR="$CONFIG_DIR/tls"
SERVICE_NAME="print-app"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
DATA_DIR="/var/lib/print-app/data"

apt_updated=0
apt_refresh() {
  if [ "$apt_updated" -eq 0 ]; then
    echo "Refreshing package lists..."
    apt-get update -qq
    apt_updated=1
  fi
}

install_packages() {
  apt_refresh
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@"
}

need_command() {
  local binary="$1"
  shift
  if ! command -v "$binary" >/dev/null 2>&1; then
    echo "Installing: $*"
    install_packages "$@"
  fi
}

if ! command -v systemctl >/dev/null 2>&1; then
  echo "systemd is required (this installer targets native Debian, not Crostini)." >&2
  exit 1
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "apt-get was not found. This installer expects Debian 13." >&2
  exit 1
fi

# Runtime dependencies.
need_command node nodejs npm
if ! command -v npm >/dev/null 2>&1; then
  install_packages npm
fi
need_command pdftoppm poppler-utils
need_command unzip unzip
need_command curl curl ca-certificates
need_command openssl openssl
if ! command -v fc-list >/dev/null 2>&1; then
  install_packages fontconfig
fi
if ! command -v soffice >/dev/null 2>&1; then
  echo "Installing LibreOffice Writer (headless conversion for .docx)..."
  install_packages libreoffice-writer-nogui fonts-dejavu-core
fi
if ! fc-list 2>/dev/null | grep -qi 'DejaVu Sans'; then
  install_packages fonts-dejavu-core
fi

NODE_BIN="${NODE_BIN:-$(command -v node)}"
if [ ! -x "$NODE_BIN" ]; then
  echo "node was not found after installation." >&2
  exit 1
fi
NODE_MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Node.js 20 or newer is required; found $("$NODE_BIN" --version)." >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "npm was not found after installation." >&2
  exit 1
fi
if ! command -v "lpstat" >/dev/null 2>&1 || ! command -v "lp" >/dev/null 2>&1; then
  echo "CUPS command-line tools (lp, lpstat) are required. Install the 'cups-client' package." >&2
  exit 1
fi

detect_queue() {
  local queue=""
  queue="$(lpstat -d 2>/dev/null | sed -n 's/^system default destination: //p' | head -n 1 || true)"
  if [ -n "$queue" ]; then
    printf '%s\n' "$queue"
    return 0
  fi
  lpstat -p 2>/dev/null | awk '/^printer / { print $2; exit }' || true
}

PRINTER_QUEUE="${PRINTER_QUEUE:-$(detect_queue)}"
DEFAULT_PAPER="${DEFAULT_PAPER:-A4}"
APP_NAME="${APP_NAME:-Print}"

if ! id -u "$APP_USER" >/dev/null 2>&1; then
  useradd --system --home-dir /var/lib/print-app --create-home --shell /usr/sbin/nologin "$APP_USER"
fi
install -d -o "$APP_USER" -g "$APP_USER" -m 0750 /var/lib/print-app
install -d -o "$APP_USER" -g "$APP_USER" -m 0750 /var/lib/print-app/data
# The service user must be able to traverse this directory to read the TLS files.
install -d -m 0750 -o root -g "$APP_USER" "$CONFIG_DIR"
chown root:"$APP_USER" "$CONFIG_DIR"
chmod 0750 "$CONFIG_DIR"
install -d -m 0750 -o root -g "$APP_USER" "$TLS_DIR"

echo "Installing application files to $APP_DIR..."
rm -rf "$APP_DIR"
install -d -m 0755 "$APP_DIR"
tar -C "$REPO_DIR" \
  --exclude='./.git' \
  --exclude='./node_modules' \
  --exclude='./data' \
  --exclude='./test' \
  --exclude='./.env' \
  -cf - . | tar -C "$APP_DIR" -xf -

echo "Installing production Node dependencies..."
(
  cd "$APP_DIR"
  npm ci --omit=dev --no-audit --no-fund
)

if [ ! -f "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<EOF
# Print app configuration. Edit and run: sudo systemctl restart print-app
NODE_ENV=production
HOST=0.0.0.0
PORT=443
HTTP_PORT=80
DATA_DIR=$DATA_DIR
APP_NAME=$APP_NAME
DEFAULT_PAPER=$DEFAULT_PAPER
PRINTER_QUEUE=$PRINTER_QUEUE
TLS_CERT_PATH=$TLS_DIR/fullchain.pem
TLS_KEY_PATH=$TLS_DIR/key.pem
LOG_LEVEL=info
EOF
  chmod 600 "$ENV_FILE"
  echo "Wrote $ENV_FILE"
else
  echo "Keeping existing $ENV_FILE (edit it manually if the printer queue or app name changed)"
fi

sed "s|__NODE_BIN__|$NODE_BIN|g" "$SCRIPT_DIR/print-app.service" > "$SERVICE_FILE"
chmod 0644 "$SERVICE_FILE"
systemctl daemon-reload

if [ -z "$PRINTER_QUEUE" ]; then
  echo
  echo "WARNING: No CUPS printer queue was detected."
  echo "         Add a printer in CUPS, or set PRINTER_QUEUE in $ENV_FILE."
fi

if [ -f "$TLS_DIR/fullchain.pem" ] && [ -f "$TLS_DIR/key.pem" ]; then
  systemctl enable "$SERVICE_NAME" >/dev/null
  systemctl restart "$SERVICE_NAME"
  echo "Print app restarted."
  echo "Check it with: systemctl status $SERVICE_NAME"
else
  echo
  echo "Almost done. Next, request the HTTPS certificate for your domain:"
  echo "  sudo DOMAIN=print.example.com ACME_EMAIL=you@example.com ACME_DNS=dns_cf \\"
  echo "       CF_Token=YOUR_TOKEN $SCRIPT_DIR/setup-tls.sh"
  echo
  echo "See README.md for the DNS A record + DHCP reservation steps."
fi
