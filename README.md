# Meeting — 浏览器端视频会议系统

一个可内网部署、基于 WebRTC 的视频会议系统。采用 mediasoup SFU 架构，前端为 React 单页应用（PWA 能力已内置、当前默认关闭），支持快速会议、预约会议（含审批流）、等候室、屏幕共享、主持人管控、实时聊天与弹幕等能力，**适配信创国产化环境**（银河麒麟、统信 UOS、中科方德，x86_64 / aarch64 / loongarch64，全离线部署）。

## 技术选型

| 层级 | 技术 | 说明 |
|------|------|------|
| 前端 | React 19 + Vite 8 + TypeScript | Ant Design 6，构建目标 ES2020（兼容国产浏览器老内核）；PWA 能力内置、当前默认关闭（见 `front/vite.config.ts` 的 `[PWA-RESTORE]`） |
| WebRTC 客户端 | mediasoup-client 3.25.3 | 与服务端 SFU 配合，支持 VP8 / H264 |
| 国际化 | i18next + react-i18next | 中英文双语 |
| 信令服务 | Node.js + ws + mediasoup 3.22 | WebSocket 信令 + SFU 媒体转发 |
| API 服务 | Fastify 5 + TypeScript | 账号、会议、令牌、用户管理 |
| 数据库 | SQLite（零依赖）/ MySQL 8 / PostgreSQL 16 | 由 `DB_DRIVER` / `COMPOSE_PROFILES` 决定；不配置时代码层兜底 SQLite，交付模板默认 MySQL |
| 缓存/会话 | Redis 7（默认内存模式，零依赖） | 登录会话、房间瞬时状态 |
| 共享协议 | Zod | 前后端复用的消息校验 |
| 反向代理 | Caddy 2 / Nginx | 生产 HTTPS 终结 |
| 部署 | Docker 镜像（推荐）/ RPM / DEB / 离线 tar 包 | 适配在线与内网无外网环境 |

## 目录结构

```
meeting/
├── front/                 # 前端（Vite + React + antd，PWA 能力内置、默认关闭）
├── serve/
│   ├── api/               # REST API（Fastify）：账号/会议/用户管理/审批
│   ├── realtime/          # WebSocket 信令 + mediasoup SFU
│   ├── shared/            # 前后端共享 Zod 协议、类型、AES 加解密
│   ├── db/                # SQLite / MySQL / PostgreSQL 适配层
│   └── sql/               # 若依（RuoYi）初始 SQL
├── deploy/
│   ├── docker/            # Caddy / Nginx 配置 + 自签证书生成
│   ├── native/            # 离线发布包：install.sh + systemd + gateway + 配置工具
│   └── rpm/               # RPM / DEB 打包（builder 镜像与脚本，两者共用）
├── scripts/               # 打包（pack*）与开发脚本
├── docs/                  # 资料目录（未纳入 git，导航见下方「文档」）
│   ├── install/           # 按部署方式拆分（md + docx，脚本生成）
│   ├── reference/         # 功能说明、需求实现、角色权限、主持人工具
│   ├── design/            # 信创适配、可行性与架构方案
│   ├── dev/               # 变更日志、开发机排查方案
│   ├── guide/             # 用户使用手册（md + docx）
│   ├── tests/             # 测试用例与测试报告
│   ├── customer/          # 客户资料（需求文档、系统说明、竞品对比）
│   ├── word/              # 技术规格 / 需求文档（xlsx、docx）
│   └── 项目修改说明.md     # 每次代码修改的记录（规则见 .cursor/rules）
├── client/                # 预留：未来原生 / 桌面客户端
├── docker-compose.yml     # 统一编排（SQLite/MySQL/PG 由 profiles 切换）
├── Caddyfile              # 生产反向代理配置
├── .env.example           # 本地开发环境变量模板
└── .env.production.example # Docker Compose / 离线镜像部署环境变量模板
```

> 📌 **三份环境模板不可混用**（差异见各文件头部说明）：
> - `.env.example` — 本地开发（无 Docker，`npm run dev`）
> - `.env.production.example` — Docker Compose 在线部署 / Docker 离线镜像部署（会被打包为离线包内的 `env.example`）
> - `deploy/native/conf/env.example` — RPM / DEB / 离线发布包主机部署

