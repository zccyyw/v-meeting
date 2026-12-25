# deps 与 runtime 同用 slim：Dockerfile 自行 apt 安装 python/build 工具，
# 无需 full 镜像（已实测），且少维护一个基础镜像、避开 full tag 的拉取问题
FROM node:22.23-bookworm-slim AS deps
WORKDIR /app
# mediasoup worker 获取策略：
#   默认优先下载官方预编译二进制（秒级；x64/arm64 均有 kernel6 发布产物）；
#   下载/校验失败时自动回退本地 C++ 编译（需 pip 安装 meson/ninja/invoke）。
# 本地编译在 qemu 下耗时数小时且依赖 PyPI，因此默认关闭。需要时显式开启：
#   --build-arg SKIP_WORKER_PREBUILT=true
#   --build-arg PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
# 另：低内核（kernel<6，如 CentOS 7）无对应预编译产物，也会自动回退本地编译。
# 默认官方 PyPI：CI（境外 runner）可直接访问；国内网络按上面方式覆盖。
ARG PIP_INDEX_URL=https://pypi.org/simple
# 默认走 ghfast.top：gh-proxy.com 已实测 403（2026-10）。CI 不受影响——
# workflow 与 pack-docker.mjs 均显式传参覆盖此默认值
ARG GHPROXY=https://ghfast.top
ENV PIP_INDEX_URL=${PIP_INDEX_URL}
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    sed -i 's|http://deb.debian.org|https://mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources \
  && apt-get -o Acquire::https::Verify-Peer=false -o Acquire::https::Verify-Host=false update \
  && apt-get -o Acquire::https::Verify-Peer=false -o Acquire::https::Verify-Host=false install -y --no-install-recommends \
    ca-certificates \
    python3 \
    python3-pip \
    python3-setuptools \
    python3-venv \
    build-essential \
    cmake

# Debian 12 (bookworm) Python 受 PEP 668 externally-managed 限制：
# 系统 python3 禁止裸 pip install，mediasoup postinstall 内的
# `pip install --target ... invoke` 会因此失败。建独立 venv（自带 pip、
# 不受该限制）并让 mediasoup 通过 $PYTHON 使用它。
# 注意：必须显式 -i ${PIP_INDEX_URL}，否则 pip 升级固定走 pypi 官方源，
# 国内服务器从 files.pythonhosted.org 下载 wheel 会读超时；
# 升级失败不中断构建（venv 自带 pip 仍可用于后续安装 invoke）。
RUN --mount=type=cache,target=/root/.cache/pip,sharing=locked \
    python3 -m venv /opt/mediasoup-venv \
  && /opt/mediasoup-venv/bin/python -m pip install --no-input \
       --retries 10 --timeout 120 -i ${PIP_INDEX_URL} --upgrade pip \
  || echo "[warn] pip upgrade failed, keep venv bundled pip"

COPY package.json package-lock.json ./
COPY serve/shared/package.json ./serve/shared/
COPY serve/db/package.json ./serve/db/
COPY serve/api/package.json ./serve/api/
COPY serve/realtime/package.json ./serve/realtime/
COPY front/package.json ./front/
COPY client/package.json ./client/
# 可选 npm 镜像源：--build-arg NPM_REGISTRY=https://registry.npmmirror.com（默认空=官方源，CI 行为不变）
ARG NPM_REGISTRY=""
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi \
 && npm ci --ignore-scripts -w @meeting/shared -w @meeting/db -w @meeting/realtime

# Patch mediasoup's meson wrap files to use gh-proxy mirror, then build worker.
COPY serve/realtime/patch-mediasoup-wrap.cjs ./patch-mediasoup-wrap.cjs
ENV PYTHON=/opt/mediasoup-venv/bin/python
# 默认优先下载官方预编译 worker（秒级，x64/arm64 均有对应二进制）；
# 本地编译在 qemu 下需数小时、且依赖 pip 安装 invoke，仅作为下载失败时的
# 自动回退路径。国内网络无法访问 GitHub Releases 时显式开启本地编译：
#   --build-arg SKIP_WORKER_PREBUILT=true
ARG SKIP_WORKER_PREBUILT=false
# 同 api 镜像：better-sqlite3 的 node-gyp 优先用官方镜像自带的
# /usr/local/include/node，避免联网下载 headers 被 nodejs.org 断流。
RUN --mount=type=cache,target=/root/.cache/node-gyp,sharing=locked \
    node ./patch-mediasoup-wrap.cjs ${GHPROXY} \
  && cd node_modules/mediasoup \
  && if [ "${SKIP_WORKER_PREBUILT}" = "true" ]; then \
       echo "→ local mediasoup-worker build requested"; \
       export MEDIASOUP_SKIP_WORKER_PREBUILT_DOWNLOAD=true; \
     else \
       echo "→ prefer mediasoup-worker prebuilt download"; \
       unset MEDIASOUP_SKIP_WORKER_PREBUILT_DOWNLOAD; \
     fi \
  && node npm-scripts.mjs postinstall \
  && cd /app \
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
COPY serve/realtime ./serve/realtime
# 同 api 镜像：prune 必须带 -w 只保留本镜像需要的 workspace，否则会把 front/api 的
# 生产依赖一起装进来；--ignore-scripts 避免重复触发 mediasoup 的 postinstall
# （worker 已在上一步构建完成，重复执行会重新下载/编译）。
# /runtime 收拢完整运行时依赖树：lockfile 中 ws / zod 等被嵌在 serve/realtime/node_modules，
# 只拷根 node_modules 会导致运行期 MODULE_NOT_FOUND。
RUN npm run build -w @meeting/shared \
  && npm run build -w @meeting/db \
  && npm run build -w @meeting/realtime \
  && npm prune --omit=dev --ignore-scripts \
       -w @meeting/shared -w @meeting/db -w @meeting/realtime --no-audit --no-fund \
  && mkdir -p /runtime/serve \
  && cp -a node_modules /runtime/ \
  && for w in shared db realtime; do \
       if [ -d "serve/$w/node_modules" ]; then \
         mkdir -p "/runtime/serve/$w" && cp -a "serve/$w/node_modules" "/runtime/serve/$w/"; \
       fi; \
     done

FROM node:22.23-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
# 只搬运行时文件：/app 里还有 src、patch 脚本、mediasoup 本地编译工具链
# （/opt/mediasoup-venv 不在 /app，本来也不会被带过来）与 devDependencies。
# node_modules 内包含已编译的 mediasoup-worker，必须整体保留。
COPY --from=deps /app/package.json ./package.json
COPY --from=deps /runtime/node_modules ./node_modules
COPY --from=deps /runtime/serve ./serve
COPY --from=deps /app/serve/shared/package.json ./serve/shared/package.json
COPY --from=deps /app/serve/shared/dist ./serve/shared/dist
COPY --from=deps /app/serve/db/package.json ./serve/db/package.json
COPY --from=deps /app/serve/db/dist ./serve/db/dist
COPY --from=deps /app/serve/realtime/package.json ./serve/realtime/package.json
COPY --from=deps /app/serve/realtime/dist ./serve/realtime/dist
WORKDIR /app/serve/realtime
EXPOSE 8082
EXPOSE 40000-41000/udp
CMD ["node", "dist/index.js"]
