FROM nginx:1.27-alpine

# gettext provides envsubst (nginx:alpine bundles it, but include explicitly so
# the dependency is recorded.)
RUN apk add --no-cache gettext

# Wipe the default nginx site config; we install our own from a template.
RUN rm -f /etc/nginx/conf.d/default.conf

# Templates and entrypoint
COPY docker/nginx.conf.template /etc/sw-buster/nginx.conf.template
COPY docker/templates/sw.js.template /etc/sw-buster/templates/sw.js.template
COPY docker/templates/index.html.template /etc/sw-buster/templates/index.html.template
COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

ENV SW_PATH=/sw.js \
    SW_SCOPE=/ \
    REDIRECT_MODE=notice \
    NOTICE_DELAY_SECONDS=5 \
    PRESERVE_PATH=true \
    NOTICE_TITLE="This site has moved" \
    NOTICE_MESSAGE="We have moved to a new address. You will be redirected automatically." \
    NOTICE_BUTTON_TEXT="Go now"

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=2s --retries=3 \
  CMD wget -q -O- http://127.0.0.1/healthz >/dev/null || exit 1

ENTRYPOINT ["/entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]