> 💡 不做任何配置时数据库走 SQLite、缓存走进程内 Redis（**零依赖**，无需安装 MySQL / Redis）；三份交付模板默认 MySQL + Redis 容器，开箱即用。

## 快速开始（本地开发）

### 前置条件

- Node.js ≥ 20
- 数据库：不配 `DB_DRIVER` 时走 SQLite（零依赖），可选 MySQL 8 / PostgreSQL 16
- Redis：默认内存模式（零依赖），可选 Redis 7
- Chrome / Edge / 奇安信浏览器等 Chromium 内核浏览器

### 步骤

```bash
# 1. 安装依赖（npm workspaces 会一并安装所有子包）
npm install

# 2. 构建共享包（shared / db）
npm run build:shared

# 3. 配置环境变量
cp .env.example .env
#   特别注意 MEDIASOUP_ANNOUNCED_IP：仅本机访问用 127.0.0.1，
#   局域网其他机器访问需改成本机局域网 IP

# 4. 执行数据库迁移（SQLite 无需建库）
npm run migrate

# 5. 写入默认管理员
npm run seed

# 6. 启动三个服务（API / Realtime / 前端）
npm run dev

# 7. 本地开发
# 7.1 启动音视频容器（api / realtime 跑在容器里，前端 vite 宿主机热更新）
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d api realtime
npm run dev:front
或
npm run dev:local
```

浏览器访问 `http://localhost:8081`，默认账号 `admin / 123456`。

> 📌 **代码变更后重新构建容器**（`serve/api`、`serve/realtime` 代码改动必须重建才生效，前端 vite 热更新无需此步）：
>
> ```bash
> docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build api realtime
> ```
>
> 仅改环境变量（如 `MEDIASOUP_ANNOUNCED_IP`）时不用重新构建，recreate 即可：
>
> ```bash
> docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --force-recreate realtime
> ```
>
> ⚠️ realtime **不要**在 Windows 宿主机直跑（`npm run dev:realtime`）：mediasoup-worker 原生进程在 Windows 上会在建房间时崩溃（访问违例），请使用容器或 WSL2。

### 全容器验证或演示
```bash

docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d
# 验证： http://localhost:8088 （admin/123456）

```

> Windows 也可用 `powershell scripts/dev.ps1` 一键启动。

## 打包 Docker 离线包（本地）

> 前提：本机 Docker Desktop / Engine 已启动；构建需联网拉取基础镜像（国内请配置镜像加速）。
> 产物与 CI Release 的 `meeting-docker-<arch>-<版本>.zip` 同构：compose 已剥离 build 段，
> 含 `install.sh` 一键部署入口、`env.example` 与镜像 tar（app + 基础镜像）。

```bash
# 打当前 git tag 版本（未打 tag 回退 latest），产物：dist/meeting-docker-<arch>-<版本>.zip
npm run pack:docker

# 指定版本号 / 目标架构（ARM 需显式指定，Windows 本地默认产出 linux/amd64）
IMAGE_TAG=0.0.33 npm run pack:docker
DOCKER_PLATFORM=linux/arm64 npm run pack:docker

# 只要散装目录（dist/docker/），不打 zip
PACK_ZIP=0 npm run pack:docker
```

- 部署：解压后在目标机 `bash install.sh`（自动加载镜像、生成 .env、`up -d`），详见包内 README.txt；
- 定位：现场紧急修复 / 验证用；**正式发版仍以 CI Release 包为准**（CI 附加 env 模板一致性等门禁检查）。

### 端口说明

| 服务 | 默认端口 | 环境变量 |
|------|---------|---------|
| 前端 (Vite) | 8081 | `FRONT_PORT` |
| API (Fastify) | 8080 | `API_PORT` |
| 信令 (WebSocket) | 8082 | `WS_PORT` |
| 离线网关（RPM/DEB/Native） | 443 | `GATEWAY_PORT`（默认 HTTPS，需证书） |
| mediasoup RTC | 40000-41000/udp | `RTC_MIN_PORT` / `RTC_MAX_PORT` |

> ⚠️ 云平台安全组需**单独放行 UDP 40000-41000 入方向**，否则能进会议但看不到/听不到对方。

