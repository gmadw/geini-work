# 安卓 App 基础（路线与现状）

目标：复用同一份 `core/` 与 `web/`，不维护第二套 agent 逻辑。

## 已经就绪

- `core/` 不 import `node:*`、不读 `process`；`node test/verify.js` 里有一项专门检查。
- `web/` 是单列响应式 PWA：`manifest.webmanifest`、`display: standalone`、`safe-area-inset`、44px 触控目标、`prefers-reduced-motion`。
- 浏览器只依赖：
  - `core/sse.js`（SSE 解析）、`core/protocol.js`（事件名）；
  - 宿主提供的 `/api/*`（state / chat / permission / abort / mode / clear / resume）。
- 宿主安全边界：默认 `127.0.0.1`；对外必须 `--token`；API 支持 `Authorization: Bearer` 或 `?token=`。

## 推荐路线：WebView + 本机/局域网 Node 宿主

```
Android App
├─ WebView: web/ + core/（静态资源）
└─ 后台服务: geini web --host 127.0.0.1 --port 8787 --token <随机>
        └─ Node 运行时（Termux / nodejs-mobile / 打包的 libnode）
```

步骤：

1. 用 Capacitor 建壳：`npx cap add android`，把 `web/` 作为 `webDir`，并把 `core/` 一并拷入（或构建时复制）。
2. App 启动时拉起宿主（前台服务/独立进程），生成一次性 token，通过 `?token=` 注入 WebView 首次加载；之后 token 存 `sessionStorage`。
3. WebView 指向 `http://127.0.0.1:8787/`；`manifest` 的 `start_url` 保持 `/`。
4. 生命周期：Activity 暂停不杀宿主；通知栏常驻；退出时 `POST /api/abort` 再停服务。
5. 文件访问：工具仍在宿主侧执行。安卓 10+ 建议先把工作目录放在应用私有目录，再用 SAF 做导入/导出；不要把整个 `/sdcard` 暴露给 Bash。

### 备选 A：TWA（最快上架）

需要把 `geini web` 部署到 HTTPS，再用 Trusted Web Activity 包一层。缺点：agent 工具跑在远端，文件与命令不在手机上。

### 备选 B：纯前端 + 远端宿主

WebView 只加载 `https://your-host/`，通过 token 连接已有 geini 实例。适合“手机当遥控器”，不适合离线本地文件操作。

### 备选 C：设备内原生工具适配器

把 `src/tools.js` 的 Read/Write/Edit/Glob/Grep/Bash 换成 Android 原生实现（SAF、MediaStore、`ProcessBuilder` 受限 shell），`core/` 与 `web/` 完全不动。工作量大但可离线。

## 需要补的安卓专属工作

- 宿主进程管理器（启动/健康检查/自动重启/日志）。
- 卸载或更新时保留 `.geini/sessions`、`memory`、`skills`。
- 移动网络下大文件/长输出的分页与折叠；当前工具卡片已截断到 800 字符预览。
- 权限确认的震动/通知（后台运行时用户看不到 WebView 弹层）。
- 应用内“工作区选择器”（SAF 目录 → 映射到宿主 cwd）。

## 验证清单

```bash
node test/verify.js                 # core 纯净性 + Web 宿主
node bin/geini.js web --mock --open # 桌面浏览器先跑通
```

安卓壳完成后，至少回归：发消息、工具卡片、权限允许/拒绝、停止、切换模式、恢复历史会话、断网重连。
