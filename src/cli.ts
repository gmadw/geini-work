
import { loadConfig, PROVIDERS } from './config.ts'
import { localWindowPresetPatch } from '../core/aci-config.ts'
import {
  MODES,
  UNATTENDED_UNSAFE_MODES,
  assertModeForHost,
  parseUnattendedGrant,
  formatUnattendedNotice,
} from '../core/permissions.ts'
import { isInteractiveHost } from './host-tty.ts'
import { COLORS } from '../core/tui/palette.ts'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { RELEASE_TYPES } from '../core/version.ts'
import {
  APP_VERSION,
  bumpProjectVersion,
  checkVersionConsistency,
  getAppInfo,
  versionLine,
} from './version.ts'

const VERSION_TAG = APP_VERSION ? ` v${APP_VERSION}` : ''

const HELP = `geini work${VERSION_TAG} — a minimal CLI coding agent

Usage:
  geini                        start interactive session
  geini --version              print the version and exit
  geini version [--json]       show version details
  geini version check          check package.json, CHANGELOG.md and package-lock.json agree
  geini version bump <patch|minor|major|prerelease> [--notes "<text>"] [--dry-run] [--tag]
                               bump package.json + CHANGELOG.md (+ package-lock.json);
                               --tag commits and tags
                               (also: geini version patch | geini version --set 1.0.0 --tag)
  geini -p "<prompt>" [--attach <file>]  run one prompt and exit
  geini assistant              assistant mode: route tasks to projects and sub-agents
  geini -ast                   same as "geini assistant"
  geini --mock                 use the offline backend (no API key needed)
  geini --resume <session-id>  resume a saved session
  geini sessions               list saved sessions
  geini fork <session-id> [--turn <n>]
  geini rewind <session-id> --turn <n>   truncate in place (backup kept) and keep the same id
                               branch a session into a new one (original untouched);
                               --turn stops after turn n, then resumes the fork
  geini plugin list [--json]   list installed plugins, versions and where they came from
  geini plugin install <src>   install from a directory, .tar/.tar.gz/.tgz/.zip archive or git repo
                               (GitHub/GitLab URL, https://…git, git+ssh://…); prints plugin.json
                               and asks to confirm (--yes skips, --dry-run shows only, --force overwrites);
                               --frozen fails when the source digest differs from extensions-lock.json
  geini plugin update <name>   reinstall from that plugin's recorded source; --all updates every plugin
                               (--frozen refuses any source/installed-tree digest change)
  geini plugin remove <name>   delete an installed plugin (a linked dev directory keeps its target)
  geini plugin verify [name]   verify installed plugin trees against extensions-lock.json
  geini config                 configure provider/model interactively
  geini config --provider <name> --base-url <url> --api-key <key> --model <id>
  geini install                link geini into a bin directory on PATH
  geini cron list              list scheduled jobs
  geini cron add --schedule "every 1h" --prompt "<text>" [--id name]
  geini cron add --schedule "daily 03:00" --kind memory-consolidate|memory-mirror|skill-propose|profile-refresh [--out <jsonl>]
                               offline consolidation (never writes memory.md), mirror
                               memory/opencode graph into MCP server-memory JSONL, queue
                               skill drafts for review (skills/ untouched until accept), or
                               refresh the recent-activity section of ~/.geini/USER.md
  geini cron add --schedule "every 30m" --prompt "<text>" --session <id> [--assistant]
                               resume one session every run; --assistant re-enters the
                               router so an unfinished closed loop carries over
  geini cron run <id>          run one job now
  geini cron run-due           run every job that is due
  geini cron daemon [--interval 60]   poll and run due jobs continuously
  geini digest <file> [--question "<text>"] [--only c1,c3] [--ranges 1-400]
                               digest a file too large for the context: chunk it, fan out
                               read-only sub-agents, merge findings with evidence, conflicts
                               and calibrated confidence. --manifest [--out <file>] exports the
                               chunk table for an external retriever without calling a model
  geini acp serve [--port 8765] [--host 127.0.0.1] [--acp-token <t>]
  geini acp stdio              ACP agent over stdin/stdout (for Octop/Zed/opencode)
  geini acp call <url> "<prompt>" [--acp-token <t>]
  geini acp agents             list local ACP runners that AcpCall can dispatch to
  geini acp import [--from <file>] [<name>...]
                               import runners (Octop acp_runners.json by default)
  geini acp run <name> "<prompt>" [--timeout <ms>]
                               call one local ACP runner over stdio
  geini acp remove <name>      delete one runner from the local registry
  geini web [--port 8687] [--host 127.0.0.1] [--token <t>] [--open]
                               browser UI sharing the same core and tools
                               (default port busy → auto-picks the next free one)
  geini memory list [--global]  list project and global memory entries
  geini memory add "<text>" [--global]  append an entry (project by default)
  geini memory remove <index> [--global]  delete one entry in that scope
  geini memory search <kw> [--global]  search entries by text or tag
  geini memory compress [--global|--all]  dedupe/expire/trim memory (backs up first)
  geini memory review          list derived lessons waiting for a decision
  geini memory review --accept <id>   write one reviewed lesson into memory
  geini memory review --reject <id>   suppress a lesson and stop injecting it
  geini memory history [--global] [--json]  list invalidated entries (what used to be true)
  geini policy [list]          show the effective check-only guardrail rules (builtin + policy.json)
  geini policy check "<text>" [--stage external|output] [--json]
                               run the guardrail policy on one piece of content and report the verdict
  geini dataset export [--session <id>] [--all] [--limit 20] [--max-chars 2000] [--out <file>] [--json]
                               export redacted session trajectories as a JSONL evaluation dataset
  geini skill review [--json]  list skill drafts queued for human review (none installed yet)
  geini skill review --propose  scan sessions and queue new/improvement skill drafts offline
  geini skill review --accept <id> [--global]  run skill-review, then install/update the skill
                               (--global installs to ~/.geini/skills; updates keep a .bak)
  geini skill review --reject|--reopen <id> [--note "<why>"]  decide or undo a candidate
  geini skill review --usage [--sessions 60]  per-skill loads, success and failure rates
  geini skill install <src> [--global] [--force] [--frozen] [--yes]  install a skill and record its
                               source digest in extensions-lock.json (--frozen enforces the lock)
  geini skill verify [name]    verify installed skills against extensions-lock.json
  geini insights               cross-session metrics, trends and derived lessons
  geini insights --json        machine-readable report
  geini insights --days 30     compare the last N days against the N before them
  geini profile                regenerate ~/.geini/USER.md from this machine
  geini profile --show         print the current user profile
  geini profile --dry-run      print what would be written, change nothing
  geini profile --json         machine-readable facts (never includes credentials)
  geini why [session-id]       explain the latest turn: injected context, why each
                               tool ran, token use and cost
  geini why --turn 2 --json    machine-readable ledger for one turn
  geini why --format md|patch|otlp export review material (markdown, diff or OTLP trace)
                               combine with --out <file> to save it
  geini replay [session-id]    replay the ledger frame by frame, including the
                               messages that compaction removed

Ledger options:
  --turn <n>               limit to one turn (1-based)
  --json                   print the ledger as JSON
  --full                   include full tool input and evicted message text (otlp: --include-content adds prompt/response/tool previews; default metadata only)
  --format <why|md|patch|otlp> output format (default: why)
  --out <file>             write the export to a file instead of stdout

Options:
  -p, --print <text>       single-shot prompt
  -ast, --assistant        start in assistant mode (pure router: plan, dispatch, summarize)
  --assistant-autonomy     let the assistant choose plans and review safety itself;
                           never elevates tool permissions or approves risky actions
  --assistant-global       start assistant without binding the current directory as a project
                           (alias in assistant command: --global); supervise active workspaces
  --assistant-supervise    enable bounded automatic quality review & remediation on Route runs
                           (config: assistantSupervise, assistantSupervisionMaxRounds)
  -m, --model <name>       model name
  --provider <name>        anthropic | openai | responses
  --base-url <url>         API base URL (with or without /v1)
  --api-key <key>          API key (prefer ANTHROPIC_API_KEY / OPENAI_API_KEY)
  --max-context <n>        compact above this token budget
  --working-memory <mode>  working memory protocol: off | auto | small | standard | large | xlarge
                           (default off; auto picks the tier from the context window and, on local endpoints, probes tool calling)
  --thinking <mode>        auto | off | on
  --reasoning-effort <n>  low | medium | high
  --thinking-budget <n>   Anthropic thinking token budget
  --advisor <name|off>    use a registered advisor for this run (provider/model works too);
                           default off, never written to config
  --mode <name>            permission mode: ${MODES.join(' | ')}
  --allow-unattended <m>   unattended hosts (pipe / CI / cron / subagent) may run with
                           <m> = acceptEdits | bypassPermissions; repeatable / comma-separated.
                           Never applies to geini acp. Every grant is printed and logged.
  --mock                   offline backend backed by a scripted scenario
  --no-mcp                 skip connecting MCP servers
  --no-plugins             skip loading plugins
  --no-sandbox             turn off sandboxing for this run (sandbox.mode=off);
                           the choice is printed and recorded in the ledger
  --resume <id>            resume session by id
  --advisor <name|off>     explicitly enable the advisor for this run, or turn it off;
                           <name> is a models.json entry (provider/model also accepted).
                           Default stays off; no persistent switch is written.
  --goal <objective>       attach a persistent goal object to this run (create / get / propose
                           via the Goal tool; the host settles complete / blocked, not the model)
  --goal-continue          keep sending continuation turns while the goal stays active
                           (host-driven loop, default max 20 rounds, still bounded by budgets)
  --max-continues <n>      cap for --goal-continue / cron --goal-continue
  --attach <file>          attach an image, audio or video file to -p (repeatable; works in assistant mode too)
  --tui / --no-tui         enable/disable the terminal UI
  --fullscreen / -fs     alt-screen UI (own scrollbar, in-app selection);
                           default is document mode (terminal owns scrolling)
  --cwd <dir>              working directory (default: process.cwd())
  -v, --version            print the version and exit
  -h, --help               show this help

Extensions (all optional, shared across every workspace):
  skills/<name>/SKILL.md   progressive-disclosure skills (workspace-local)
  ./mcp/*.mts, *.mjs       built-in MCP servers shipped with the workspace
  ~/.geini/hooks.json      lifecycle hooks
  ~/.geini/mcp.json        MCP servers (stdio) — overrides ./mcp and plugins
  ~/.geini/plugins/<name>/ plugins contributing skills/hooks/mcp/commands (manage with
                           geini plugin list|install|update|remove; install source is kept
                           in .geini-plugin.json next to plugin.json)

  Skills and MCP servers start disabled in every session. Turn them on with
  /skills on|off <name>, /mcp on|off <name>, or name them in a prompt
  ($skill or @server) and the agent enables just that one for the turn.
  A SessionStart/UserPromptSubmit hook can also enable them by name via
  hookSpecificOutput.enableMcp / enableSkills.
  ~/.geini/cron.json       scheduled jobs
  ~/.geini/USER.md         user profile shared by every workspace
  ~/.geini/projects/       per-workspace sessions and memory
  .worktrees/<name>/       git worktree created by EnterWorktree

Environment:
  ANTHROPIC_API_KEY        Anthropic API key
  OPENAI_API_KEY           OpenAI-compatible API key
  GEINI_PROVIDER             anthropic | openai
  GEINI_MODEL                default model
`

