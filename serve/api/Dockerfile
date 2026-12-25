FROM node:22.23-bookworm-slim AS deps
WORKDIR /app
# buildkit 构建网络中 HTTP:80 被 Docker Desktop 内部代理劫持且不可用（HTTP→28.0.0.30:80 失败），
# HTTPS:443 正常；slim 镜像无系统 CA，故 HTTPS 源需在构建期临时关闭证书校验（仅内网镜像源，风险可控）
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    sed -i 's|http://deb.debian.org|https://mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources \
  && apt-get -o Acquire::https::Verify-Peer=false -o Acquire::https::Verify-Host=false update \
  && apt-get -o Acquire::https::Verify-Peer=false -o Acquire::https::Verify-Host=false install -y python3 make g++ ca-certificates
COPY package.json package-lock.json ./
COPY serve/shared/package.json ./serve/shared/
COPY serve/db/package.json ./serve/db/
COPY serve/api/package.json ./serve/api/
COPY serve/realtime/package.json ./serve/realtime/
COPY front/package.json ./front/
COPY client/package.json ./client/
# 可选 npm 镜像源：--build-arg NPM_REGISTRY=https://registry.npmmirror.com（默认空=官方源，CI 行为不变）
ARG NPM_REGISTRY=""
# better-sqlite3 是原生模块：node-gyp 默认从 nodejs.org/download/release 拉
# Node headers，内网/代理环境必 ECONNRESET。官方 node 镜像自带
# /usr/local/include/node，优先本地复用（零联网）；否则退到 npmmirror dist 镜像。
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    --mount=type=cache,target=/root/.cache/node-gyp,sharing=locked \
    if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi \
 && npm ci --ignore-scripts -w @meeting/shared -w @meeting/db -w @meeting/api \
 && if [ -f /usr/local/include/node/node.h ]; then \
      npm_config_nodedir=/usr/local npm rebuild better-sqlite3 --build-from-source; \
    else \
      npm_config_disturl=https://npmmirror.com/mirrors/node/ npm rebuild better-sqlite3 --build-from-source; \
    fi \
 && rm -rf node_modules/better-sqlite3/build/Release/obj node_modules/better-sqlite3/build/Release/obj.target \
            node_modules/better-sqlite3/build/Release/.deps \
            node_modules/better-sqlite3/build/Release/sqlite3.a node_modules/better-sqlite3/build/Release/test_extension.node \
            node_modules/better-sqlite3/build/Release/deps

COPY serve/shared ./serve/shared
COPY serve/db ./serve/db
COPY serve/api ./serve/api
# prune 必须带 -w 限定本镜像需要的 workspace：
#   不加 -w 时 npm 按「整个 monorepo」重建依赖树，会把 realtime 的 mediasoup、front 的
#   vue 等生产依赖一起装进来，并执行它们的安装脚本——mediasoup 的 postinstall 会尝试
#   下载/编译 worker，而本镜像只有 python3（无 pip），直接导致构建失败。
# --ignore-scripts：安装脚本已在 npm ci 阶段显式处理过（better-sqlite3 单独 rebuild），
#   这里只需调整依赖树，不需要再跑任何脚本。
# 另外 lockfile 里部分依赖（zod 等）被嵌在 serve/<ws>/node_modules 而非根目录，
#   只拷根 node_modules 会让镜像启动时 MODULE_NOT_FOUND；先把完整运行时依赖树
#   收进 /runtime，最终阶段整体搬运（见下方 COPY --from=deps /runtime）。
RUN npm run build -w @meeting/shared \
  && npm run build -w @meeting/db \
  && npm run build -w @meeting/api \
  && mkdir -p serve/api/dist/sql \
  && cp -r serve/api/src/sql/. serve/api/dist/sql/ \
  && npm prune --omit=dev --ignore-scripts \
       -w @meeting/shared -w @meeting/db -w @meeting/api --no-audit --no-fund \
  && mkdir -p /runtime/serve \
  && cp -a node_modules /runtime/ \
  && for w in shared db api; do \
       if [ -d "serve/$w/node_modules" ]; then \
         mkdir -p "/runtime/serve/$w" && cp -a "serve/$w/node_modules" "/runtime/serve/$w/"; \
       fi; \
     done

FROM node:22.23-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
# 只搬运行时文件：deps 阶段还含 serve/*/src、tsconfig、构建脚本与 devDeps，
# 整目录 COPY 会把它们全带进最终镜像（ENV NODE_ENV=production 不会删文件）。
COPY --from=deps /app/package.json ./package.json
COPY --from=deps /runtime/node_modules ./node_modules
COPY --from=deps /runtime/serve ./serve
COPY --from=deps /app/serve/shared/package.json ./serve/shared/package.json
COPY --from=deps /app/serve/shared/dist ./serve/shared/dist
COPY --from=deps /app/serve/db/package.json ./serve/db/package.json
COPY --from=deps /app/serve/db/dist ./serve/db/dist
COPY --from=deps /app/serve/api/package.json ./serve/api/package.json
COPY --from=deps /app/serve/api/dist ./serve/api/dist
WORKDIR /app/serve/api
EXPOSE 8080
# exec 让 node 替换 shell 成为 PID1：SIGTERM 直达 node 触发优雅停机，
# 否则 shell 吞掉信号，docker stop 只能等满 stop_grace_period 后 SIGKILL（实测 30s）
CMD ["sh", "-c", "node dist/migrate.js && node dist/seed-admin.js && exec node dist/index.js"]
