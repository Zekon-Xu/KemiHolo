FROM node:22-alpine

RUN apk add --no-cache openssl

WORKDIR /app

COPY server.mjs ./server.mjs
COPY public ./public

RUN mkdir -p /app/data

ENV NODE_ENV=production \
    ROLE=hub \
    HOST=0.0.0.0 \
    PORT=19541 \
    DATA_DIR=/app/data \
    REMOTE_PIN=123456

EXPOSE 19541

VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-check-certificate -qO- https://127.0.0.1:${PORT}/api/ping >/dev/null 2>&1 || wget -qO- http://127.0.0.1:${PORT}/api/ping >/dev/null 2>&1 || exit 1

CMD ["node", "server.mjs"]