export function parseArgs(argv) {
  // tui 不设默认值：undefined 表示"命令行没表态"，由 loadConfig 落回配置文件 / DEFAULTS。
  // 若在这里默认 true，`geini config` 会把它当成显式补丁，导致永远跳过交互向导直接保存。
  const opts: any = { _: [] }
  const takesValue = new Set([
    '-p', '--print', '-m', '--model', '--base-url', '--api-key',
    '--mode', '--resume', '--cwd', '--set', '--attach',
    '--provider', '--max-context', '--schedule', '--prompt', '--interval', '--id',
    '--token-budget', '--cost-budget', '--time-budget-ms',
    '--port', '--host', '--acp-token', '--token', '--thinking', '--reasoning-effort', '--thinking-budget',
    '--turn', '--out', '--format', '--from', '--timeout',
    '--days', '--sessions', '--accept', '--reject', '--reopen', '--note', '--expect',
    '--kind', '--session',
    '--stage', '--limit', '--max-chars',
    '--question', '--chunk-tokens', '--parallel', '--max-chunks', '--only', '--ranges',
    '--allow-unattended', '--goal', '--goal-turns', '--goal-tokens', '--max-continues',
    '--advisor', '--notes', '--prerelease-id',
    '--max-tokens', '--local-preset', '--local-window-preset', '--prompt-profile', '--tool-profile', '--self-correction',
    '--working-memory',
    '--at', '--axis', '--split', '--suite', '--models', '--reps', '--eval-id', '--timeout-ms',
    '--rollback', '--to',
  ])

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') opts.help = true
    else if (arg === '--version' || arg === '-v' || arg === '-V') opts.version = true
    else if (arg === '--tag') opts.tag = true
    else if (arg === '--mock') opts.mock = true
    else if (arg === '-ast' || arg === '--assistant') opts.assistant = true
    else if (arg === '--assistant-autonomy') opts.assistantAutonomy = true
    else if (arg === '--assistant-global') opts.assistantGlobal = true
    else if (arg === '--assistant-supervise' || arg === '--supervise') opts.assistantSupervise = true
    else if (arg === '--tui') opts.tui = true
    else if (arg === '--no-tui') opts.tui = false
    else if (arg === '--fullscreen' || arg === '-fs') opts.fullscreen = true
    else if (arg === '--no-mcp') opts.noMcp = true
    else if (arg === '--no-plugins') opts.noPlugins = true
    else if (arg === '--no-sandbox') opts.noSandbox = true
    else if (arg === '--open') opts.open = true
    else if (arg === '--show') opts.show = true
    else if (arg === '--propose') opts.propose = true
    else if (arg === '--usage') opts.usage = true
    else if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--goal-continue') opts.goalContinue = true
    else if (arg === '--force') opts.force = true
    else if (arg === '--frozen') opts.frozen = true
    else if (arg === '--replace') opts.replace = true
    else if (arg === '--yes') opts.yes = true
    else if (arg === '--json') opts.json = true
    else if (arg === '--full') opts.full = true
    else if (arg === '--include-content') opts.includeContent = true // OTLP 显式开启内容预览
    else if (arg === '--all') opts.all = true
    else if (arg === '--global') opts.global = true
    else if (arg === '--no-cache') opts.noCache = true
    else if (arg === '--manifest') opts.manifest = true
    else if (arg === '--resolve-artifacts') opts.resolveArtifacts = true
    else if (arg === '--eval') opts.eval = true
    else if (takesValue.has(arg)) {
      const value = argv[++i]
      if (value === undefined) throw new Error(`${arg} needs a value`)
      if (arg === '-p' || arg === '--print') opts.print = value
      else if (arg === '-m' || arg === '--model') opts.model = value
      else if (arg === '--base-url') opts.baseUrl = value
      else if (arg === '--api-key') opts.apiKey = value
      else if (arg === '--mode') opts.permissionMode = value
      else if (arg === '--resume') opts.resume = value
      else if (arg === '--advisor') opts.advisor = value
      else if (arg === '--cwd') opts.cwd = value
      else if (arg === '--set') opts.set = value
      else if (arg === '--provider') opts.provider = value
      else if (arg === '--max-context') opts.maxContextTokens = Number(value)
      else if (arg === '--max-tokens') opts.maxTokens = Number(value)
      else if (arg === '--local-preset' || arg === '--local-window-preset') opts.localWindowPreset = value
      else if (arg === '--prompt-profile') opts.promptProfile = value
      else if (arg === '--tool-profile') opts.toolProfile = value
      else if (arg === '--self-correction') opts.selfCorrectionMode = value
      else if (arg === '--working-memory') opts.workingMemoryMode = value
      else if (arg === '--at') opts.at = value
      else if (arg === '--axis') opts.axis = value
      else if (arg === '--thinking') opts.thinkingMode = value
      else if (arg === '--reasoning-effort') opts.reasoningEffort = value
      else if (arg === '--thinking-budget') opts.thinkingBudgetTokens = Number(value)
      else if (arg === '--schedule') opts.schedule = value
      else if (arg === '--prompt') opts.prompt = value
      else if (arg === '--interval') opts.interval = Number(value)
      else if (arg === '--id') opts.id = value
      else if (arg === '--port') opts.port = Number(value)
      else if (arg === '--host') opts.host = value
      else if (arg === '--acp-token') opts.acpToken = value
      else if (arg === '--token') opts.token = value
      else if (arg === '--from') opts.from = value
      else if (arg === '--timeout') opts.timeout = Number(value)
      else if (arg === '--turn') opts.turn = value
      else if (arg === '--out') opts.out = value
      else if (arg === '--format') opts.format = value
      else if (arg === '--split') opts.split = value
      else if (arg === '--suite') opts.suite = value
      else if (arg === '--models') opts.models = value
      else if (arg === '--reps') opts.reps = Number(value)
      else if (arg === '--eval-id') opts.evalId = value
      else if (arg === '--timeout-ms') opts.timeoutMs = Number(value)
      else if (arg === '--rollback') opts.rollback = value
      else if (arg === '--to') opts.to = value
      else if (arg === '--days') opts.days = value
      else if (arg === '--sessions') opts.sessions = value
      else if (arg === '--accept') opts.accept = value
      else if (arg === '--reject') opts.reject = value
      else if (arg === '--reopen') opts.reopen = value
      else if (arg === '--note') opts.note = value
      else if (arg === '--kind') opts.kind = value
      else if (arg === '--session') opts.session = value
      else if (arg === '--stage') opts.stage = value
      else if (arg === '--limit') opts.limit = Number(value)
      else if (arg === '--max-chars') opts.maxChars = Number(value)
      else if (arg === '--question') opts.question = value
      else if (arg === '--chunk-tokens') opts.chunkTokens = Number(value)
      else if (arg === '--parallel') opts.parallel = Number(value)
      else if (arg === '--max-chunks') opts.maxChunks = Number(value)
      else if (arg === '--only') opts.only = value
      else if (arg === '--ranges') opts.ranges = value
      else if (arg === '--goal') opts.goal = value
      else if (arg === '--goal-turns') opts.goalTurns = Number(value)
      else if (arg === '--goal-tokens') opts.goalTokens = Number(value)
      else if (arg === '--max-continues') opts.maxContinues = Number(value)
      else if (arg === '--notes') opts.notes = value
      else if (arg === '--prerelease-id') opts.prereleaseId = value
      else if (arg === '--attach') opts.attachments = [...(opts.attachments ?? []), value]
      else if (arg === '--allow-unattended') {
        // 允许重复传或逗号分隔：--allow-unattended acceptEdits --allow-unattended bypassPermissions
        opts.allowUnattended = [...(opts.allowUnattended ?? []), value]
      }
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else {
      opts._.push(arg)
    }
  }
  return opts
}

