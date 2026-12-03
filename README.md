# MediaFlow

MediaFlow 是一个基于 Java 21 和 Spring Boot 的短视频平台。创作者可以分片上传视频，后台异步生成封面和 HLS，发布后可在 Feed 内直接播放。平台也支持图文、关注与私信、直播回放、创作者分析和内容审核。

## 快速启动

准备 **JDK 21、Node.js 24、PowerShell 7、Docker Engine 和 Docker Compose**。Windows 上可使用 Docker Desktop 的 Linux 容器引擎。从项目根目录运行。

```powershell
pwsh -File ./deploy/Start-MediaFlow.ps1
```

首次启动会构建 API、Worker 和 Web，生成本地凭据，并自动执行数据库迁移。配置默认写入项目下的 `.mediaflow-data`，Docker 命名卷负责保存数据库和媒体。可以用 `-DataRoot` 指定配置和测试数据目录，例如 `-DataRoot 'D:\MediaFlowReleaseData'`。已有镜像时加 `-SkipBuild` 可直接启动。

| 入口 | 地址 |
| --- | --- |
| 观看首页 | [127.0.0.1:18101](http://127.0.0.1:18101/) |
| 创作者工作台 | [127.0.0.1:18101/vibelystudio/posts](http://127.0.0.1:18101/vibelystudio/posts) |
| API 健康检查 | [127.0.0.1:18100/actuator/health](http://127.0.0.1:18100/actuator/health) |
| 管理后台 | [127.0.0.1:18101/admin/monitor](http://127.0.0.1:18101/admin/monitor) |
| Prometheus | [127.0.0.1:19110](http://127.0.0.1:19110/) |

默认管理员账号为 `mediaflow-admin`，初始密码由启动脚本生成，保存在数据目录的 `mediaflow-release.env` 对应的 `MEDIAFLOW_ADMIN_PASSWORD` 中。

## 第一次体验

1. 在首页注册账号，从侧栏进入「创作者工作台」。
2. 打开上传页，选择一个 MP4，填写标题并上传。大文件上传中断后，可以返回原作品并选择同一个文件继续。
3. 在「我的作品」等待处理完成，点击发布。
4. 回到首页。视频会出现在 Feed 中，直接播放，上下滑动可切换作品。

## 架构与技术栈

```text
浏览器 ──预签名直传──> MinIO
   │                    ▲
   │ 确认上传与发布      │ 读取已确认版本，写入 HLS 和封面
   ▼                    │
Spring Boot API ──> Kafka ──> FFmpeg Worker
   ├─ MySQL 保存业务状态和待投递事件
   └─ Caffeine / Redis 处理热点读取与限流
```

- **API 和鉴权**使用 Java 21、Spring Boot、Spring MVC 和 Spring Security。MySQL 8.4 保存业务数据，Flyway 管理数据库迁移。
- **上传和异步处理**使用 MinIO、Kafka 和独立的 FFmpeg Worker。Kafka 也用于互动计数的异步汇总。
- **直播和运维**使用 MediaMTX、WebRTC、Nginx、Micrometer、Prometheus 和 Docker Compose。
- **前端**使用 React 和 Vite。后端代码在 `apps/api`，前端在 `apps/web`，媒体处理在 `apps/worker`。 [OpenAPI 契约](contracts/http/v1/openapi.yaml) · [事件契约](contracts/events/) · [Compose 配置](deploy/compose.yml)

## 性能实测

以下是本机 Docker 环境下的对照实验，样本使用固定种子文件或合成 MP4。

| 对照 | 测试条件 | 实测 |
| --- | --- | --- |
| API 中转与 MinIO 直传 | 8 / 32 MiB，并发 1 / 4，共 2,400 次计量上传 | API 每次上传的网络收发量降低 **99.87%–99.97%**。32 MiB、并发 4 的端到端 P99 从 457 ms 升到 547 ms。 |
| 完整重传与断点续传 | 48 MiB MP4，传完一半后断网，每组 12 次 | 重试上传量从 **48 MiB 降到 24 MiB**，重试 P95 从 963.65 ms 降到 423.34 ms。 |
| 单 Worker 与双 Worker | 同一条 10 秒 MP4，每组 24 个任务，每个 Worker 分配 2 CPU | 吞吐从 **37.79 升到 51.95 个/分钟**，提高 37.5%。排队 P95 从 17.36 秒降到 11.80 秒。 |

## 验证和复测

浏览器回归与性能脚本使用独立的测试项目。合成素材通过本地 FFmpeg 生成，需要将 FFmpeg 加入 PATH，或设置 `FFMPEG_BINARY` 指向可执行文件。

```powershell
pwsh -File ./deploy/Start-MediaFlow.ps1 -StudioTest
npm --prefix apps/web exec -- playwright install chromium
npm --prefix apps/web run fixtures
npm --prefix apps/web test -- feed-demo.spec.ts

npm --prefix apps/web run measure:multipart
npm --prefix apps/web run measure:transcode
```

为测试部署指定 `-DataRoot` 时，运行浏览器测试和复测脚本前，把环境变量 `MEDIAFLOW_DATA_ROOT` 设为同一目录。JMeter 脚本使用 `--data-root` 指定数据目录。

API 中转对照使用 Python 3 和 Apache JMeter 5.6.3。将下例的最后一个参数替换为解压后的 JMeter 目录。

```powershell
pwsh -File ./deploy/Start-MediaFlow.ps1 -Benchmark
python ./benchmarks/run_uploads.py --jmeter ./apache-jmeter-5.6.3
```

## 第三方来源

前端基于 KienCuongSoftware 的 Vibely，固定在提交 `cf9206e`，并针对 MediaFlow 的账户、作品、播放和发布流程做了适配。 [Vibely 源码](https://github.com/KienCuongSoftware/Vibely/tree/cf9206e0d753ff86f101fa2543339edf48d593af/frontend) · [MIT 许可证](apps/web/vibely/LICENSE) · [第三方声明](apps/web/vibely/public/third-party-notices.txt)
