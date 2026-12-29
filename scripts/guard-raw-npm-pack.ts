// 根目录 package.json 的 prepack 护栏：源码根包入口是 .ts（供仓库直跑），
// 直接 npm pack / npm publish 根目录会把 .ts 装进 node_modules，而 Node 22+ 拒绝剥离 node_modules 内类型。
// 发布必须走 scripts/build-npm-package.ts 生成的纯 JS 暂存目录（staging scripts 为空，不会再次触发本护栏）。
const allowSourcePack = String(process.env.GEINI_ALLOW_SOURCE_PACK ?? '') === '1'
if (allowSourcePack) {
  process.exit(0)
}

process.stderr.write([
  '拒绝直接打包/发布源码根目录 package.json：其入口指向 .ts，装进 node_modules 后会被 Node 原生类型剥离策略拒绝运行。',
  '请改用已验证的纯 JS 暂存包流程：',
  '  npm run pack:package       # 构建 build/npm-package 并输出可离线安装的 .tgz 到 build/',
  '  npm run publish:package -- --dry-run   # 试发布检查',
  '  npm run publish:package    # 正式发布',
  '如确需生成源码归档 tarball，请显式设置 GEINI_ALLOW_SOURCE_PACK=1（该包不能直接安装到 node_modules 运行）。',
  '',
].join('\n'))
process.exit(1)