function printAsk(question) {
  if (!isInteractiveHost()) {
    process.stdout.write(`${question} > (non-interactive input: denied)\n`)
    return Promise.resolve('n')
  }
  process.stdout.write(`${COLORS.permission}${question}${COLORS.reset} > `)
  return readOneLine()
}

// --goal-continue 是宿主循环：先确认有目标，再把上限与"这是无人值守"打到 stderr。
// 权限仍由入口闸门把关（-p 是无人值守宿主，高权限模式必须显式 --allow-unattended），
// 这里不会新增授权面，loop 里每一次续跑都会写 goal_continue 账本事件。
async function runWithGoal(agent, opts, prompt, { media = [] }: any = {}) {
  try {
    if (!opts.goalContinue) return await agent.send(prompt, { media })
    const [{ runGoalLoop }, { DEFAULT_GOAL_CONTINUES }] = await Promise.all([
      import('./goal-loop.ts'),
      import('../core/goal.ts'),
    ])
    const parsed = Number(opts.maxContinues)
    const maxContinues = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_GOAL_CONTINUES
    if (!agent.goalObject) {
      throw new Error('--goal-continue 需要目标：加 --goal "<objective>"，或续跑一个有目标的会话')
    }
    process.stderr.write(`[goal] auto-continue enabled (max ${maxContinues} rounds, unattended=${agent.unattended})\n`)
    return await runGoalLoop(agent, prompt, {
      maxContinues,
      media,
      onContinue: ({ index, max }) => process.stderr.write(`[goal] continuing ${index}/${max}\n`),
    })
  } finally {
    await agent.close().catch(error => process.stderr.write(`[otel] ${error.message}\n`))
  }
}

// 无人值守授权只来自显式开关，不读配置文件：配置里的 permissionMode 是全局的，
// 一旦在里面写"允许 bypass"，cron / 管道 / 子代理会一起变成全自动，没人看得见。
function grantFromOpts(opts) {
  return parseUnattendedGrant(opts.allowUnattended ?? [])
}

// --goal 是显式的宿主声明：目标挂在会话文件里，后续 cron / --resume 续跑看到的是同一份真相。
// 它本身不触发自动续跑——续跑仍然由宿主（人在场或 cron）发起，权限照旧走入口闸门。
async function applyGoalFromOpts(agent, opts) {
  if (!opts.goal) return null
  const goal = await agent.setGoal({
    objective: opts.goal,
    maxTurns: opts.goalTurns ?? 0,
    maxTokens: opts.goalTokens ?? 0,
    source: 'cli --goal',
  })
  process.stdout.write(`[goal] ${goal.status}: ${goal.objective}\n`)
  return goal
}

// 一次性运行（-p / --resume）的模式闸门：授权来自本次命令行的 --allow-unattended。
// 授权必须原样交给 Agent：账本要按它留痕，子代理也只能从 Agent 继承它。
function gateOneShotMode(mode, host, allow) {
  const interactive = isInteractiveHost()
  const resolved = assertModeForHost(mode, { interactive, host, allow })
  if (!interactive && UNATTENDED_UNSAFE_MODES.includes(resolved)) {
    announceGrant({ host, mode: resolved, source: '--allow-unattended' })
  }
  return resolved
}

// 授权生效必须留痕：无人看着的时候自动批准是有人担责的决定，不能悄悄发生。
function announceGrant({ host, mode, source }) {
  process.stderr.write(`${formatUnattendedNotice({ host, mode, source })}\n`)
}

