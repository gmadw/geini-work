# 0005 document 模式的窗口尺寸变化：清屏重放整份文档

- 状态：已采纳
- 日期：2026-12-02
- 取代：0004 第 7 条

## 背景

0004 第 7 条在 resize 时只把打印进度对齐到新宽度下的定稿行数，然后接着往尾部追加。
窗口一拖动就全乱：

- 已经进回滚缓冲的行改不了宽度，终端（Windows Terminal）按新宽度重排它们，72 列的
  块状字标被折成两截，行数也随之变化。
- 应用侧「往上挪 N 行再重画」里的 N 是按旧版面算的，重排后对不上，于是把页脚画进了
  历史里，留下一堆残缺的边框和横线。

结论：document 模式只要宽度变了，屏幕上那份版面就整体作废，不存在「只补画尾部」的
正确做法。

## 决策

参考实现（minimax-code 的 main-screen 渲染器 `tui-main-screen.ts`）的做法：
宽度变化一律 `fullRender(true)`——清屏（ED 2）、回滚缓冲也清（ED 3）、光标回左上角，
再按新宽度把整份文档重打一遍。geini 照抄这条路径：

1. `createTuiState()` 新增 `printedWidth` / `printedHeight`：屏幕上这份版面是按哪个
   几何打的。
2. resize 时如果宽度或高度和屏幕上的不一致，**不立刻重画**，而是 `scheduleReplay(true)`
   起一个 150ms 的防抖定时器（拖动窗口每帧都会报 resize，立刻重放会闪成幻灯片）。
3. 定时器到点后 `drawDocument({ replay: true })`：`ESC[2J ESC[H ESC[3J` 清屏清回滚，
   把 `printedStable / printedBody / printedTail / printedHeader` 清零，重新渲染并把
   横幅、整份转录、正文尾部、页脚一次打完（`up = 0`，光标已在左上角）。
4. 防抖窗口内的普通重画（spinner、状态栏闪烁）看到 `printedWidth !== width` 就跳过，
   只把重建计时器保住，绝不按旧行数做增量重画。
5. 几何没变的 resize 通知（有些宿主滚动/重连也会发）直接走增量重画，不折腾回滚缓冲。

## 后果

- 拖完窗口后横幅会按新宽度重新选档：`≥ 72` 列是 `GEINI WORK`，`33–71` 列是 `GEINI`，
  更窄退成一行小字；字标、卡片、转录宽度始终一致。
- ED 3 会连启动 geini 之前那段终端历史一起清掉（参考实现同样如此）。作为交换，会话
  内的转录会被重打成新宽度，滚动条里的历史也是干净的。
- 重建代价与转录长度成正比：2MB 转录（上限）约 3.3M 字符 / 118k 行，实测渲染约 136ms；
  正常会话只有几百行，无感。
- 回归用例：`test/verify.ts` 的「a resize replays the banner and the whole transcript
  at the new width」断言重放后横幅换成窄档字标、每行都在新宽度内、且没有重复行。