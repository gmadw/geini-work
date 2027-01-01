import {
  installPlugin,
  listPlugins,
  pluginsRoot,
  removePlugin,
  updateAllPlugins,
  updatePlugin,
  verifyPlugins,
} from './plugin-manager.ts'

const USAGE = [
  '用法：',
  '  geini plugin list [--json]     列出已安装插件、版本与安装来源',
  '  geini plugin install <来源>    目录 / .tar(.gz) / .tgz / .zip / git 地址',
  '                                 安装前展示 plugin.json 摘要并要求确认；--yes 跳过确认',
  '                                 --dry-run 只看不装；--force 覆盖已有插件',
  '                                 --frozen 校验来源/已安装目录摘要必须与锁文件一致',
  '  geini plugin update <name>     按安装时记录的来源重装（同样需要确认）；--all 更新全部',
  '                                 --frozen 锁定模式：来源或已安装文件被改动时报错并列出摘要差异',
  '  geini plugin verify [name]     校验已安装插件与锁文件的目录树哈希（有差异时退出码 1）',
  '  geini plugin remove <name>     删除插件目录（软链接只删链接本身）',
].join('\n')

const MAX_SUMMARY_LINES = 12

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clip(text, max = 140) {
  const value = String(text)
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

// 安装确认要让人看清"会在这台机器上执行什么"：逐条列出 hooks 与 MCP 的启动命令。
function summarizeManifest(manifest) {
  const source = isRecord(manifest) ? manifest : {}
  const lines = []
  let risky = false
  if (isRecord(source.hooks)) {
    for (const [event, list] of Object.entries(source.hooks)) {
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (!item || typeof item.command !== 'string') continue
        lines.push(`hook ${event}: ${clip(item.command)}`)
        risky = true
      }
    }
  }
  if (isRecord(source.mcpServers)) {
    for (const [name, config] of Object.entries(source.mcpServers as Record<string, any>)) {
      if (!isRecord(config)) continue
      const target = typeof config.url === 'string'
        ? config.url
        : [config.command, ...(Array.isArray(config.args) ? config.args : [])].filter(Boolean).join(' ')
      lines.push(`mcp ${name}: ${clip(target || '(未声明 command/url)')}`)
      risky = true
    }
  }
  const commands = isRecord(source.commands) ? Object.keys(source.commands) : []
  if (commands.length > 0) lines.push(`commands: ${commands.join(', ')}`)
  const skills = Array.isArray(source.skills) ? source.skills.length : 0
  if (skills > 0) lines.push(`skills: ${skills} 个目录（默认不启用，需在会话里开启）`)
  return { lines, risky }
}

function printPlan(plan, log) {
  const version = plan.previousVersion && plan.previousVersion !== plan.version
    ? `${plan.previousVersion} → ${plan.version}`
    : plan.version
  log(`plugin: ${plan.name}@${version}`)
  if (plan.description) log(`  ${plan.description}`)
  log(`  from: ${plan.source} (${plan.type})`)
  log(`  dest: ${plan.dir}`)
  const { lines, risky } = summarizeManifest(plan.manifest)
  if (lines.length > 0) {
    log('  plugin.json:')
    for (const line of lines.slice(0, MAX_SUMMARY_LINES)) log(`    ${line}`)
    if (lines.length > MAX_SUMMARY_LINES) log(`    …另有 ${lines.length - MAX_SUMMARY_LINES} 条`)
  }
  if (risky) {
    log('  注意：hooks / MCP 会在会话中执行本机命令；hooks 在会话启动时自动生效，技能与 MCP 默认关闭。')
  }
  if (plan.warning) {
    log(`  完整性提醒：${String(plan.warning).replace(/\n/g, '\n  ')}`)
  }
}

function readAnswer(question) {
  return new Promise<string>(resolve => {
    const stdin = process.stdin
    const wasFlowing = stdin.readableFlowing === true
    let settled = false
    const cleanup = () => {
      stdin.off('data', onData)
      stdin.off('end', onEnd)
      // 进来前没人在读 stdin 时必须 pause，否则事件循环被撑住，命令执行完也退不出去。
      if (!wasFlowing) stdin.pause()
    }
    const finish = value => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const onData = chunk => finish(chunk.toString().trim())
    const onEnd = () => finish('')
    process.stdout.write(question)
    stdin.resume()
    stdin.once('data', onData)
    stdin.once('end', onEnd)
  })
}

async function confirmPlan(plan) {
  const verb = plan.action === 'updated' ? '更新' : '安装'
  const answer = await readAnswer(`确认${verb} ${plan.name}@${plan.version}？ [y/N] `)
  return /^y(es)?$/i.test(answer)
}

function versionLine(result) {
  if (!result.previousVersion) return `${result.name}@${result.version}`
  if (result.previousVersion === result.version) return `${result.name} ${result.version}（版本未变）`
  return `${result.name} ${result.previousVersion} → ${result.version}`
}

function printList(items, log) {
  if (items.length === 0) {
    log('(no plugins installed)')
    return
  }
  for (const item of items) {
    if (!item.valid) {
      log(`${item.id}  [invalid]`)
      log(`  ${item.error}`)
      if (item.target) log(`  link: ${item.dir} -> ${item.target}`)
      else log(`  path: ${item.dir}`)
      continue
    }
    log(`${item.name}@${item.version}`)
    if (item.description) log(`  ${item.description}`)
    if (item.name !== item.id) log(`  dir: ${item.id}`)
    if (item.warning) log(`  warning: ${item.warning}`)
    if (item.target) log(`  link: ${item.dir} -> ${item.target}`)
    if (item.source) log(`  source: ${item.source}${item.type ? ` (${item.type})` : ''}`)
    if (item.installedAt) log(`  installed: ${item.installedAt.slice(0, 10)}`)
    log(`  path: ${item.dir}`)
  }
}

