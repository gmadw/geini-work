// 「一个主目录 + 若干子目录」工作区的纯逻辑：提示块拼装与路径键规范化。
// 平台无关：不 import node:*，不碰宿主全局；文件系统校验在 src/workspace-roots.ts。

export const MAX_SUB_DIRS = 16
export const MAX_SUBDIR_INSTRUCTION_CHARS = 8000

// 仅用于比较路径是否指向同一位置：统一分隔符、去掉非根末尾斜杠、按需折叠大小写（Windows）。
export function pathKeyOf(value, foldCase = false) {
  let text = String(value ?? '').trim().replace(/\\/g, '/')
  while (text.length > 1 && text.endsWith('/') && !/^[A-Za-z]:\/$/.test(text)) text = text.slice(0, -1)
  return foldCase ? text.toLowerCase() : text
}

export function sameWorkspacePath(a, b, foldCase = false) {
  const left = pathKeyOf(a, foldCase)
  const right = pathKeyOf(b, foldCase)
  return Boolean(left && right) && left === right
}

function rulesContent(primary, subDirs) {
  const lines = [
    '# Workspace directories (主次目录工作区)',
    '',
    '本工作区采用「一个主项目目录 + 若干子项目目录」模型。文件夹决定改哪个项目的文件；执行环境（本机 / 沙箱 / SSH 等）决定在哪台机器运行，两者互不混淆。',
    '',
    `主目录（primary，默认工作目录与默认产出落点）：${primary}`,
    '',
    `子目录（subdirectories，可读可改，但不是默认产出位置，共 ${subDirs.length} 个）：`,
    ...subDirs.map((dir, index) => `${index + 1}. ${dir}`),
    '',
    '工作规则：',
    '1. 主次分明：相对路径先按主目录解析，新产出默认落在主目录；子目录在本次任务范围内可读可改，但不作为默认产出位置。',
    '2. 产出就近归属：只属于某个文件夹的工作（改代码、补测试、加组件）写回那个文件夹自己的位置，跟随它原有的目录结构；跨文件夹的产出（对比、总结、迁移或同步方案）落在主目录。',
    '3. 路径解析顺序：先按主目录解析相对路径；只有上下文明确指向某子目录时才改用别处——用户点名了该文件夹、当前正围绕它工作、或该相对路径只在那个子目录存在（读取/编辑类工具会自动定位到唯一存在的子目录）。若主目录与子目录之间或多个子目录之间存在同名路径、上下文又不够明确（工具会报候选冲突），先用 AskUserQuestion 询问用户，不要猜测。在子目录里读写文件时，优先传该子目录内的完整路径。',
    '4. 保守写入：子目录是「能改但非默认写」。不擅自搬移、复制或「整理」子目录文件到主目录，也不在子目录之间随意搬运；只覆盖你自己产出的或用户明确要求修改的文件。注意：Write 的相对路径始终落在主目录，要新建或覆盖子目录里的文件必须写该子目录的明确路径。',
    '5. 命名像人：新建文件或文件夹用浅层、自解释的名字，不套用 agent、会话或任务 ID。',
    '6. 各项目约定独立生效：读写某个子目录里的文件时，遵循该目录自己的 AGENTS.md / GEINI.md（下方附上内容的以其为准，未附上的去读该目录里的对应文件）、README、目录布局、测试与构建方式；不要把主目录或其它子目录的习惯套用到它身上。Bash 默认在主目录启动，要为某个子目录跑命令时请在该条命令里显式 cd 到对应目录。',
    '7. 授权范围：主目录与上面列出的子目录都在本工作区授权目录范围内，按当前权限模式直接读写即可，不必仅因路径在主目录之外就反复向用户索要目录授权；权限模式自身的审批与安全守卫仍然有效。范围之外的其它目录，非任务必需且未经用户同意不要读写。',
  ]
  return lines.join('\n')
}

function instructionBlockContent(entry) {
  const text = entry.truncated
    ? `${entry.content}\n\n…（内容过长已截断，完整约定见 ${entry.filePath}）`
    : entry.content
  return [
    `# Project instructions (子目录 ${entry.dir} · ${entry.fileName})`,
    '',
    `以下来自子目录 ${entry.dir}，仅在读写该目录（含其子目录）内的文件时适用；不要把它套用到主目录或其它子目录。`,
    '',
    text,
  ].join('\n')
}

export function buildWorkspacePromptBlocks(primary, subDirs, instructions = []) {
  const list = (Array.isArray(subDirs) ? subDirs : []).filter(item => typeof item === 'string' && item.trim())
  if (!list.length) return []
  const blocks = [{ name: 'Workspace directories', content: rulesContent(primary, list) }]
  for (const entry of Array.isArray(instructions) ? instructions : []) {
    if (!entry || !entry.dir || !entry.content) continue
    blocks.push({
      name: `Subdir instructions (${entry.dir})`,
      content: instructionBlockContent(entry),
    })
  }
  return blocks
}
