// Termux 全屏的触屏模式：默认保留鼠标上报（滑动=滚轮、可点标签与弹窗），
// 按 Alt+← 进入触屏模式后关闭鼠标上报（点输入区由终端原生弹输入法、滑动交回终端），
// 触屏模式下的上下箭头再映射成内容滚动；Esc 或再按 Alt+← 回到鼠标模式。
import { isTermuxEnv } from './install.ts'
import { TOGGLE_SELECT_KEY } from './tui-keys.ts'

// 终端原生处理的滚动键：不交给 reduceTuiKey，避免被当成输入或历史回溯。
export const NATIVE_SCROLL_KEYS = new Set([
  '\x1b[1;5A', '\x1b[1;5B',
  '\x1b[5~', '\x1b[6~',
  '\x1b[H', '\x1b[1~', '\x1b[F', '\x1b[4~',
])

export function createTouchController() {
  const paused = state => state.selectMode && !state.touchMode
  return {
    // 环境可能在模块加载后变化（测试、内嵌宿主切换 env），每次读取而非加载时缓存。
    get touchHost() { return isTermuxEnv() },
    // 桌面 SELECT 模式冻结画面，避免重绘打断终端原生拖选；触屏模式不能冻结：
    // 手机上打字回显、滑动滚动和任务输出都靠持续重绘。
    freezeSelect: (state, options: any = {}) => paused(state) && !options.force,
    // 权限/提问面板弹出时要恢复输入能力；触屏模式保持鼠标上报关闭，否则点不出屏幕键盘。
    restorePromptMouse: paused,
    // Termux 上 Alt+← 进入触屏模式；普通终端仍是原生拖选模式。
    applySelect: (state, enabled) => {
      state.selectMode = enabled
      state.touchMode = isTermuxEnv() && enabled
    },
    // 桌面 SELECT 模式任意键退出并收回鼠标；触屏模式只认 Alt+← 或 Esc：
    // 滑动发来的上下箭头、打字和回车都要留在触屏模式里，否则手机上一滑动就恢复鼠标上报，
    // 箭头还会走进历史回溯把旧输入/旧命令填进输入框（可能被当成权限回答提交）。
    shouldLeave: (state, key) => {
      const isToggleKey = key === '\x07' || key === TOGGLE_SELECT_KEY
      return paused(state) && !isToggleKey && (!state.touchMode || key === '\x1b')
    },
  }
}