<div align="center">

# shipin

**从资源站找剧、追更、下载，到整理媒体并交给 Emby 播放。**

用 Go 编写的自托管影视下载管理服务：一个二进制、一个 Web 管理台，从片源到入库一条龙。

[![Go 1.25+](https://img.shields.io/badge/Go-1.25%2B-00ADD8?logo=go&logoColor=white)](go.mod)
[![Latest release](https://img.shields.io/github/v/release/lonnnnnng/shipin?label=release)](https://github.com/lonnnnnng/shipin/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Linux%20amd64%20%7C%20arm64-0b7285)](#linux-正式版)
[![Self-hosted](https://img.shields.io/badge/deploy-self--hosted-187a59)](#项目速览)

[下载最新版](https://github.com/lonnnnnng/shipin/releases/latest) · [Linux 部署](docs/linux-deployment.md) · [服务与升级](docs/service-management.md) · [发版流程](docs/release.md) · [反馈问题](https://github.com/lonnnnnng/shipin/issues)

</div>

> **安全提示**　管理台没有登录，也没有访问令牌，只适合可信局域网。默认只监听 `127.0.0.1:4444`，不要把管理端口直接暴露到公网。

---

## 目录

- [项目速览](#项目速览)
- [主要能力](#主要能力)
- [架构与流程](#架构与流程)
- [快速开始](#快速开始)
- [使用流程](#使用流程)
- [配置参考](#配置参考)
- [数据与媒体目录](#数据与媒体目录)
- [Emby 入库](#emby-入库)
- [HTTP API 摘要](#http-api-摘要)
- [运行机制与边界](#运行机制与边界)
- [在线更新](#在线更新)
- [常见问题](#常见问题)
- [从旧版升级](#从旧版升级)
- [开发与发布](#开发与发布)
- [文档](#文档)

## 项目速览

| | |
| --- | --- |
| **定位** | 找剧 → 追更 → 下载 → 整理 → Emby 入库 |
| **形态** | 单个 Go 二进制，内嵌 Web 管理台，无 Node.js 运行时依赖 |
| **运行环境** | Linux `amd64`/`arm64` 正式版；macOS 可从源码构建 |
| **外部依赖** | `ffmpeg`、`ffprobe`（下载必填）；Emby（可选，用于刮削和入库确认） |
| **存储** | `data/` 下的 JSON 状态文件，无数据库 |
| **默认地址** | `http://127.0.0.1:4444`（只接受 `localhost` 或 IP 作为 Host） |
| **鉴权** | 无内置登录；请用局域网隔离或反向代理保护 |
| **核心协议** | HLS VOD（AES-128 / BYTERANGE / fMP4），MP4 输出不做转码 |

## 主要能力

| 模块 | 能做什么 | 关键行为 |
| --- | --- | --- |
| **站源聚合** | 加载站源清单、检测连通性、可搜索性和可下载性、启用/停用、选择默认源 | 检测并行 6 路、单源超时 60 秒；可搜索性检测关键字为“斗破苍穹”，并请求首个片源的 M3U8 判定可下载性；只有三项全部通过才视为可用站源；每张卡片显示真实 API 地址、分步进度、结果与检测时间，可查看检测请求入参/出参；可用站源按延迟排序 |
| **搜索与详情** | 全源搜索、线路/分集选择、影片与剧集详情 | 全源搜索用 SSE 渐进返回，每个站源的结果先到先显示 |
| **自动追更** | 保存追更快照，按 `checkMinutes` 检查新集 | 可只记录更新，也可自动加入下载队列 |
| **HLS 下载** | 解析 VOD 播放列表，多线程拉取分片后封装 | AES-128、BYTERANGE、fMP4 初始化分片；不做转码 |
| **下载队列** | 并发下载、进度/速度、暂停、继续、取消、重试、换线路、改季号 | 每项显示下载源，补集任务另显示补集源；按任务批量暂停/继续/删除；支持等待磁盘空间 |
| **跨站补集** | 主站失败后按配置顺序尝试其他启用站源 | 默认自动按资源站列表顺序；可在设置中手动勾选并调整优先级，资源站页显示补集序号，任务显示补集源与已尝试站源 |
| **媒体整理** | FFprobe 校验 MP4，按媒体类型归档，生成 NFO | 稳定目录名与文件名校验；不覆盖无凭据的已有文件 |
| **Emby 入库** | 请求 Emby 扫描，回查 Emby 是否识别为本地 MP4 | `waiting` / `confirmed` / `error` 三种入库状态 |
| **运行保障** | 单实例锁、事务写入与备份、临时文件清理、在线更新 | SHA-256 校验、健康检查、失败回滚 |

- **桌面端与移动端**都有可用的管理台：首页片单、资源站、详情弹窗、下载队列、追更、设置。队列采用“片单 + 工作队列”布局，窄屏自动变单列。
- **浏览器预览**：详情页的 HLS 预览由浏览器直连站源，受站源跨域策略和客户端网络影响；服务端不转发预览流，也不提供转码。
- **下载后的播放**：优先在 Emby 里看；已完成的本地 MP4 也可经 `/api/jobs/{id}/media`（支持 Range）由浏览器播放。

## 架构与流程

```mermaid
flowchart LR
    A["站源清单"] --> B["站源检测"]
    B --> C["搜索 / 详情"]
    C -->|"手动选片"| D["下载队列"]
    C -->|"加入追更"| E["追更定时检查"]
    E -->|"发现新集"| D
    D --> F["HLS 分片 / .moviehub 暂存"]
    F --> G["FFmpeg 无损封装"]
    G --> H["FFprobe 校验"]
    H --> I["MP4 + NFO / 收据"]
    I --> J["Emby 扫描 / 入库确认"]
```

- 后台每秒调度下载，按 `checkMinutes` 检查追更，同步 Emby 并确认入库；每分钟清理已完成任务的临时目录。
- 资源站提供目录、线路和播放列表；下载和归档都在本机完成。
- `data/` 与媒体目录分别备份。程序更新不替代数据备份。
- 服务只有一个进程实例，用 `data/service.lock` 锁住数据目录。

### 源码结构

```text
cmd/shipin/main.go       程序入口：参数、HTTP 监听、优雅退出
internal/hub/            调度、HTTP API、站源、HLS 下载、NFO、Emby 状态、状态存储
internal/hub/web/        内嵌管理台（原生 JS/CSS + hls.js 预览）
internal/diskspace/      跨平台磁盘空间检查
internal/embycheck/      Emby 查询与入库确认
scripts/                 构建、运行、systemd 渲染、服务管理、在线更新
deploy/systemd/          systemd 模板
docs/                    部署、服务管理、发版流程、界面说明、版本记录
.github/workflows/       GitHub Actions 发版流水线
```

## 快速开始

### Linux 正式版

支持 Linux `amd64`、`arm64`。服务器需预先安装 `ffmpeg` 和 `ffprobe`；systemd 不是手动启动的必要条件。以下命令在一个空目录中执行：

```bash
mkdir shipin-quickstart
cd shipin-quickstart
set -euo pipefail

version=v0.7.5
case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo "不支持的 CPU 架构"; exit 1 ;;
esac

release_url="https://github.com/lonnnnnng/shipin/releases/download/$version"
curl --fail --location "$release_url/shipin-linux-$arch" -o shipin
curl --fail --location "$release_url/SHA256SUMS" -o SHA256SUMS
awk -v asset="shipin-linux-$arch" '
  $2 == asset {
    count++
    if (count > 1 || length($1) != 64 || $1 ~ /[^[:xdigit:]]/) exit 1
    print $1 "  shipin"
  }
  END { if (count != 1) exit 1 }
' SHA256SUMS | sha256sum --check --strict -
chmod 0755 shipin
mkdir -p data media
./shipin --listen 127.0.0.1:4444 --data-dir ./data --media-dir ./media
```

打开 `http://127.0.0.1:4444/`。

- 其他设备要访问时，把 `--listen` 改成服务器的局域网 IP，例如 `192.168.1.2:4444`，并用 `http://192.168.1.2:4444/` 访问。服务只接受 `localhost` 或 IP 字面量作为 Host，**用主机名访问会被 403 拒绝**。
- 运行用户必须能读写数据目录和媒体目录。
- 未另行设置 `movieDir` 时，电影目录默认是 `mediaDir` 同级的 `movies`（例如 `./media` 对应 `./movies`）；可在管理台的“设置”里修改。
- systemd 用户服务安装、权限和开机启动见 [Linux 部署](docs/linux-deployment.md)。

### 从源码运行

需要 Go 1.25+。前端通过 `go:embed` 打进程序，运行不需要 Node.js，也不需要单独构建网页。

```bash
git clone https://github.com/lonnnnnng/shipin.git
cd shipin
go build -trimpath -o ./bin/shipin ./cmd/shipin
./bin/shipin --listen 127.0.0.1:4444 --data-dir ./data --media-dir ./media
```

macOS 上用 `./scripts/build.sh` 构建到 `./bin/shipin`，用 `./scripts/run.sh` 启动即可。

### 安装后检查清单

- [ ] `curl http://127.0.0.1:4444/healthz` 返回 `{"status":"ok","version":"…"}`。
- [ ] 管理台“设置”里 `ffmpeg`、`ffprobe` 显示可用（也可 `ffmpeg -version` 检查）。
- [ ] `mediaDir`、`movieDir` 可写，且 Emby 能读到同一个路径。
- [ ] 在“资源站”完成检测，至少一个站源已启用并设为默认。

## 使用流程

1. 打开“资源站”，刷新清单，执行检测，按需启用站源或设为默认源。
2. 在首页搜索并打开详情，确认线路、季号、分集和媒体类型（电影/剧集，默认自动判断）。
3. 在下载队列查看进度；需要时暂停、取消、重试、换线路，或调整尚未开始的任务的线路/分集/季号。
4. 在 Emby 建好媒体库：剧集库指向 `mediaDir`，电影库指向 `movieDir`（只下剧集可只建剧集库）。
5. 在 shipin 的“设置”里填 Emby 地址和 API Key，并启用 Emby；等待自动扫描后在队列里查看入库识别结果。

> Emby 必须能遍历媒体目录并读取 MP4、NFO（图片来自 Emby 刮削）。容器部署时，两边需要挂载同一批媒体文件。`/Library/Refresh` 成功只表示 Emby 接受了刷新，最终以入库确认状态为准。

## 配置参考

### 命令行参数

| 参数 | 默认值 | 用途 |
| --- | --- | --- |
| `--listen` | `127.0.0.1:4444` | HTTP 监听地址 |
| `--data-dir` | `./data` | 状态文件目录，建议使用固定绝对路径 |
| `--media-dir` | `./media` | 首次启动的媒体目录；已有设置以 `settings.json` 为准 |

`--data-dir` 内保存的 `settings.json` 优先于命令行传入的初始值。`--help` 查看用法。

### 管理台设置

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `mediaDir` | `--media-dir` | 剧集根目录（保存为绝对路径） |
| `movieDir` | `mediaDir` 同级 `movies` | 电影根目录；不能等于或位于 `mediaDir` 内 |
| `ffmpeg` / `ffprobe` | `ffmpeg` / `ffprobe` | 可执行文件路径，需能被运行用户找到 |
| `workers` | `2` | 同时下载的任务数，1–6 |
| `threads` | `8` | 每个任务的分片并发线程数，1–32 |
| `maxAttempts` | `3` | 单任务最大下载尝试次数，1–10 |
| `checkMinutes` | `30` | 追更检查间隔（分钟），1–1440 |
| `embyUrl` | 空 | Emby 服务地址，只接受 `http`/`https` 的裸地址，不能带账号、查询串或片段 |
| `embyKey` | 空 | Emby API Key；保存后 `/api/state` 只返回“是否已设置”，不回显 |
| `embyEnabled` | `false` | 启用 Emby 扫描和入库确认（须同时配置 URL 和 Key） |
| `sourceUrl` | 内置常量 | 站源清单 JSON 地址，可改为其他 HTTP/HTTPS 地址（不能带账号）；留空保存恢复默认 GitHub raw 经加速地址 |
| `fallbackSources` | `null` | 跨站补集站点 ID 的有序列表。`null` 自动使用全部已启用站源（按资源站列表顺序）；`[]` 明确不跨站；在“设置 → 跨站补集”可勾选站点并用上移/下移调整优先级 |

下载并发、分片线程、重试次数、追更间隔、FFmpeg/FFprobe 路径、资源站上游地址、跨站补集顺序及 Emby 连接参数都在管理台“设置”中修改。

常用 `settings.json` 字段示例（实际写入由管理台完成）：

```json
{
  "mediaDir": "/mnt/media/tv/shipin",
  "movieDir": "/mnt/media/movies",
  "workers": 2,
  "threads": 8,
  "maxAttempts": 3,
  "checkMinutes": 30,
  "sourceUrl": "https://gh-proxy.com/https://raw.githubusercontent.com/lonnnnnng/resources/main/dist/video/lite.json",
  "fallbackSources": null,
  "embyUrl": "http://192.168.1.2:8096",
  "embyEnabled": true
}
```

## 数据与媒体目录

新部署的平铺布局示例（`shipin-service.sh`、`shipin-update.py` 来自仓库 `scripts/`，两份脚本要放在一起）：

```text
shipin/
├── shipin
├── shipin-service.sh
├── shipin-update.py
├── data/
│   ├── settings.json        # 设置
│   ├── sources.json         # 站源
│   ├── follows.json         # 追更快照
│   ├── jobs.json            # 下载任务与入库状态
│   ├── emby.json            # Emby 扫描状态
│   ├── transaction.json     # 仅在写入事务中短暂存在
│   ├── service.lock         # 单实例锁
│   └── web-update.json      # 在线更新的运行记录
├── media/                   # 剧集（--media-dir）
├── movies/                  # 电影（默认 movieDir，与 media 同级）
└── ...
```

- 五个主状态文件每次修改都会有 `.bak` 备份，并通过 `transaction.json` 提交；异常中断后启动时自动恢复。`data/service.lock` 防止同一数据目录被第二个进程打开。旧版单文件 `state.json` 会在启动时迁移。
- `data/` 和媒体目录是实际数据，请独立备份。程序升级不替代数据备份。
- 批量删除任务默认保留媒体文件；勾选“删除文件”前请核对确认框中的任务清单，它只删除该任务自己的 MP4、NFO、收据和暂存目录。
- `data/` 下的状态文件权限为 `0600`，里面可能有 Emby API Key，请不要公开备份。

### 媒体路径与命名

```text
<mediaDir>/<剧名> [<16位标识>]/
├── tvshow.nfo
└── Season 01/
    ├── <剧名> S01E01 [<分集key>].mp4
    └── <剧名> S01E01 [<分集key>].nfo

<movieDir>/<片名> (<年份>) [<16位标识>]/
├── <片名> (<年份>).mp4
└── movie.nfo
```

- `<16位标识>` 是 `sha256(sourceId + ":" + videoId)` 前 8 字节的十六进制，不依赖片名，避免同名冲突。
- 文件名会去除 Unicode 格式字符（如零宽字符）、控制字符和 `/\:*?"<>|`，最长 70 个字符；空名称回退为“未命名”。年份为空时路径和文件名不带 `(<年份>)`。
- 下载暂存在 `<mediaDir>/.moviehub/<jobId>/` 下的独立子目录；完成后会核对收据并清理。每个 MP4 旁的 `.moviehub.json` 是归属收据，也存在旧名 `.moviehub/` 与 `.moviehub.json` 的兼容路径。
- 目标已存在且没有匹配的收据或校验不一致时，程序不会覆盖文件。

### NFO 与 Emby 刮削

- `movie.nfo` 只写 `<title>` 和 `<year>`，**不写 `<plot>`**。
- 分集 `.nfo` 写 `episodedetails`：剧名、季号和集号，**不写站源分集标题和 `<plot>`**；剧集根 `tvshow.nfo` 只写剧名、年份，**不写 `<plot>`**。
- v0.6.3 起不再由 shipin 下载海报，也不把站源的低质量简介写进电影 NFO；v0.6.4 起剧集 NFO 也不再写站源 plot 与占位分集标题。海报、背景、简介、分集标题、演员等交给 Emby 的在线元数据刮削。
- 无匹配、无中文资料或字段缺失时 Emby 可能没有可刮的数据，这时才需要人工补全。

## Emby 入库

1. 在 Emby 添加媒体库：**剧集**库指向 `mediaDir`，**电影**库指向 `movieDir`；两边都要能遍历到 shipin 写出的文件。
2. 在 shipin 设置里填 `embyUrl` 和 `embyKey`（Emby 控制台 → API 密钥），打开 `embyEnabled`。
3. 任务完成后，shipin 会请求 `POST {embyUrl}/Library/Refresh`（请求头 `X-Emby-Token`），再回查 Emby 的 `Episode`/`Movie` 条目。

| 状态 | 含义 |
| --- | --- |
| `waiting` | 尚未在 Emby 找到本地文件；按 5 秒 → 30 秒 → 1 分钟 → 5 分钟退避重试 |
| `confirmed` | 找到恰好一条匹配条目，且 `MediaSources[].Protocol` 为本地 `File`、路径是本任务的 `.mp4` |
| `error` | 本地文件不存在、只有旧 `STRM`、匹配到重复条目，或等待超过 10 分钟仍未发现 |

修改 Emby 地址、API Key 或启用状态会清空各任务的入库状态并重新扫描。`embyMedia.confirmed` 只表示“在 Emby 找到了条目”，**不保证所有元数据字段都非空**。

手动触发一次扫描：`curl -X POST http://127.0.0.1:4444/api/emby/scan`。

## HTTP API 摘要

管理台调用的就是这些接口；默认地址 `http://127.0.0.1:4444`。除 `GET /healthz` 外，`{id}` 为站源、追更或任务 ID。

| 方法与路径 | 作用 |
| --- | --- |
| `GET /healthz` | `{"status":"ok","version":"..."}` |
| `GET /api/state`, `POST /api/settings` | 读取界面状态 / 修改设置 |
| `POST /api/sources/refresh`, `POST /api/sources/check`, `GET /api/sources/check/stream` | 刷新站源清单 / 检测 / SSE 检测进度 |
| `POST /api/sources/{id}`, `POST /api/sources/{id}/default` | 启用或停用 / 设为默认源 |
| `GET /api/home`, `GET /api/search`, `GET /api/search/stream`, `GET /api/detail` | 首页、全源搜索（SSE）、详情与分集 |
| `POST /api/jobs`, `POST /api/jobs/batch`, `POST /api/jobs/cleanup` | 新建任务 / 批量动作 / 清理已完成任务 |
| `POST /api/jobs/{id}/{action}`, `GET /api/jobs/{id}/media` | 暂停、恢复、重试、换线路等 / 带 Range 的 MP4 读取 |
| `POST /api/follows`, `POST /api/follows/check`, `POST /api/follows/{id}/{action}` | 添加追更 / 立即检查 / 开关或删除 |
| `POST /api/emby/scan` | 手动请求一次 Emby 扫描（202） |
| `GET /api/update`, `POST /api/update/check`, `POST /api/update/apply` | 当前版本、检查更新、应用更新 |

- POST 必须带 `Content-Type: application/json`，请求体不超过 1 MiB；未知字段会返回 400。
- API 检查 `Host` 只能是 `localhost` 或 IP 字面量；带 `Origin` 时只允许同源。没有 cookie/令牌登录。
- 错误返回 JSON `{"error":"..."}`（部分入口为文本）。`GET /api/state` 会隐藏 API Key、站源请求头和临时分集 URL。
- 响应带 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、CSP 等安全头；不建议用它们替代反向代理的鉴权。

## 运行机制与边界

### 状态与调度

- **下载状态**：`queued → downloading → completed`；另有 `paused`、`failed`、`canceled`。失败重试次数由 `maxAttempts` 控制，下次重试为 `attempts² × 30 秒`；磁盘空间不足时等待 30 秒重试且不计尝试次数。服务重启时，进行中的任务回到 `queued` 并重新解析资源。
- **追更**：首次加入追更会把当时的分集快照记为 `known`；之后发现新分集会计入 `newCount`，开自动下载则自动加入队列，也可仅在页面查看。
- **磁盘**：下载前和封装过程中检查可用空间，空间不足会进入等待而不是把磁盘写满。
- **状态文件**：写入使用 `transaction.json` 提交并保留 `.bak`；`data/service.lock` 是单实例锁。`web-update.json` 只记录在线更新。
- **清理**：完成任务的 `.moviehub/<jobId>` 暂存目录会在核对 MP4 大小/哈希和收据后删除；删除任务时默认保留媒体文件，勾选“删除文件”才会清理本任务产物。

### 技术边界与已知限制

- **管理台无鉴权、无内置 TLS**：只监听回环地址，或仅在可信局域网内以防火墙保护；对外请自行加反向代理鉴权。
- **HLS 只支持 VOD**：必须有 `#EXT-X-ENDLIST`；支持 `EXT-X-KEY` 的 `AES-128`、`EXT-X-BYTERANGE` 和单个 `EXT-X-MAP` 初始化分片；**不支持独立音轨的 HLS、直播和低延迟分片**。必须存在视频轨且 FFprobe 校验时长大于 0。
- **不转码**：FFmpeg 只 `-c copy` 封装；能否直接播放取决于源编码和设备/Emby 的解码能力。
- **不抓字幕**：程序不下载或生成字幕；需在 Emby 或播放端自行处理。
- **刮削依赖 Emby**：shipin 不调用 TMDb/豆瓣；Emby 匹配不到或没有中文资料时字段会为空，需要手动识别/补全。
- **自动更新仅限 Linux + systemd 管理**：其他安装方式按“服务与升级”手动替换；更新并不帮你改配置。
- **单机单实例**：JSON 持久化只面向个人/家庭局域网，不支持多实例共享同一数据目录或横向扩展。

### 出站与输入约束

- 站源请求只允许 `http`/`https`，拒绝解析到回环、私网、链路本地等非公网地址的目标，并限制响应体大小（站源接口 16 MiB、Emby 查询 8 MiB）。
- 站源清单地址是内置常量，不能通过管理台改写；站源检测失败会自动停用并标记 `disabledByCheck`，重新可用后可恢复。
- 单个源检测/全源搜索并发均为 6；下载线程数最大 32，最多 6 个任务同时下载。

## 在线更新

管理台可检查并应用 GitHub 最新正式版（仅 `vX.Y.Z` 标签）。在线更新仅在 Linux、受 systemd 管理的安装中可用：

- 服务名默认 `shipin`，可用 `SHIPIN_SERVICE_NAME` 指定；作用域默认 `user`，可用 `SHIPIN_SYSTEMD_SCOPE` 设为 `system`（需要 root）。兼容旧的 `MOVIEHUB_*` 环境变量（新变量优先）。
- 程序要求当前进程就是该服务的 `MainPID`，二进制可写；从服务的 `ExecStart --listen` 推导健康检查 URL。
- 更新器在独立的 systemd 临时单元（`<service>-web-update.service`）中下载、校验 `SHA256SUMS` 和文件大小/ELF 头，备份旧二进制为 `<binary>.previous-<时间戳>`，重启服务并轮询 `/healthz` 确认版本；失败自动回滚。
- 更新与手动部署是两件事；生产服务器手动升级请参考[服务与升级](docs/service-management.md)。

## 常见问题

**页面 403，提示“请使用服务器 IP 访问”？**
不要用主机名访问：`Host` 只允许 `localhost` 或 IP 字面量。用 `http://服务器IP:4444/`；反向代理则把 Host 设为 `localhost` 或 IP 并自行鉴权。

**下载任务报“本地 MP4 不存在或不是有效普通文件”？**
确认设置里的 `mediaDir`/`movieDir` 指向实际路径，且运行用户有读权限。任务保存的是绝对路径；移动目录后旧任务不会自动跟随，需恢复原目录或修正任务记录。

**Emby 一直 `waiting`？**
确认 Emby 和 shipin 看到的是同一个挂载路径、Emby 能读文件、媒体库类型正确（电影库/剧集库）；等 10 分钟会转 `error` 提示。可点手动扫描或到 Emby 手动刷新媒体库。

**为什么新电影/剧集没封面、没简介？**
v0.6.3 起电影、v0.6.4 起剧集的海报和简介交给 Emby 的在线元数据刮削，不再由 shipin 下载/写入；分集标题也由 Emby 刮削。先确认 Emby 已匹配到影片；匹配不到或没有中文资料时需手动补。也可检查 `movie.nfo` / `tvshow.nfo` 只有 title/year 是否符合预期。

**在浏览器里看不了 HLS 预览？**
浏览器预览直接访问站源，可能被站源跨域策略或你的网络阻断；换站源、线路或客户端重试。下载后的文件由 Emby 或 `/api/jobs/{id}/media` 本地播放。

**修改 `--listen` 后怎么生效？**
systemd 用户服务的 `ExecStart` 在 `~/.config/systemd/user/shipin.service`（系统作用域见部署文档）。改完 `systemctl --user daemon-reload && systemctl --user restart shipin`。在服务内改了监听端口后，健康检查 URL 也会从 `ExecStart --listen` 重新推导。

**如何备份/迁移？**
备份整个 `data/` 和全部媒体目录；停服务后复制即可。搬家后要确认 `settings.json` 里的绝对路径仍有效。不要只备份 `data/settings.json`，其余状态也重要。

## 从旧版升级

`v0.5.0` 起仓库、命令、管理脚本和 Linux 产物统一使用 `shipin`，产物名为 `shipin-linux-amd64`、`shipin-linux-arm64` 和 `SHA256SUMS`。

旧版更新器固定校验原仓库路径和资产名，不能从原来的“检测更新”入口跨过这次改名。首次迁移请使用新版 `shipin-update.py`，或校验后手动更换程序，步骤见[旧版迁移](docs/service-management.md#从旧版迁移)。

既有 JSON 状态、MP4、`.moviehub/` 暂存目录和 `.moviehub.json` 收据继续兼容；不要为了改名移动媒体目录或修改收据。任务保存了绝对媒体路径。新配置用 `SHIPIN_*`，同时保留 `MOVIEHUB_*` 作为回退，新变量优先。

## 开发与发布

### 本地构建与测试

```bash
go test ./...
go test -race ./...
go vet ./...
SHIPIN_VERSION=v0.7.5 ./scripts/build-linux.sh
```

`SHIPIN_VERSION` 通过 `-ldflags` 注入 `shipin/internal/hub.Version`（默认 `dev`），健康检查会据此确认升级后运行的是新进程；`SHIPIN_RELEASE_TIME` 可注入发行时间。

### 发版

发布由正式版本标签触发 GitHub Actions：检查代码、构建双架构程序、生成 SHA256 校验文件，先上传草稿并回验，再公开 Release 并再次下载核验。完整步骤、版本号规范和产物命名见[发版流程](docs/release.md)。

### 贡献

提交问题请到 [GitHub Issues](https://github.com/lonnnnnng/shipin/issues)，并附上版本号（`/healthz` 或管理台底部）、系统、相关日志与复现步骤。修改代码前建议先读上面的源码结构和 `docs/`。请勿把 `data/` 里的真实 API Key 或媒体路径贴到公开 issue。

## 文档

- [Linux 部署](docs/linux-deployment.md)：systemd 用户服务与正式版安装
- [服务与升级](docs/service-management.md)：管理脚本、日志、健康检查、回滚与旧版迁移
- [发版流程](docs/release.md)：版本号、Release 与资产校验
- [界面说明](docs/ui-notes.md)：管理台页面与交互
- [版本记录](docs/releases/)：各版本变更
