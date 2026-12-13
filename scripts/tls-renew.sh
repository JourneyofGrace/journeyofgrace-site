#!/usr/bin/env bash
#
# Let's Encrypt certificate bootstrap + auto-renew for the Journey of Grace
# Docker site.
#
# This runs on the Docker HOST (not in a container) because certbot needs to
# write /etc/letsencrypt (mounted read-only into the nginx container) and
# reload the running container afterwards. See docs/TLS.md for the full setup.
#
# Usage:
#   scripts/tls-renew.sh <hostname> [--bootstrap]
#   scripts/tls-renew.sh                       # renew every certbot lineage
#
# Example:
#   scripts/tls-renew.sh journeyofgrace.church --bootstrap
#   scripts/tls-renew.sh journeyofgrace.church            # renewal run (cron/systemd)
#
# Notes:
#   - Requires: docker compose project already up, certbot available on host
#     (dnf install certbot) or the certbot image pulled.
#   - The nginx container must mount /etc/letsencrypt (see docker-compose.yml).
#   - --bootstrap issues a cert for <hostname> (webroot HTTP-01) if missing.
#   - Without a hostname, every managed certificate is renewed (certbot
#     default: only when < 30 days from expiry), so adding a domain/SAN later
#     needs no systemd edits. nginx is reloaded either way.
set -euo pipefail

HOSTNAME="${1:-}"
BOOTSTRAP="${2:-}"
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WEB_CONTAINER="${WEB_CONTAINER:-journeyofgrace-site}"
CERT_DIR="/etc/letsencrypt/live/${HOSTNAME}"
ACME_ROOT="${ACME_ROOT:-${PROJECT_DIR}/webroot}"
CERTBOT_CMD="${CERTBOT_CMD:-certbot}"

if [[ -z "${HOSTNAME}" && "${BOOTSTRAP}" == "--bootstrap" ]]; then
  echo "usage: scripts/tls-renew.sh <hostname> --bootstrap" >&2
  exit 2
fi

log() { echo "[tls-renew] $*"; }

have_cert() { [[ -n "${HOSTNAME}" && -f "${CERT_DIR}/fullchain.pem" && -f "${CERT_DIR}/privkey.pem" ]]; }

if [[ -n "${HOSTNAME}" ]]; then
  # Try our best to obtain a cert when missing.
  if ! have_cert; then
    log "no certificate present for ${HOSTNAME}"
    if [[ "${BOOTSTRAP}" != "--bootstrap" ]]; then
      log "run with --bootstrap to obtain an initial certificate"
    fi
  fi

  mkdir -p "${ACME_ROOT}/.well-known/acme-challenge"

  if [[ "${BOOTSTRAP}" == "--bootstrap" ]]; then
    log "bootstrapping webroot challenge at ${ACME_ROOT}"
    # Serve the webroot for the ACME challenge on port 80 (nginx already routes
    # /.well-known/acme-challenge/ to /usr/share/nginx/html; if the site is not
    # mounted with this webroot, fall back to certbot's own -w path below).
    if command -v "${CERTBOT_CMD}" >/dev/null 2>&1; then
      "${CERTBOT_CMD}" certonly --webroot \
        -w "${ACME_ROOT}" \
        -d "${HOSTNAME}" \
        --non-interactive --agree-tos --register-unsafely-without-email \
        --keep-until-expiring
    else
      # Fallback: run the official certbot image, sharing the webroot + /etc/letsencrypt.
      docker run --rm \
        -v "${ACME_ROOT}:/webroot" \
        -v /etc/letsencrypt:/etc/letsencrypt \
        certbot/certbot certonly --webroot \
          -w /webroot \
          -d "${HOSTNAME}" \
          --non-interactive --agree-tos --register-unsafely-without-email \
          --keep-until-expiring
    fi
    log "certificate obtained for ${HOSTNAME}"
  fi
fi

# Renewal run: renew every managed lineage (not just the one named above) so a
# domain/SAN change only needs the cert issued once, not a unit-file edit.
mkdir -p "${ACME_ROOT}/.well-known/acme-challenge"
if command -v "${CERTBOT_CMD}" >/dev/null 2>&1; then
  "${CERTBOT_CMD}" renew --webroot -w "${ACME_ROOT}" --quiet || true
else
  docker run --rm \
    -v "${ACME_ROOT}:/webroot" \
    -v /etc/letsencrypt:/etc/letsencrypt \
    certbot/certbot renew --webroot -w /webroot --quiet || true
fi

# Reload nginx so renewed certs are picked up.
log "reloading ${WEB_CONTAINER} to pick up certs"
docker compose -f "${PROJECT_DIR}/docker-compose.yml" exec -T "${WEB_CONTAINER}" nginx -s reload 2>/dev/null \
  || docker kill --signal=HUP "${WEB_CONTAINER}" 2>/dev/null \
  || log "nginx reload skipped (container not running)"

log "done"
