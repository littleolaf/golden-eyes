# 建置黃金眼的 Linux 鏡像。使用鎖定依賴產生 Nuxt 輸出，執行時將 SQLite 資料寫入 /app/data。
FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV NUXT_TELEMETRY_DISABLED=1

# 建置 better-sqlite3 時需要 Python、Make 與 C++ 編譯器，並使用基底鏡像內的 Node 標頭。
ENV npm_package_config_node_gyp_nodedir=/usr/local
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY . .
RUN npm ci --no-audit --no-fund
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    NITRO_HOST=0.0.0.0 \
    NITRO_PORT=3000 \
    DATABASE_PATH=/app/data/golden_eyes.sqlite3

COPY --from=build /app/.output ./.output
RUN install -d -o node -g node /app/data
USER node

# 從正式輸出載入 SQLite，建置時確認該平台的原生模組可用。
RUN node -e '\
  const { createRequire } = require("node:module"); \
  const requireFromApp = createRequire("/app/.output/server/index.mjs"); \
  const Database = requireFromApp("better-sqlite3"); \
  new Database(":memory:").close();'

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(response => process.exit(response.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", ".output/server/index.mjs"]
