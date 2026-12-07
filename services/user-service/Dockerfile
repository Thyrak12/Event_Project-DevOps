FROM node:22-bookworm-slim AS base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

FROM base AS build
COPY package.json package-lock.json ./
COPY services/event-service/package.json services/event-service/package.json
COPY services/task-service/package.json services/task-service/package.json
COPY services/notification-service/package.json services/notification-service/package.json
COPY services/user-service/package.json services/user-service/package.json
COPY packages/observability/package.json packages/observability/package.json
COPY packages/platform/package.json packages/platform/package.json
RUN npm ci --workspace @eventops/user-service --include-workspace-root=false
COPY packages/observability/ packages/observability/
RUN npm run build --workspace @eventops/observability
COPY packages/platform/ packages/platform/
RUN npm run build --workspace @eventops/platform
COPY services/user-service/ services/user-service/
RUN npm run build --workspace @eventops/user-service

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/observability/package.json ./packages/observability/package.json
COPY --from=build /app/packages/observability/dist ./packages/observability/dist
COPY --from=build /app/packages/platform/package.json ./packages/platform/package.json
COPY --from=build /app/packages/platform/dist ./packages/platform/dist
COPY --from=build /app/services/user-service/dist ./services/user-service/dist
COPY --from=build /app/services/user-service/prisma ./services/user-service/prisma
COPY --from=build /app/services/user-service/generated ./services/user-service/generated
WORKDIR /app/services/user-service
USER node
EXPOSE 3004
CMD ["sh", "-c", "node /app/node_modules/prisma/build/index.js migrate deploy && exec node dist/server.js"]