function nonInteractiveError(action, source) {
  const target = source ? `${action} ${source}` : action
  return new Error(
    `当前不是交互终端，${action}可能引入会在本机执行命令的 hooks/MCP，默认拒绝。\n`
      + `先运行 geini plugin ${target} --dry-run 查看 plugin.json 内容，确认后加 --yes。`,
  )
}

export async function runPluginCommand(opts, {
  log = text => process.stdout.write(text + '\n'),
  confirm = confirmPlan,
  isTTY = () => Boolean(process.stdin.isTTY && process.stdout.isTTY),
  root = pluginsRoot(),
}: any = {}) {
  const action = opts._[1] ?? 'list'
  const cwd = opts.cwd ? opts.cwd : process.cwd()
  const skipConfirm = opts.yes === true || opts.dryRun === true

  if (action === 'list') {
    const items = await listPlugins({ root })
    if (opts.json) {
      log(JSON.stringify(items, null, 2))
      return 0
    }
    printList(items, log)
    return 0
  }

  if (action === 'install') {
    const source = opts._[2]
    if (!source) throw new Error(`geini plugin install 需要插件来源。\n${USAGE}`)
    if (!skipConfirm && !isTTY()) throw nonInteractiveError('install', source)
    const result = await installPlugin(source, {
      cwd,
      root,
      force: opts.force === true,
      frozen: opts.frozen === true || opts.lock === true,
      dryRun: opts.dryRun === true,
      onPlan: plan => printPlan(plan, log),
      approve: skipConfirm ? undefined : plan => confirm(plan),
    })
    if (result.action === 'dry-run') {
      log('dry-run：以上内容未写入插件目录。确认无误后去掉 --dry-run 重新执行（非交互环境加 --yes）。')
      return 0
    }
    log(`${result.action === 'updated' ? 'updated' : 'installed'} ${versionLine(result)}`)
    log(`  path: ${result.dir}`)
    log(`  source: ${result.source} (${result.type})`)
    if (result.resolved?.treeHash) log(`  tree: ${result.resolved.treeHash}`)
    if (result.warning) log(`  完整性提醒：${String(result.warning).replace(/\n/g, '\n  ')}`)
    log('重启会话后生效。')
    return 0
  }

  if (action === 'verify') {
    const name = opts._[2] ?? ''
    const result = await verifyPlugins({ root, ...(name ? { name } : {}) })
    if (opts.json) {
      log(JSON.stringify(result, null, 2))
    } else {
      for (const item of result.results) {
        if (item.ok) log(`ok ${item.name} (${item.expected})`)
        else log(`FAILED ${item.name}: ${item.error}`)
      }
      log(`lock: ${result.lockFile}`)
    }
    return result.ok ? 0 : 1
  }

  if (action === 'update') {
    if (opts.all) {
      if (!skipConfirm && !isTTY()) throw nonInteractiveError('update --all', '')
      const summary = await updateAllPlugins({
        cwd,
        root,
        frozen: opts.frozen === true || opts.lock === true,
        dryRun: opts.dryRun === true,
        approve: skipConfirm ? undefined : plan => confirm(plan),
        onResult: result => {
          if (result.error) log(`failed ${result.name}: ${result.error}`)
          else if (result.skipped) log(`skipped ${result.name}（没有记录安装来源）`)
          else {
            const { risky } = summarizeManifest(result.manifest)
            log(`${result.action === 'dry-run' ? 'dry-run' : 'updated'} ${versionLine(result)}${risky ? '（含 hooks/MCP）' : ''}`)
            if (result.warning) log(`  完整性提醒：${String(result.warning).replace(/\n/g, '\n  ')}`)
          }
        },
      })
      log(
        `${summary.updated.length} updated, ${summary.failed.length} failed, ${summary.skipped.length} skipped`,
      )
      if (opts.dryRun === true) log('dry-run：以上内容未写入插件目录。确认无误后去掉 --dry-run 重新执行（非交互环境加 --yes）。')
      if (summary.failed.length > 0) process.exitCode = 1
      return summary.failed.length > 0 ? 1 : 0
    }
    const name = opts._[2]
    if (!name) throw new Error(`geini plugin update 需要插件名，或加 --all 更新全部。\n${USAGE}`)
    if (!skipConfirm && !isTTY()) throw nonInteractiveError('update', name)
    const result = await updatePlugin(name, {
      cwd,
      root,
      frozen: opts.frozen === true || opts.lock === true,
      dryRun: opts.dryRun === true,
      onPlan: plan => printPlan(plan, log),
      approve: skipConfirm ? undefined : plan => confirm(plan),
    })
    if (result.action === 'dry-run') {
      log('dry-run：以上内容未写入插件目录。确认无误后去掉 --dry-run 重新执行（非交互环境加 --yes）。')
      return 0
    }
    log(`updated ${versionLine(result)}`)
    log(`  path: ${result.dir}`)
    if (result.resolved?.treeHash) log(`  tree: ${result.resolved.treeHash}`)
    if (result.warning) log(`  完整性提醒：${String(result.warning).replace(/\n/g, '\n  ')}`)
    log('重启会话后生效。')
    return 0
  }

  if (action === 'remove' || action === 'rm') {
    const name = opts._[2]
    if (!name) throw new Error(`geini plugin remove 需要插件名。\n${USAGE}`)
    const result = await removePlugin(name, { root })
    log(`removed ${result.name} (${result.dir})`)
    return 0
  }

  throw new Error(`未知的 plugin 操作「${action}」。\n${USAGE}`)
}
