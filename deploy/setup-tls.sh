#!/usr/bin/env bash
set -euo pipefail

# Issue (and auto-renew) a Let's Encrypt certificate with a DNS-01 challenge,
# install it for the Print app, and start/restart the service.
#
# Quick Cloudflare example:
#   sudo DOMAIN=print.example.com ACME_EMAIL=you@example.com ACME_DNS=dns_cf \
#        CF_Token=... ./deploy/setup-tls.sh
#
# You can also put those variables in /etc/print-app/acme.env (mode 600).
# The DNS provider API token never needs to be stored in this repository.

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run this with sudo." >&2
  exit 1
fi

CONFIG_DIR="/etc/print-app"
TLS_DIR="$CONFIG_DIR/tls"
SERVICE_NAME="print-app"
ACME_ENV="$CONFIG_DIR/acme.env"

if [ -f "$ACME_ENV" ]; then
  chmod 600 "$ACME_ENV"
  # shellcheck disable=SC1090
  set -a
  . "$ACME_ENV"
  set +a
fi

: "${DOMAIN:?Set DOMAIN=print.example.com (or put it in /etc/print-app/acme.env)}"
: "${ACME_EMAIL:?Set ACME_EMAIL=you@example.com}"
: "${ACME_DNS:?Set ACME_DNS to the acme.sh DNS hook, for example dns_cf}"

if ! id -u printapp >/dev/null 2>&1; then
  echo "The printapp user does not exist. Run sudo ./deploy/install.sh first." >&2
  exit 1
fi
if [ ! -f /etc/systemd/system/${SERVICE_NAME}.service ]; then
  echo "The ${SERVICE_NAME} service is not installed. Run sudo ./deploy/install.sh first." >&2
  exit 1
fi

if command -v getent >/dev/null 2>&1; then
  RESOLVED="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk 'NR == 1 { print $1 }' || true)"
  if [ -n "$RESOLVED" ]; then
    echo "$DOMAIN currently resolves to $RESOLVED"
    case "$RESOLVED" in
      10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*|127.*)
        ;;
      *)
        echo "WARNING: $DOMAIN does not resolve to a private LAN address." >&2
        echo "         For local-only use it should point at the Chromebook's LAN IP (e.g. 192.168.1.50)." >&2
        ;;
    esac
  else
    echo "WARNING: $DOMAIN does not resolve yet. Add the DNS A record before opening the PWA." >&2
  fi
fi

export HOME=/root
ACME_SH="$HOME/.acme.sh/acme.sh"
if [ ! -x "$ACME_SH" ]; then
  echo "Installing acme.sh..."
  curl -fsSL https://get.acme.sh | sh -s "email=$ACME_EMAIL"
fi
if [ ! -x "$ACME_SH" ]; then
  echo "acme.sh installed but $ACME_SH was not found." >&2
  exit 1
fi

"$ACME_SH" --set-default-ca --server letsencrypt

echo "Requesting a certificate for $DOMAIN using DNS hook $ACME_DNS..."
"$ACME_SH" --issue --dns "$ACME_DNS" -d "$DOMAIN"

install -d -m 0750 -o root -g printapp "$CONFIG_DIR"
install -d -m 0750 -o root -g printapp "$TLS_DIR"
chown root:printapp "$CONFIG_DIR"
chmod 0750 "$CONFIG_DIR"
RELOAD_CMD="chown root:printapp '$TLS_DIR/key.pem' '$TLS_DIR/fullchain.pem' && chmod 0640 '$TLS_DIR/key.pem' '$TLS_DIR/fullchain.pem' && systemctl enable $SERVICE_NAME >/dev/null 2>&1 && systemctl restart $SERVICE_NAME"
"$ACME_SH" --install-cert -d "$DOMAIN" \
  --key-file "$TLS_DIR/key.pem" \
  --fullchain-file "$TLS_DIR/fullchain.pem" \
  --reloadcmd "$RELOAD_CMD"

systemctl enable "$SERVICE_NAME" >/dev/null
systemctl restart "$SERVICE_NAME"
echo
echo "Certificate installed. Print app should now be available at:"
echo "  https://$DOMAIN/"
echo
echo "Check status with: sudo systemctl status $SERVICE_NAME"
echo "acme.sh will try to renew the certificate automatically; verify with: sudo $ACME_SH --list"