function buildConfigFrom(opts) {
  return loadConfig({
    model: opts.model,
    provider: opts.provider,
    baseUrl: opts.baseUrl,
    apiKey: opts.apiKey,
    permissionMode: opts.permissionMode,
    maxContextTokens: opts.maxContextTokens,
    ...(opts.localWindowPreset !== undefined ? localWindowPresetPatch(opts.localWindowPreset) : {}),
    ...(opts.promptProfile !== undefined ? { promptProfile: opts.promptProfile } : {}),
    ...(opts.toolProfile !== undefined ? { toolProfile: opts.toolProfile } : {}),
    ...(opts.selfCorrectionMode !== undefined ? { selfCorrectionMode: opts.selfCorrectionMode } : {}),
    ...(opts.workingMemoryMode !== undefined ? { workingMemoryMode: opts.workingMemoryMode } : {}),
    ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
    thinkingMode: opts.thinkingMode,
    reasoningEffort: opts.reasoningEffort,
    thinkingBudgetTokens: opts.thinkingBudgetTokens,
    tui: opts.tui,
    mock: opts.mock,
    assistantAutonomy: opts.assistantAutonomy,
    assistantGlobal: opts.assistantGlobal,
    assistantSupervise: opts.assistantSupervise,
  }).then(config => {
    // 助理监督开关只跟随本次 CLI 调用（或用户级配置文件），不借 --global 写回持久配置。
    if (opts.assistantGlobal) config.assistantGlobal = true
    if (opts.assistantSupervise) config.assistantSupervise = true
    // --no-sandbox 是"这一次"的决定：写进配置对象并标来源，启动提示与账本都靠它说清是谁关的。
    if (opts.noSandbox) {
      const base = typeof config.sandbox === 'string' ? { mode: config.sandbox } : (config.sandbox ?? {})
      config.sandbox = { ...base, mode: 'off', source: 'flag' }
    }
    return config
  })
}

async function runCronCommand(opts) {
  const { addJob, loadCron, runDueJobs, runJobById, latestActivityAt, resolveJobCwd, parseDuration, assertFutureAt, normalizeSchedule } = await import('./cron.ts')
  const { describeCronResult } = await import('./cron-scheduler.ts')
  const cwd = opts.cwd ? path.resolve(opts.cwd) : process.cwd()
  const action = opts._[1] ?? 'list'

  if (action === 'list') {
    const { jobs } = await loadCron()
    if (jobs.length === 0) {
      process.stdout.write('(no cron jobs)\n')
      return 0
    }
    for (const job of jobs) {
      const next = job.nextRun ? new Date(job.nextRun).toISOString() : '-'
      const idle = job.idleMs ? `\n  idle: ${job.idleMs}ms（用户安静这么久才跑，一天最多一次）` : ''
      const grant = (job.unattendedApproval ?? []).length
        ? `\n  unattendedApproval: ${JSON.stringify(job.unattendedApproval)}`
        : ''
      const kind = job.kind ? `\n  kind: ${job.kind}${job.out ? `\n  out: ${job.out}` : ''}` : ''
      const bound = job.sessionId ? `\n  session: ${job.sessionId}${job.assistant ? '（助理模式续跑闭环）' : ''}` : ''
      const goal = job.goal ? `\n  goal: ${job.goal}` : ''
      const goalLoop = job.goalContinue
        ? `\n  goalContinue: on（最多 ${job.maxContinues ?? '20'} 轮，无人值守，靠 job 授权放行）`
        : ''
      const pending = job.pendingRun
        ? `\n  pendingRun: ${new Date(job.pendingRun.requestedAt).toISOString()}`
        : ''
      const deadline = job.deadline ? `\n  deadline: ${new Date(job.deadline).toISOString()}` : ''
      const model = job.model ? `\n  model: ${job.model}` : ''
      const permission = job.permissionMode ? `\n  permissionMode: ${job.permissionMode}` : ''
      const schedule = job.schedule ? JSON.stringify(job.schedule) : '(空闲触发)'
      const workspace = job.cwd ? `\n  cwd: ${job.cwd}` : ''
      process.stdout.write(
        `${job.id}${job.name ? `  ${job.name}` : ''}  enabled=${job.enabled !== false}  next=${next}\n  schedule: ${schedule}${idle}${workspace}\n  prompt: ${job.prompt ?? '(内置任务，无 prompt)'}${kind}${bound}${goal}${goalLoop}${pending}${deadline}${model}${permission}${grant}\n`,
      )
    }
    return 0
  }

  const grantOnlyId = action === 'grant'
    ? String(opts._[2] || opts.id || '').trim()
    : action === 'add' && opts.id && !opts.schedule && !opts.idle ? String(opts.id).trim() : ''
  if (grantOnlyId) {
    const approval = grantFromOpts(opts)
    if (!approval.length) throw new Error('cron grant 需要 --allow-unattended <acceptEdits|bypassPermissions>')
    const mode = opts.permissionMode ?? (approval.includes('bypassPermissions') ? 'bypassPermissions' : approval.includes('acceptEdits') ? 'acceptEdits' : null)
    const { setJobGrant } = await import('./cron-grant.ts')
    await setJobGrant(grantOnlyId, { approval, mode })
    process.stdout.write(`Granted ${grantOnlyId}: mode=${mode ?? '(unchanged)'}, unattendedApproval=${JSON.stringify(approval)}（仅更新授权，原任务内容与排期未改动）\n`)
    return 0
  }

  if (action === 'add') {
    // 空闲任务没有固定时刻：--idle 30m 表示"用户安静 30 分钟后跑，一天最多一次"。
    const idleMs = opts.idle ? parseDuration(String(opts.idle)) : null
    if (!opts.schedule && !idleMs) throw new Error('cron add needs --schedule（或用 --idle 30m 做空闲触发）')
    if (!opts.kind && !opts.prompt) throw new Error('cron add needs --prompt (or --kind memory-consolidate | memory-mirror | skill-propose | profile-refresh)')
    // 授权跟着任务走：写在 cron.json 里，list 能看见，改任务就能撤销。
    const unattendedApproval = grantFromOpts(opts)
    // 过去的一次性时刻拒绝放在用户 CLI 入口；底层 addJob 保留 past-at 立即到期能力供补跑与内部测试使用。
    if (opts.schedule) assertFutureAt(normalizeSchedule(opts.schedule))
    const job: any = await addJob({
      id: opts.id,
      schedule: opts.schedule,
      idleMs,
      prompt: opts.prompt,
      // 记住登记时所在的工作区；之后从别的目录运行 daemon 也能找到绑定会话与文件。
      cwd,
      kind: opts.kind ?? null, out: opts.out ?? null,
      sessionId: opts.session ?? null,
      goal: opts.goal ?? null,
      goalContinue: opts.goalContinue === true,
      maxContinues: opts.maxContinues ?? null,
      assistant: opts.assistant === true,
      unattendedApproval,
      // --mode 写进任务而不是只作用于当前进程：否则 --allow-unattended 授权的任务仍按
      // 全局/默认档位跑，写文件与跑命令在无人值守下会被拒。
      permissionMode: opts.permissionMode ?? null,
      turnTokenBudget: opts.tokenBudget ?? null,
      turnCostBudget: opts.costBudget ?? null,
      turnTimeBudgetMs: opts.timeBudgetMs ?? null,
    })
    const next = job.nextRun ? new Date(job.nextRun).toISOString() : `空闲 ${job.idleMs}ms 后（一天最多一次）`
    process.stdout.write(`Added ${job.id}, next run ${next}\n`)
    const kindNote = job.kind === 'memory-mirror'
      ? `，镜像输出到 ${job.out ?? '~/.geini/memory-mcp.jsonl'}`
      : job.kind === 'profile-refresh'
        ? '，只刷新 ~/.geini/USER.md 的近期活动段'
        : '，只产出候选，不写 memory.md'
    if (job.kind) process.stdout.write(`  内置任务：${job.kind}（不跑模型${kindNote}）\n`)
    if (job.idleMs) process.stdout.write('  空闲触发：用户安静满这个时长才跑；当天跑过就不再跑\n')
    if (job.sessionId) {
      process.stdout.write(
        `  绑定会话：${job.sessionId}${job.assistant ? '（助理模式，下一次触发会 carryCycle 接上未完成的闭环）' : ''}\n`,
      )
    }
    if (unattendedApproval.length) {
      process.stdout.write(
        `  无人值守授权：${unattendedApproval.join(', ')}（仅对该任务生效，permissionMode 为对应模式时才会放行）\n`,
      )
    }
    return 0
  }

  if (!['run', 'run-due', 'daemon'].includes(action)) {
    throw new Error(`unknown cron action "${action}"`)
  }

  const [{ createCronRunner }, { createRuntime, shutdownRuntime }] = await Promise.all([
    import('./cron-runner.ts'),
    import('./runtime.ts'),
  ])
  const config = await buildConfigFrom(opts)
  const runtime = await createRuntime({ cwd, enableMcp: !opts.noMcp, enablePlugins: !opts.noPlugins })
  const run = createCronRunner({ getConfig: () => config, getRuntime: () => runtime, cwd })

  try {
    if (action === 'run') {
      const id = opts._[2]
      if (!id) throw new Error('cron run needs a job id')
      const result = await runJobById({ id, run })
      process.stdout.write(`[cron ${id}] done in ${result.durationMs}ms\n`)
      return 0
    }

    if (action === 'run-due') {
      const results = await runDueJobs({
        run,
        lastActivityAt: async job => latestActivityAt(await resolveJobCwd(job, { fallbackCwd: cwd })),
      })
      if (results.length === 0) process.stdout.write('(nothing due)\n')
      else process.stdout.write(results.map(r => `[cron ${r.id}] ${describeCronResult(r)}`).join('\n') + '\n')
      // 只有真正执行失败的算失败退出码；busy 入队、队列过期跳过与宿主关闭中止都不是执行失败。
      const failed = results.some(r => !r.ok && !r.aborted && r.queued !== 'busy' && !r.skipped)
      return failed ? 1 : 0
    }

    const interval = Math.max(5, opts.interval ?? 60) * 1000
    process.stdout.write(`cron daemon polling every ${interval}ms (Ctrl+C to stop)\n`)
    for (;;) {
      const results = await runDueJobs({
        run,
        lastActivityAt: async job => latestActivityAt(await resolveJobCwd(job, { fallbackCwd: cwd })),
      })
      for (const result of results) {
        process.stdout.write(`[cron ${result.id}] ${describeCronResult(result)}\n`)
      }
      await new Promise(resolve => setTimeout(resolve, interval))
    }
  } finally {
    await shutdownRuntime(runtime)
  }
}

