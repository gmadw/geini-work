// "有人在旁边"只有一个定义：stdin 与 stdout 都是 TTY。
// 闸门（assertModeForHost 的 interactive）与提问通道必须共用它——
// 两个谓词一旦分叉，就会出现"闸门判无人值守、提问却阻塞等 stdin 并把提示写进管道"的矛盾。
export function isInteractiveHost() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY)
}
