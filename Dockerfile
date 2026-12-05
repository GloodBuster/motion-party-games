# syntax=docker/dockerfile:1

FROM node:24-slim AS base
WORKDIR /app

RUN npm install -g pnpm@11.11.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/signaling-server/package.json ./apps/signaling-server/
COPY apps/host-web/package.json ./apps/host-web/
COPY apps/controller-mobile/package.json ./apps/controller-mobile/

RUN pnpm install --frozen-lockfile

COPY packages ./packages
COPY apps ./apps

RUN VITE_HTTPS=false pnpm --filter @motion-party/host-web build && \
    VITE_HTTPS=false CONTROLLER_BASE=/controller/ pnpm --filter @motion-party/controller-mobile build

ENV NODE_ENV=production
ENV PORT=3001
ENV HOST=0.0.0.0

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=3s --start-period=8s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["pnpm", "--filter", "@motion-party/signaling-server", "start"]