function parseChunkOnly(value) {
  if (!value) return null
  const ids = String(value).split(',').map(item => item.trim()).filter(Boolean)
  return ids.length > 0 ? ids : null
}

function parseLineRanges(value) {
  if (!value) return null
  const ranges = []
  for (const raw of String(value).split(',')) {
    const item = raw.trim()
    if (!item) continue
    const match = item.match(/^(\d+)\s*-\s*(\d+)$/)
    if (!match) throw new Error(`--ranges 需要"起-止"形式（如 1-400），收到 "${item}"`)
    ranges.push({ start: Number(match[1]), end: Number(match[2]) })
  }
  return ranges.length > 0 ? ranges : null
}

async function runDigestCommand(opts) {
  const target = opts._[1]
  if (!target) throw new Error('geini digest needs a file path (geini digest <file> [--question "..."])')
  const cwd = opts.cwd ? opts.cwd : process.cwd()
  const file = path.resolve(cwd, target)
  const { runDigest } = await import('./digest.ts')
  const options = {
    file,
    question: opts.question ?? '',
    chunkTokens: Number(opts.chunkTokens) > 0 ? Number(opts.chunkTokens) : undefined,
    parallel: Number(opts.parallel) > 0 ? Number(opts.parallel) : undefined,
    maxChunks: Number(opts.maxChunks) > 0 ? Number(opts.maxChunks) : undefined,
    only: parseChunkOnly(opts.only),
    ranges: parseLineRanges(opts.ranges),
  }

  // 清单不需要模型：导出分块表给外部检索时不该要求 API key。
  if (opts.manifest) {
    const outcome = await runDigest({ ...options, manifestOnly: true })
    const text = `${JSON.stringify(outcome.manifest, null, 2)}\n`
    if (opts.out) {
      const { writeFile } = await import('node:fs/promises')
      const outFile = path.resolve(cwd, opts.out)
      await writeFile(outFile, text, 'utf8')
      process.stdout.write(`分块清单已写入 ${outFile}（${outcome.manifest.chunks.length} 块）\n`)
    } else {
      process.stdout.write(text)
    }
    return 0
  }

  const [{ Agent }, { Session }, { createRuntime, shutdownRuntime }] = await Promise.all([
    import('./agent.ts'),
    import('./session.ts'),
    import('./runtime.ts'),
  ])
  const config = await buildConfigFrom(opts)
  const runtime = await createRuntime({ cwd, enableMcp: !opts.noMcp, enablePlugins: !opts.noPlugins })
  const allow = grantFromOpts(opts)
  const mode = assertModeForHost(config.permissionMode ?? 'default', {
    interactive: isInteractiveHost(),
    host: 'geini digest',
    allow,
  })
  if (UNATTENDED_UNSAFE_MODES.includes(mode)) {
    announceGrant({ host: 'geini digest', mode, source: '本次命令行的 --allow-unattended' })
  }

  try {
    const agent = new Agent({
      config,
      cwd,
      session: new Session(cwd),
      runtime,
      mode,
      unattended: !isInteractiveHost(),
      unattendedGrant: allow,
      output: () => {},
      rawOutput: () => {},
      ask: async () => 'n',
    })
    await agent.init()
    const outcome = await runDigest({
      ...options,
      spawn: spawnOptions => agent.spawnSubAgent(spawnOptions),
      logLedger: (event, data) => agent.logLedger(event, data),
    })
    process.stdout.write(opts.json ? `${JSON.stringify(outcome, null, 2)}\n` : `${outcome.text}\n`)
    // 退出码要如实反映"有没有真的消化完"：失败块或超限拒绝都算没完成，
    // 脚本里 geini digest ... && 下一步 不能在什么都没读的情况下继续。
    if (outcome.status !== 'ok') process.exitCode = 1
    return outcome.status === 'ok' ? 0 : 1
  } finally {
    await shutdownRuntime(runtime)
  }
}

