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

# Validate SW_PATH starts with /
case "${SW_PATH}" in
  /*) ;;
  *)
    echo "ERROR: SW_PATH must start with '/'. Got: ${SW_PATH}" >&2
    exit 1
    ;;
esac

# Validate REDIRECT_MODE
case "${REDIRECT_MODE}" in
  notice|instant) ;;
  *)
    echo "ERROR: REDIRECT_MODE must be 'notice' or 'instant'. Got: ${REDIRECT_MODE}" >&2
    exit 1
    ;;
esac

# Validate PRESERVE_PATH
case "${PRESERVE_PATH}" in
  true|false) ;;
  *)
    echo "ERROR: PRESERVE_PATH must be 'true' or 'false'. Got: ${PRESERVE_PATH}" >&2
    exit 1
    ;;
esac

# Validate NOTICE_DELAY_SECONDS is a non-negative integer
case "${NOTICE_DELAY_SECONDS}" in
  ''|*[!0-9]*)
    echo "ERROR: NOTICE_DELAY_SECONDS must be a non-negative integer. Got: ${NOTICE_DELAY_SECONDS}" >&2
    exit 1
    ;;
esac

# Normalize: strip trailing slash so concatenation is deterministic
NEW_DOMAIN="${NEW_DOMAIN%/}"
export NEW_DOMAIN

VARS='${NEW_DOMAIN} ${SW_PATH} ${SW_SCOPE} ${REDIRECT_MODE} ${NOTICE_DELAY_SECONDS} ${PRESERVE_PATH} ${NOTICE_TITLE} ${NOTICE_MESSAGE} ${NOTICE_BUTTON_TEXT}'

mkdir -p /etc/nginx/conf.d /usr/share/nginx/html

envsubst "${VARS}" < /etc/sw-buster/nginx.conf.template > /etc/nginx/conf.d/default.conf
envsubst "${VARS}" < /etc/sw-buster/templates/sw.js.template > /usr/share/nginx/html/sw.js
if [ -f /custom/notice.html ]; then
  cp /custom/notice.html /usr/share/nginx/html/index.html
else
  envsubst "${VARS}" < /etc/sw-buster/templates/index.html.template > /usr/share/nginx/html/index.html
fi

exec "$@"