> 📌 **已知限制**：音视频转发为单 mediasoup worker（约支撑 50 并发参会者）、realtime 必须单实例部署、录制为客户端 WebM（单文件 ≤1GB，磁盘水位/保留期可配置）等架构边界，详见 `docs/reference/项目功能说明.md` 十六「已知限制与扩容路径」。

## 功能清单

**会议能力**
- 快速会议（即时入会）
- **预约会议（审批流）**：提交申请（时间 / 地点 / 单位数量 / 优先级 高·中·低）→ 授权管理员审批 → 批准后发起会议；快速会议不受此限制
- 加入会议（会议号 / 历史记录），支持会议号邀请链接
- 等候室与批准入会（主持人可动态开关）
- 宫格 / 演讲者布局切换（一屏 3/6/9/12 等分）；演讲者布局的成员列表支持**右侧 / 顶部 / 悬浮**三种形态（房间级，全员跟随）
- **主讲人画面小窗（PIP）**：默认悬浮右下角，可拖动
- **屏幕共享**：共享画面 cover 铺满（无黑边）；共享全屏时本地自动显示占位（避免无限嵌套画面）；主持人共享时若为宫格布局自动切演讲者布局
- **沉浸式界面**：header 与底部操作栏浮化为 overlay，进入会议 5s 后自动隐藏，鼠标移到屏幕顶部/底部唤出、移走 3s 再隐藏
- 自适应布局：底部操作栏窄屏图标模式、头部信息分级收起，适配不同分辨率
- 举手、会议录制（Canvas 合成宫格画面上传）
- 群组管理：一键群组开会、**常用分组置顶**

**音视频**
- 麦克风 / 摄像头开关，**设备切换**（底部按钮 caret 菜单，选中 ✓ 跟随）
- 共享内容声音独立音轨播放/静音
- 说话指示（绿色声波条动画，基于 Web Audio API）
- 静音状态同步
- 默认入会关闭摄像头

**互动**
- 实时群聊（微信式气泡布局）
- 弹幕（**主持人全局开关**：开启后全员聊天消息以弹幕飘过，多轨道防覆盖、悬停暂停）
- 未读消息角标

**主持人管控**
- 主持人工具（分组菜单：会议管控 / 成员权限 / 画面与布局，勾选式）
- 全体静音 / 解除静音、移出成员、锁定会议（加入弹窗即拦截，含兜底提示面板）
- 允许 / 禁止成员共享屏幕、允许 / 禁止成员录制（按钮菜单，禁用时成员端按钮上锁 + 提示）
- 允许成员自我解除静音、允许举手、允许成员切换本地布局（关闭后成员布局浮窗只读）
- 画面轮播（房间级间隔 5/10/20/30/60s）、成员端列表显示、隐藏会议号、等候室
- **偏好持久化**：主持人的开关调整跨会议保持（`host_meeting_prefs`）
- 结束会议

**用户管理与安全合规**
- 管理员后台（RBAC，若依风格：用户 / 部门 / 角色 / 菜单 / 参数 / 公告）
- 用户 CRUD、启用停用、Excel 批量导入导出
- **三员分立**：系统管理员（管用户）、授权管理员（审批）、审计管理员（仅看日志）
- 密码策略（≥10 位、复杂度、15 天过期、首登/弱口令强制改密）、密码 AES-GCM 加密传输
- 登录失败 5 次锁定 1 分钟、操作日志（可按字段查询 / 导出 / 保留期配置）
- 页面空闲超时自动退出（默认 10 分钟，会议中除外）
- 系统在线人数限制（默认 20，仅 sysadmin 隐藏账号可见可配）

**其他**
- 中英文双语、录制列表（PWA 离线缓存能力内置，当前默认关闭）

## 文档

