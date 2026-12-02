# 建置黃金眼的 Linux 鏡像。啟動時準備 SQLite 掛載目錄，之後以非 root 帳號執行服務。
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

USER root
# 初始化只處理資料目錄和 SQLite 所需的檔案，服務沿用鏡像的啟動入口。
COPY <<'ENTRYPOINT' /usr/local/bin/golden-eyes-start
#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
  exec /usr/local/bin/docker-entrypoint.sh "$@"
fi

database="${DATABASE_PATH:-/app/data/golden_eyes.sqlite3}"
data_dir="$(dirname -- "$database")"
mkdir -p -- "$data_dir"
owner="$(stat -Lc '%u:%g' -- "$data_dir")"
uid="${owner%%:*}"
gid="${owner#*:}"
# 空白掛載目錄通常由 root 建立，使用鏡像的 node 帳號接手。
if [ "$uid" -eq 0 ]; then
  uid="$(id -u node)"
  gid="$(id -g node)"
fi

# 以服務實際身分檢查掛載路徑，兼顧目錄的進入權限。
as_service_user() {
  setpriv --reuid="$uid" --regid="$gid" --clear-groups -- "$@"
}

ensure_writable() {
  target="$1"
  mode=u+rw
  if [ -d "$target" ]; then mode=u+rwx; fi
  if as_service_user test -r "$target" && as_service_user test -w "$target" &&
     { [ ! -d "$target" ] || as_service_user test -x "$target"; }; then
    return
  fi
  if [ -L "$target" ] || ! chown -h -- "$uid:$gid" "$target" || ! chmod -- "$mode" "$target"; then
    printf '黄金眼无法写入 %s，请检查 Docker 项目中的 data 目录映射与读写权限。\n' "$target" >&2
    exit 1
  fi
}

ensure_writable "$data_dir"
for target in "$database" "$database-wal" "$database-shm" "$database-journal" "$data_dir/backups"; do
  if [ -e "$target" ] || [ -L "$target" ]; then ensure_writable "$target"; fi
done

exec setpriv --reuid="$uid" --regid="$gid" --clear-groups -- /usr/local/bin/docker-entrypoint.sh "$@"
ENTRYPOINT

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(response => process.exit(response.ok ? 0 : 1), () => process.exit(1))"]

ENTRYPOINT ["/bin/sh", "/usr/local/bin/golden-eyes-start"]
CMD ["node", ".output/server/index.mjs"]
