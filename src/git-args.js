
// Git 安全目录只在单次调用生效：既不修改用户全局配置，也能在文件所有权与运行账号不同的工作区只读操作。
export function gitArgs(cwd, args = []) {
  return ['-c', `safe.directory=${cwd}`, ...args]
}