| 文档 | 内容 |
|------|------|
| [本地部署说明（Docker）](docs/install/本地部署说明-docker.md) | 容器化部署：构建产物、首次安装、升级、故障排查 |
| [本地部署说明（主机包）](docs/install/本地部署说明-native.md) | RPM / DEB / 离线 zip：systemd 单元、`configure.mjs` |
| [项目功能说明](docs/reference/项目功能说明.md) | 功能模块详解 + 十六「已知限制与扩容路径」 |
| [需求实现说明](docs/reference/需求实现说明.md) | 需求实现现状 + 改造设计 |
| [角色权限划分](docs/reference/角色权限划分.md) | 三员分立与 RBAC 口径 |
| [主持人工具功能清单](docs/reference/主持人工具功能清单.md) | 会中管控项一览 |
| [信创适配方案](docs/design/信创适配方案.md) | 信创环境（麒麟 / UOS / 方德）适配方案 |
| [用户使用手册](docs/guide/用户使用手册.md) | 面向最终用户 |
| [变更日志](docs/dev/变更日志.md) | 版本变更记录（含架构评审条目） |
| [项目修改说明](docs/项目修改说明.md) | 每次代码修改的改动记录 |
| `docs/tests/` | 功能测试用例 / 报告、稳定性用例、黑盒测试报告 |
| `docs/customer/` | 客户提供的资料（需求、系统说明、竞品对比） |
| `docs/word/` | 技术规格与需求文档（xlsx / docx，可交付） |

> 注：`docs/` 为本地资料目录，未纳入 git（见 `.gitignore`）；克隆仓库后只有代码与部署脚本，文档需随交付包分发。

## 生产部署

**推荐顺序**：Docker 镜像 → RPM / DEB 包 → 离线 tar 包，详见[本地部署说明（Docker）](docs/install/本地部署说明-docker.md) 与[主机包部署说明](docs/install/本地部署说明-native.md)。

| 方式 | 适用 | 首次安装 | 升级 |
|------|------|---------|------|
| **Docker 镜像** ⭐ | 有 Docker（x64/aarch64） | `bash load-images.sh` → 配 `.env` → `docker-compose up -d` | 加载新镜像 → `docker-compose up -d` |
| **RPM 包** | 银河麒麟 / 中科方德 / openEuler | `rpm -ivh meeting-*.rpm` → `configure.mjs` → `systemctl enable --now ...` | `rpm -Uvh` → 重启服务 |
| **DEB 包** | 统信 UOS / 方德 DEB 系 / Debian | `dpkg -i meeting-*.deb` → 同上 | `dpkg -i` → 重启服务 |
| **离线 zip 包** | 无 Docker 的通用 Linux | `unzip` → `sudo ./install.sh` | 解压新包 → `sudo ./install.sh` |

> 使用 compose 源码编排（非离线镜像）时，代码变更后需重新构建镜像：`docker-compose up -d --build`。

> 升级通用原则：先备份（数据库 + `.env`）；配置与数据目录自动保留；服务启动时**自动执行数据库迁移**；升级后按文档检查清单验收。

快速启动（Docker Compose；`.env.production.example` 已给出可用的默认值，含 MySQL / Redis / Caddy）：

```bash
cp .env.production.example .env
# 编辑 .env，至少改 MEDIASOUP_ANNOUNCED_IP 为服务器 IP
docker-compose up -d --build
# 访问 https://localhost
```

> 📌 `docker-compose.yml` 使用 `profiles` 与 `depends_on.required: false`，需要 **Docker Compose v2.20+**；麒麟 V10 SP1 等自带旧版 Docker 的环境，请使用离线包附带的 compose v2 二进制或改用 RPM / DEB 包。

## 打包与构建

项目支持 5 种打包方式，统一由 **GitHub Actions** 构建（推送 `v*` tag 后自动并行构建 x64 与 arm64，各使用同架构原生 runner，约 30 分钟产出全部产物）。

| # | 方式 | 本地命令 | 产物 | 适用 |
|---|------|---------|------|------|
| 1 | 源码打包 | `npm run pack` | `dist/` | 编译产物归档 |
| 2 | Docker 离线包 ⭐ | `npm run pack:docker` | `.tar` 镜像 + compose | 有 Docker 的目标环境 |
| 3 | Native 离线包 | `npm run pack:native` | `.zip` | 无 Docker，unzip 解压安装 |
| 4 | RPM 包 | `npm run pack:rpm` | `.rpm` | 银河麒麟 / 中科方德 / openEuler |
| 5 | DEB 包 | （由 RPM 转换，CI 自动生成） | `.deb` | 统信 UOS / 方德 DEB 系 / Debian |

### 触发构建

```bash
# Tag 触发（推荐）：自动构建两种架构的全部产物
git tag v0.0.9 && git push origin v0.0.9
```

