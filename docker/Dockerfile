# Local development image for the web app. Not used for production (Vercel builds that).
# Build context is the repo root; Dockerfile.dockerignore controls what is sent.
FROM node:22-bookworm-slim

# socat: see entrypoint.sh. ca-certificates: HTTPS calls to Square, OpenAI, etc.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates socat \
  && rm -rf /var/lib/apt/lists/*

ENV NEXT_TELEMETRY_DISABLED=1

WORKDIR /app
RUN chown node:node /app
USER node

# Same install command as CI.
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --legacy-peer-deps --no-audit --no-fund

COPY --chown=node:node . .
# Created here so the named volume mounted over it is owned by `node`.
RUN mkdir -p .next

EXPOSE 3000
ENTRYPOINT ["/bin/sh", "/app/docker/entrypoint.sh"]
CMD ["npm", "run", "dev:webpack"]