async function runAcpCommand(opts) {
  const { acpRunnersFile, defaultOctopRunnersFile, findRunner, importAcpRunners, loadAcpRunners, removeAcpRunner } = await import('./acp-runners.ts')
  const cwd = opts.cwd ? opts.cwd : process.cwd()
  const action = opts._[1]
  const acpToken = opts.acpToken ?? process.env.GEINI_ACP_TOKEN ?? null

  if (action === 'call') {
    const url = opts._[2]
    const prompt = opts._[3] ?? opts.prompt
    if (!url || !prompt) throw new Error('acp call needs <url> "<prompt>"')

    const { AcpClient } = await import('./acp.ts')
    const client = new AcpClient({ url, token: acpToken })
    let streamed = false
    const result = await client.run(prompt, {
      stream: true,
      onUpdate: text => {
        streamed = true
        process.stdout.write(text)
      },
    })
    if (!streamed && result.text) process.stdout.write(result.text)
    process.stdout.write('\n')
    return 0
  }

  if (action === 'agents' || action === 'list') {
    const loaded = await loadAcpRunners()
    if (opts.json) {
      process.stdout.write(JSON.stringify({ file: loaded.file, runners: loaded.runners }, null, 2) + '\n')
      return 0
    }
    if (loaded.runners.length === 0) {
      process.stdout.write(`(no local runners) 配置位置：${loaded.file}\n`)
      process.stdout.write(`可先导入：geini acp import（默认读 ${defaultOctopRunnersFile()}）\n`)
      return 0
    }
    const lines = loaded.runners.map(runner => {
      const state = runner.enabled ? 'enabled ' : 'disabled'
      const approve = runner.autoApprove ? 'autoApprove' : 'ask'
      const shownArgs = runner.args.length ? ` ${runner.args.join(' ')}` : ''
      return `${state}  ${runner.name.padEnd(12)} ${runner.command}${shownArgs}  [${approve}]`
    })
    process.stdout.write(`${lines.join('\n')}\n配置文件：${loaded.file}\n`)
    return 0
  }

  if (action === 'import') {
    const names = opts._.slice(2)
    const result = await importAcpRunners({
      source: opts.from ?? defaultOctopRunnersFile(),
      target: acpRunnersFile(),
      names: names.length ? names : null,
      merge: opts.replace !== true,
    })
    process.stdout.write(`从 ${result.source} 导入 ${result.imported.length} 个 runner → ${result.target}\n`)
    for (const runner of result.imported) {
      process.stdout.write(`  ${runner.name}${runner.enabled ? '' : '（disabled，导入后仍保持禁用）'}${runner.autoApprove ? '（autoApprove）' : ''}\n`)
    }
    for (const skip of result.skipped) process.stdout.write(`  跳过 ${skip.name}：${skip.reason}\n`)
    process.stdout.write(`现有 runner：${result.runners.map(runner => runner.name).join(', ') || '(none)'}\n`)
    process.stdout.write('提示：远端 agent 需要改文件时，在该 runner 上设 "autoApprove": true，否则写操作会被拒绝。\n')
    return 0
  }

  if (action === 'run') {
    const name = opts._[2]
    const prompt = opts._[3] ?? opts.prompt
    if (!name || !prompt) throw new Error('acp run needs <name> "<prompt>"')
    const loaded = await loadAcpRunners()
    const runner = findRunner(loaded.runners, name)
    const { runAcpRunner } = await import('./acp-stdio-client.ts')
    let streamed = false
    const result = await runAcpRunner(runner, prompt, {
      cwd: opts.cwd,
      timeoutMs: opts.timeout,
      onUpdate: text => {
        streamed = true
        process.stdout.write(text)
      },
      onTool: update => {
        process.stderr.write(`  [${update.kind ?? 'tool'}] ${update.title ?? ''} ${update.status ?? ''}\n`)
      },
    }).catch(error => {
      // 远端 agent 的 stderr 往往是唯一能看懂的失败原因（登录过期、进入 TUI 等）。
      if (error.stderr?.trim()) process.stderr.write(`runner "${name}" stderr：\n${error.stderr.trim()}\n`)
      throw error
    })
    if (!streamed && result.text) process.stdout.write(result.text)
    process.stdout.write(`\n[${result.agent}] ${result.stopReason}\n`)
    return 0
  }

  if (action === 'remove') {
    const name = opts._[2]
    if (!name) throw new Error('acp remove needs <name>')
    const result = await removeAcpRunner(name)
    process.stdout.write(`已删除 ${result.removed}，配置：${result.file}\n`)
    return 0
  }

  if (action === 'serve') {
    // 静默忽略会让使用者以为授权生效了；ACP 是远程执行面，这里明确拒绝。
    if ((opts.allowUnattended ?? []).length) {
      throw new Error(
        'geini acp 不接受 --allow-unattended：ACP 服务的提问通道恒为拒绝，' +
          '授权它等于把任意命令执行交给 token 持有者。需要无人值守自动批准请用 cron 任务或 -p。',
      )
    }
    const [{ createAcpServer }, { createRuntime, shutdownRuntime }] = await Promise.all([
      import('./acp.ts'),
      import('./runtime.ts'),
    ])
    const config = await buildConfigFrom(opts)
    const runtime = await createRuntime({
      cwd,
      enableMcp: !opts.noMcp,
      enablePlugins: !opts.noPlugins,
    })
    try {
      const server: any = await createAcpServer({
        cwd,
        config,
        runtime,
        mode: config.permissionMode ?? 'default',
        host: opts.host ?? '127.0.0.1',
        port: opts.port ?? 8765,
        token: acpToken,
      })
      process.stdout.write(`ACP agent listening on ${server.url}${acpToken ? ' (token required)' : ''}\n`)
      await new Promise<void>(resolve => {
        const done = () => {
          process.off('SIGINT', stop)
          process.off('SIGTERM', stop)
          resolve()
        }
        const stop = () => {
          server.close().then(done, error => {
            process.stderr.write(`ACP shutdown failed: ${error.message}\n`)
            done()
          })
        }
        process.once('SIGINT', stop)
        process.once('SIGTERM', stop)
      })
      return 0
    } finally {
      await shutdownRuntime(runtime)
    }
  }

  if (action === 'stdio') {
    const [{ createStdioAcpAgent }, { createRuntime, shutdownRuntime }] = await Promise.all([
      import('./acp-stdio.ts'),
      import('./runtime.ts'),
    ])
    const config = await buildConfigFrom(opts)
    const runtime = await createRuntime({
      cwd,
      enableMcp: !opts.noMcp,
      enablePlugins: !opts.noPlugins,
    })
    try {
      const agent = createStdioAcpAgent({
        cwd,
        config,
        runtime,
        mode: config.permissionMode ?? 'default',
      })
      const onSignal = () => agent.close()
      process.once('SIGINT', onSignal)
      process.once('SIGTERM', onSignal)
      try {
        process.stderr.write('geini ACP agent ready on stdio\n')
        await agent.closed
      } finally {
        process.off('SIGINT', onSignal)
        process.off('SIGTERM', onSignal)
      }
      return 0
    } finally {
      await shutdownRuntime(runtime)
    }
  }

  throw new Error(`unknown acp action "${action ?? ''}" (use serve, stdio, call, agents, import, run or remove)`)
}

// geini memory 命令层已抽到 memory-command.ts；这里保留同名导出给既有调用方与测试。
export { runMemoryCommand } from './memory-command.ts'


