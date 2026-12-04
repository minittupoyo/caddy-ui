# ターゲットCPU上でRUNを実行しないため、QEMU無しでamd64/arm64/arm-v7をビルドできる
FROM --platform=$BUILDPLATFORM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# 依存は純JSのためビルド側のCPUで解決してよい
RUN npm ci --omit=dev && npm cache clean --force && mkdir -p /out/data

FROM node:22-alpine
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps --chown=1000:1000 /out/data ./data
COPY . .
ENV NODE_ENV=production
EXPOSE 3000
CMD ["node", "docker-entrypoint.js"]
