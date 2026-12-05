# ターゲットCPU上でRUNを実行しないため、QEMU無しでamd64/arm64をビルドできる
FROM --platform=$BUILDPLATFORM oven/bun:1-alpine AS deps
WORKDIR /app
COPY package.json bun.lock ./
# 依存は純JSのためビルド側のCPUで解決してよい
RUN bun install --frozen-lockfile --production && mkdir -p /out/data

FROM oven/bun:1-alpine
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps --chown=1000:1000 /out/data ./data
COPY . .
ENV NODE_ENV=production
EXPOSE 3000
CMD ["bun", "docker-entrypoint.js"]