function waitForServerStop(server) {
  return new Promise(resolve => {
    const stop = () => {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
      server.close().then(resolve, resolve)
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
}

async function runWebCommand(opts) {
  const [{ startWebServer, WEB_PORT_SCAN_LIMIT }, { createRuntime, shutdownRuntime }, { hyperlink, openBrowser }] = await Promise.all([
    import('./web-server.ts'),
    import('./runtime.ts'),
    import('./browser.ts'),
  ])
  const cwd = opts.cwd ? opts.cwd : process.cwd()
  const config = await buildConfigFrom(opts)
  const token = opts.token ?? process.env.GEINI_WEB_TOKEN ?? null
  let runtime = null
  const host = opts.host ?? '127.0.0.1'
  // 没写 --port 时用默认端口，被占用就顺延到下一个可用端口；显式 --port 保持严格（脚本/WebView 需要确定地址）。
  const port = opts.port ?? 8687
  const fallbackPorts = opts.port == null

  const ready = createRuntime({
    cwd,
    enableMcp: !opts.noMcp,
    enablePlugins: !opts.noPlugins,
  }).then(value => {
    runtime = value
    return value
  })

  try {
    let server
    try {
      server = await startWebServer({
        cwd,
        config,
        runtime: null,
        runtimeReady: ready,
        host,
        port,
        fallbackPorts,
        token,
      })
    } catch (error) {
      if (error?.code !== 'EADDRINUSE') throw error
      if (fallbackPorts) {
        const lastPort = Math.min(port + WEB_PORT_SCAN_LIMIT - 1, 65535)
        const range = lastPort > port ? `${port}-${lastPort}` : String(port)
        process.stderr.write(`端口 ${range} 都已被占用（EADDRINUSE）。\n`)
        process.stderr.write('  可以用 --port 指定其他端口，例如：geini web --port ' + Math.min(port + 1, 65535) + '\n')
        return 1
      }
      const url = `http://${host}:${port}`
      process.stderr.write(`端口 ${port} 已被占用（EADDRINUSE）：${hyperlink(url)}\n`)
      process.stderr.write('  已经有 geini web 在这个端口上。想开新的：geini web --port ' + (port + 1) + '\n')
      if (opts.open) openBrowser(url)
      return 1
    }
    if (fallbackPorts && port > 0 && server.port !== port) {
      process.stderr.write(`默认端口 ${port} 已被占用，已自动改用 ${server.port}。\n`)
    }
    const browserUrl = token ? `${server.url}/?token=${encodeURIComponent(token)}` : server.url
    process.stdout.write(
      `geini web listening on ${hyperlink(browserUrl)}${token ? ' (token required)' : ''}\n`,
    )
    process.stdout.write('页面已可打开；工具与 MCP 在后台加载。按 Ctrl+C 停止。\n')
    if (opts.open) openBrowser(browserUrl)
    await waitForServerStop(server)
    return 0
  } finally {
    try {
      await shutdownRuntime(await ready)
    } catch {
    }
  }
}

// 版本子命令：show 只读展示，check 校验 package.json 与 CHANGELOG 一致，
// bump 与 scripts/version.ts 共用同一套递增逻辑，避免两处规则漂移。
async function runVersionCommand(opts) {
  const first = opts._[1]
  const shorthandRelease = first && RELEASE_TYPES.includes(first) ? first : null
  const hasBumpFlags = Boolean(opts.set || opts.tag || opts.notes || opts.prereleaseId)
  const action = first ?? 'show'
  const wantsShow = (action === 'show' || action === 'current') && !hasBumpFlags
  if (wantsShow) {
    const info = getAppInfo()
    if (opts.json) process.stdout.write(`${JSON.stringify(info, null, 2)}\n`)
    else process.stdout.write(`${versionLine()}\nnode ${info.node}\npackage ${info.package}\n`)
    return 0
  }
  if (action === 'check') {
    const report = checkVersionConsistency()
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    } else {
      for (const item of report.checks) {
        process.stdout.write(`${item.ok ? 'ok  ' : 'FAIL'} ${item.name}: ${item.detail}\n`)
      }
      process.stdout.write(report.ok ? 'version check passed\n' : 'version check failed\n')
    }
    return report.ok ? 0 : 1
  }
  // 三种写法等价：version bump patch / version patch / version --set 1.0.0 --tag。
  const bumpMode = action === 'bump' || Boolean(shorthandRelease) || ((action === 'show' || action === 'current') && hasBumpFlags)
  if (bumpMode) {
    const release = action === 'bump' ? (opts._[2] ?? null) : shorthandRelease
    if (!release && !opts.set) {
      throw new Error('用法：geini version bump <patch|minor|major|prerelease>，或 geini version --set <x.y.z>')
    }
    const result = bumpProjectVersion({
      release,
      set: opts.set ?? null,
      prereleaseId: opts.prereleaseId ?? '',
      notes: opts.notes ?? '',
      dryRun: opts.dryRun === true,
      tag: opts.tag === true,
    })
    const tag = result.tag
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ ok: true, from: result.from, to: result.to, dryRun: result.dryRun, tag }, null, 2)}\n`)
    } else {
      process.stdout.write(`${result.dryRun ? 'would bump' : 'bumped'} ${result.from} → ${result.to}\n`)
      if (tag) process.stdout.write(tag.dryRun ? `  [dry-run] ${tag.command}\n` : `  tagged ${tag.tag}\n`)
      else if (!result.dryRun) {
        const lock = result.lockFile ? ' + package-lock.json' : ''
        process.stdout.write(`  updated package.json + CHANGELOG.md${lock}; commit and tag v${result.to} when ready\n`)
      }
    }
    return 0
  }
  throw new Error(`未知的 version 子命令 "${action}"：可用 show | check | bump | ${RELEASE_TYPES.join(' | ')}`)
}

export async function main(argv) {
  const opts: any = parseArgs(argv)
  if (opts.help) {
    process.stdout.write(HELP)
    return 0
  }
  if (opts.version) {
    if (opts.json) process.stdout.write(`${JSON.stringify(getAppInfo(), null, 2)}\n`)
    else process.stdout.write(`${versionLine()}\n`)
    return 0
  }
  if (opts.attachments?.length && (!opts.print || (opts._[0] && !['fork', 'assistant'].includes(opts._[0])))) {
    throw new Error('--attach 目前只能与 -p/--print（普通或助理模式）一起使用，其他子命令暂不支持')
  }

  if (opts.permissionMode && !MODES.includes(opts.permissionMode)) {
    throw new Error(`--mode must be one of: ${MODES.join(', ')}`)
  }
  if (opts.provider && !PROVIDERS.includes(opts.provider)) {
    throw new Error(`--provider must be one of: ${PROVIDERS.join(', ')}`)
  }

  const sub = opts._[0]

  if (sub === 'version') {
    return runVersionCommand(opts)
  }

  // -ast 只在"没有子命令"时是助理模式开关：cron add --assistant 指的是"这个任务跑助理模式"，
  // 不该把整个进程变成 Router。
  if (sub === 'assistant' || (opts.assistant && !sub)) {
    const { runAssistantCommand } = await import('./assistant-cli.ts')
    return runAssistantCommand({ opts, buildConfig: buildConfigFrom })
  }

  if (sub === 'install') {
    const { installGeiniCommand } = await import('./install.ts')
    const repoRoot = fileURLToPath(new URL('..', import.meta.url))
    const result = await installGeiniCommand({
      repoRoot,
      log: text => process.stdout.write(text + '\n'),
      force: true,
    })
    if (!result.ok) process.exitCode = 1
    return result.ok ? 0 : 1
  }

  if (sub === 'config') {
    const { runConfigCommand } = await import('./config-command.ts')
    return runConfigCommand(opts)
  }

  if (sub === 'sessions') {
    const { Session } = await import('./session.ts')
    const cwd = opts.cwd ? opts.cwd : process.cwd()
    const list = await Session.list(cwd)
    process.stdout.write(list.length ? list.join('\n') + '\n' : '(no sessions)\n')
    return 0
  }

  // 分叉只写一个新会话文件然后落到普通 --resume 流程：原会话不动，回滚就是删掉新 id。
  if (sub === 'fork') {
    const source = opts._[1]
    if (!source) throw new Error('geini fork needs a session id (geini sessions to list them)')
    const { Session } = await import('./session.ts')
    const cwd = opts.cwd ? opts.cwd : process.cwd()
    const forked = await Session.fork(cwd, source, { turn: opts.turn ?? null })
    const cut = forked.turn === null ? '完整历史' : `停在第 ${forked.turn} 轮结束处`
    process.stdout.write(`Forked ${source} → ${forked.id}（${cut}，${forked.events}/${forked.total} 条事件）\n`)
    opts.resume = forked.id
  }

  // rewind 就地截断会话（id 不变，可以接着用），原文件先整份备份；
  // fork 是非破坏性分叉，二者互补：想留两条线用 fork，想"退回到第 n 轮重来"用 rewind。
  if (sub === 'rewind') {
    const id = String(opts._[1] ?? '').trim()
    if (!id) throw new Error('geini rewind needs a session id (geini sessions to list them)')
    if (opts.turn === undefined || opts.turn === null) {
      throw new Error('geini rewind needs --turn <n>：保留前 n 轮，其余截断')
    }
    const { Session } = await import('./session.ts')
    const cwd = opts.cwd ? opts.cwd : process.cwd()
    const found = await Session.findWorkspace(id, { currentCwd: cwd })
    if (!found) throw new Error(`找不到会话 ${id}`)
    const outcome = await Session.rewind(found.workspace ?? cwd, id, { turn: opts.turn })
    process.stdout.write(`Rewound ${id} → 保留前 ${outcome.turn} 轮（删掉 ${outcome.removed} 条事件）\n`)
    process.stdout.write(`  备份：${outcome.backup}\n`)
    process.stdout.write('  注意：待办、目标与熔断状态反映的是回滚前的状态；需要就手动调整。\n')
    return 0
  }

  if (sub === 'plugin' || sub === 'plugins') {    const { runPluginCommand } = await import('./plugin-command.ts')
    return runPluginCommand(opts)
  }

  if (sub === 'cron') {
    return runCronCommand(opts)
  }

  if (sub === 'digest') {
    return runDigestCommand(opts)
  }

  if (sub === 'acp') {
    return runAcpCommand(opts)
  }

  if (sub === 'web') {
    return runWebCommand(opts)
  }

  if (sub === 'memory') {
    const { runMemoryCommand: runMemory } = await import('./memory-command.ts')
    return runMemory(opts)
  }

  if (sub === 'profile') {
    const { runProfileCommand } = await import('./profile-command.ts')
    return runProfileCommand(opts)
  }

  if (sub === 'skill') return (await import('./skill-command.ts')).runSkillReviewCommand(opts)

  if (sub === 'policy') return (await import('./policy-command.ts')).runPolicyCommand(opts)

  if (sub === 'dataset') return (await import('./dataset-command.ts')).runDatasetCommand(opts)

  if (sub === 'eval') return (await import('./eval-command.ts')).runEvalCommand(opts)

  if (sub === 'insights') {
    const { runInsightsCommand } = await import('./insights.ts')
    return runInsightsCommand(opts._[1] ?? 'show', opts)
  }

  if (sub === 'why' || sub === 'replay') {
    if (opts.format && !['why', 'md', 'patch', 'json', 'otlp'].includes(opts.format)) {
      throw new Error('--format must be one of: why, md, patch, json, otlp')
    }
    const { runLedgerCommand } = await import('./ledger.ts')
    return runLedgerCommand(sub, opts)
  }

  const config = await buildConfigFrom(opts)
  const cwd = opts.cwd ? opts.cwd : process.cwd()

  const [{ Agent }, { Session }, { createRuntime, shutdownRuntime }] = await Promise.all([
    import('./agent.ts'),
    import('./session.ts'),
    import('./runtime.ts'),
  ])
  const runtime = await createRuntime({
    cwd,
    enableMcp: !opts.noMcp,
    enablePlugins: !opts.noPlugins,
  })

  try {
    // 大多数用户不会自己写档案：首次交互启动时按本机实测补一份。
    if (!opts.print) {
      try {
        const { ensureUserProfile } = await import('./user-profile.ts')
        const ensured = await ensureUserProfile({ cwd, runtime })
        if (ensured.created) {
          process.stdout.write(`[profile] generated ${ensured.file} from this machine (geini profile to refresh)\n`)
        }
      } catch (error) {
        process.stdout.write(`[profile] auto-generate failed: ${error.message} (run geini profile to retry)\n`)
      }
    }

    const runInteractive = async () =>
      config.tui && isInteractiveHost()
        ? (await import('./tui.ts')).runTui({ config, cwd, runtime, resumeSessionId: opts.resume, fullscreen: opts.fullscreen === true, advisor: opts.advisor })
        : (await import('./repl.ts')).runRepl({ config, cwd, runtime, resumeSessionId: opts.resume, advisor: opts.advisor })

    if (opts.resume) {
      const messages = await Session.resumeMessages(cwd, opts.resume)
      if (messages.length === 0) throw new Error(`No messages in session ${opts.resume}`)
      const session = new Session(cwd, { id: opts.resume })
      const allow = grantFromOpts(opts)
      const agent = new Agent({
        config,
        cwd,
        session,
        runtime,
        mode: gateOneShotMode(config.permissionMode ?? 'default', 'geini -p', allow),
        unattended: !isInteractiveHost(),
        unattendedGrant: allow,
        output: text => process.stdout.write(text + '\n'),
        rawOutput: text => process.stdout.write(text),
        ask: printAsk,
      })
      await agent.init()
      const { applyAdvisorOption } = await import('./advisor.ts')
      await applyAdvisorOption(agent, opts.advisor)
      agent.restoreMessages(messages)
      await applyGoalFromOpts(agent, opts)
      process.stdout.write(`Resumed session ${opts.resume} (${messages.length} messages)\n`)
      if (opts.print) {
        const media = opts.attachments?.length
          ? await (await import('./media.ts')).mediaReferencesFromPaths(opts.attachments, cwd)
          : []
        await runWithGoal(agent, opts, opts.print, { media })
        return 0
      }
      return await runInteractive()
    }

    if (opts.print) {
      const session = new Session(cwd)
      const allow = grantFromOpts(opts)
      const agent = new Agent({
        config,
        cwd,
        session,
        runtime,
        mode: gateOneShotMode(config.permissionMode ?? 'default', 'geini -p', allow),
        unattended: !isInteractiveHost(),
        unattendedGrant: allow,
        output: text => process.stdout.write(text + '\n'),
        rawOutput: text => process.stdout.write(text),
        ask: printAsk,
      })
      await agent.init()
      const { applyAdvisorOption } = await import('./advisor.ts')
      await applyAdvisorOption(agent, opts.advisor)
      await applyGoalFromOpts(agent, opts)
      const media = opts.attachments?.length
        ? await (await import('./media.ts')).mediaReferencesFromPaths(opts.attachments, cwd)
        : []
      await runWithGoal(agent, opts, opts.print, { media })
      return 0
    }

    return await runInteractive()
  } finally {
    // 会话结束顺手刷新一次经验缓存（尽力而为）：下一轮才可能用上这次学到的教训。
    try {
      const { refreshInsights } = await import('./insights.ts')
      await refreshInsights({ cwd })
    } catch {
      // 刷新失败不影响退出：经验缓存只是加速手段，不是主链路。
    }
    // 画像的近期活动段也在这里刷（只换标记段，不重探工具链；5 分钟内刚刷过会跳过）。
    try {
      const { refreshRecentActivity } = await import('./user-profile.ts')
      await refreshRecentActivity({ cwd })
    } catch {
      // 画像刷新是旁路：磁盘忙或目录不可读都不该让正常会话变成失败退出。
    }
    await shutdownRuntime(runtime)
  }
}

function readOneLine() {
  return new Promise(resolve => {
    const cleanup = () => {
      process.stdin.off('data', onData)
      process.stdin.off('end', onEnd)
      process.stdin.pause()
    }
    const onData = chunk => {
      cleanup()
      resolve(chunk.toString().trim())
    }
    const onEnd = () => {
      cleanup()
      resolve('n')
    }
    process.stdin.resume()
    process.stdin.once('data', onData)
    process.stdin.once('end', onEnd)
  })
}