或 GitHub → **Actions → Build Packages → Run workflow**（可选 `build_type` 与 `target_arch`）。

### 下载与安装

构建完成后产物可从两处下载：

1. **GitHub Releases**（推荐，tag 触发的构建自动发布）：仓库 **Releases** 页，rpm/deb 为可直接安装的原始包，Docker/Native/源码为完整 zip 交付包
2. **Actions → 运行详情 → Artifacts**（手动触发仅有此方式）：

| 构建方式 | Artifact 名称 |
|---------|--------------|
| 源码打包 | `meeting-pack-{version}-{release}` |
| Docker 离线包 | `meeting-docker-{arch}-{version}-{release}` |
| Native 离线包 | `meeting-native-{arch}-{version}-{release}` |
| RPM 包 | `meeting-rpm-{arch}-{version}-{release}` |
| DEB 包 | `meeting-deb-{arch}-{version}-{release}` |

```bash
# ── RPM（麒麟 / 方德 / openEuler）──
sudo rpm -ivh meeting-*.x86_64.rpm          # arm64 用 aarch64.rpm
sudo systemctl enable --now meeting-api meeting-realtime meeting-gateway

# ── DEB（UOS / 方德 DEB 系）──
sudo dpkg -i meeting-*.deb
sudo systemctl enable --now meeting-api meeting-realtime meeting-gateway

# ── Native 离线包 ──
unzip meeting-native-*.zip && cd meeting-native-*/ && sudo ./install.sh

# ── Docker 离线包 ──
bash load-images.sh && cp .env.example .env && vi .env && docker-compose up -d

# ── 配置（RPM/DEB/Native 通用）──
sudo /opt/meeting/runtime/bin/node /opt/meeting/bin/configure.mjs

# 验证
curl -k https://127.0.0.1/api/healthz
```

> **注意**：安装包架构必须与目标服务器 CPU 架构一致（x64 → 海光/兆芯，arm64 → 鲲鹏/飞腾）。

## 信创适配

已适配国产服务器与客户端环境，详见[信创适配方案](docs/design/信创适配方案.md)：

- **服务器**：银河麒麟 V10（SP1 起）、中科方德 —— x86_64 / aarch64 / loongarch64（龙芯排第三优先级）
- **客户端**：奇安信浏览器（涉密版）、UOS 浏览器等 Chromium 内核浏览器（前端构建目标 ES2020）
- **离线**：全自包含交付（内嵌 Node.js、前端静态资源、证书工具纯 JS 实现，不依赖外网）
- **服务单元**：兼容 systemd 219（麒麟 V10 SP1），日志写入 `/opt/meeting/logs/*.log`
- **安全**：支持 CA 签发证书（`gen-cert.mjs --ca <IP>`），适配涉密浏览器信任策略

## 默认账号

执行 `npm run seed` 后创建（seed 幂等，可重复执行）：

| 用户名 | 密码 | 昵称 | 角色 | 说明 |
|--------|------|------|------|------|
| `admin` | `123456` | 管理员 | 系统管理员 (role_id=1) | 拥有所有权限（原超级管理员与系统管理员已合并） |
| `sysadmin` | `Sysadmin@123` | 系统维护 | 系统管理员 (role_id=1) | **隐藏账号**：管理系统专属配置（如合同授权在线人数上限），登录豁免在线人数统计，用户列表不展示 |
| `authadmin` | `Admin@123` | 授权管理员 | 授权管理员 (role_id=4) | 三员之一，会议 / 用户审批 |
| `auditadmin` | `Admin@123` | 审计管理员 | 审计管理员 (role_id=5) | 三员之一，仅查看操作日志 |
| `meeting` | `Admin@123` | 普通用户 | 普通用户 (role_id=2) | 仅会议功能 |

> ⚠️ 生产环境部署后请立即修改所有默认密码。三员分立：授权管理员审批但不能直接操作用户；审计管理员仅查看日志。
> 💡 生产交付包**不再创建** `test1-test5` 测试账号；本地开发需要时可设 `SEED_TEST_USERS=1` 后执行 seed。
> 💡 原 `system` 隐藏用户已移除（其系统配置管理职责由 `sysadmin` 承担）。
