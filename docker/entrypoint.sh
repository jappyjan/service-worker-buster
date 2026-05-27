#!/bin/sh
set -e

# Validate NEW_DOMAIN
if [ -z "${NEW_DOMAIN:-}" ]; then
  echo "ERROR: NEW_DOMAIN environment variable is required." >&2
  exit 1
fi

if ! echo "${NEW_DOMAIN}" | grep -qE '^https?://[^/]+/?$'; then
  echo "ERROR: NEW_DOMAIN must look like 'https://example.com' (with optional trailing slash). Got: ${NEW_DOMAIN}" >&2
  exit 1
fi

# Normalize: strip trailing slash so concatenation is deterministic
NEW_DOMAIN="${NEW_DOMAIN%/}"
export NEW_DOMAIN

VARS='${NEW_DOMAIN} ${SW_PATH} ${SW_SCOPE} ${REDIRECT_MODE} ${NOTICE_DELAY_SECONDS} ${PRESERVE_PATH} ${NOTICE_TITLE} ${NOTICE_MESSAGE} ${NOTICE_BUTTON_TEXT}'

mkdir -p /etc/nginx/conf.d /usr/share/nginx/html

envsubst "${VARS}" < /etc/sw-buster/nginx.conf.template > /etc/nginx/conf.d/default.conf
envsubst "${VARS}" < /etc/sw-buster/templates/sw.js.template > /usr/share/nginx/html/sw.js
envsubst "${VARS}" < /etc/sw-buster/templates/index.html.template > /usr/share/nginx/html/index.html

exec "$@"
