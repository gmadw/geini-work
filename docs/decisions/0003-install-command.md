# 0003 geini 命令：装进系统 bin 目录

- 状态：已采纳
- 日期：2026-12-02

## 背景

仓库里已经有两个启动器：`geini`（macOS/Linux 的 sh 脚本）和 `geini.cmd`（Windows 的批处理），但它们都躺在仓库根目录。想在终端里直接敲 `geini`，只能自己 `cd` 进仓库，或者把仓库目录加进 PATH——后者会让 `node`、`package.json` 之类的东西一起进 PATH。

要求是：跑一次启动脚本之后，终端里能直接用 `geini`，并且按平台各自落到「系统 bin 路径」。

## 决策

1. **装命令的逻辑放在 `src/install.ts`，入口在 `start.ts`**：`start.ts` 每次启动都会尝试装一次（幂等，已经装好就静默跳过）；也可以显式跑 `node start.ts install` 或 `geini install`。
2. **只往「已经在 PATH 里、且当前用户可写」的目录装**：
   - Windows：`%LOCALAPPDATA%\Microsoft\WindowsApps` → `%APPDATA%\npm` → `%ProgramFiles%\nodejs` → `%SystemRoot%\System32`
   - macOS/Linux：`/usr/local/bin` → `/usr/bin` → `~/.local/bin` → `~/bin`
   - 都不在 PATH 上时才退到「可写但不在 PATH」的目录，并提示用户自己加 PATH。**不改系统 PATH，不自动提权。**
3. **Windows 落 `.cmd` 垫片而不是软链**：Windows 建文件软链要管理员或开发者模式（实测非管理员 `fs.symlink` 直接 EPERM），而仓库的 `geini.cmd` 用 `%~dp0` 定位自己，被软链过去就找错目录。垫片写死 node 与入口的绝对路径，行为与仓库里的 `geini.cmd` 一致。
4. **macOS/Linux 装软链**：`<bin>/geini` → 仓库里的 `geini` 脚本（脚本自带 `readlink` 解析，能从软链位置找回真实目录）。仓库里没有 `geini` 脚本时（例如 npm 安装的包里没有这个文件）退化成写一个 sh 垫片。
5. **不覆盖别人的文件**：目标位置已经有非本次生成的内容时只提示（`occupied`），不动它；软链指向别处才替换。
6. **可以关掉**：`GEINI_NO_INSTALL=1` 或 `--no-install` 跳过自动安装。

## 后果

- 跑过 `node start.ts`（或 `start.bat`）之后，终端里可以直接敲 `geini`，等价于 `node <仓库>/bin/geini.ts`。
- 垫片里记着 node 的绝对路径：换了 node 版本管理器且路径变了的话，重跑一次 `geini install` 就能刷新。
- `src/cli.ts` 用动态 `import()` 载入 `src/install.ts`，普通启动不额外加载文件系统的活。
- 测试里给 start.ts 的子进程传 `GEINI_NO_INSTALL=1`，避免测试顺手往真实 bin 目录里写东西。
