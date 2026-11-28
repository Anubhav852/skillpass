# syntax=docker/dockerfile:1
FROM node:20-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ARG SERVICE
ENV SERVICE=${SERVICE}
COPY . .
RUN --mount=type=cache,target=/root/.npm npm ci
# Dummy URL only so `prisma generate` can read its config at build time; never used to connect.
RUN if [ -f services/${SERVICE}/prisma/schema.prisma ]; then \
      DATABASE_URL="postgresql://build:build@localhost:5432/build" \
      npm exec -w @skillpass/${SERVICE} -- prisma generate; \
    fi
RUN npm run build -w @skillpass/${SERVICE}
# tsc does not copy the generated Prisma client (plain .js files and the engine binary) into dist.
RUN if [ -d services/${SERVICE}/src/generated ]; then \
      rm -rf services/${SERVICE}/dist/generated && \
      cp -r services/${SERVICE}/src/generated services/${SERVICE}/dist/generated; \
    fi
ENV NODE_ENV=production
WORKDIR /app/services/${SERVICE}
CMD ["sh", "-c", "if [ -f prisma/schema.prisma ]; then npx prisma migrate deploy; fi; node dist/index.js"]
