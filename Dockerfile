FROM node:24-bookworm-slim

WORKDIR /app
COPY . .
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg gosu \
    && rm -rf /var/lib/apt/lists/* \
    && npm ci --no-audit --no-fund \
    && mkdir /data && chown node:node /data

ENV NODE_ENV=production \
    SONICFORGE_HOSTED=1 \
    SONICFORGE_PATCHES=/data/patches \
    SONICFORGE_EXPORTS=/data/exports \
    PORT=3000
EXPOSE 3000
ENTRYPOINT ["/bin/sh", "-c", "chown node:node /data && exec gosu node \"$@\"", "sonicforge"]
CMD ["node", "--import", "tsx", "server/index.ts"]
