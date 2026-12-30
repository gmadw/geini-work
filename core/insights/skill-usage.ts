// 技能使用统计（纯函数）：从 digest 的 skillLoads + turn 结局里算每个技能的载入次数与失败率。
// 只依赖计数与错误签名，不碰 prompt 原文；给 skill review --usage 和"改进建议"候选当证据。

export function measureSkillUsage(digests = [], options: any = {}) {
  const table = new Map()
  const fallbackHashes = options?.skillHashes && typeof options.skillHashes === 'object' ? options.skillHashes : {}

  for (const digest of digests ?? []) {
    for (const turn of digest?.turns ?? []) {
      const rawNames = Array.isArray(turn?.skillLoads) ? turn.skillLoads : []
      const seenInTurn = new Set()
      for (const rawName of rawNames) {
        const name = String(typeof rawName === 'string' ? rawName : rawName?.name ?? '').trim()
        if (!name) continue
        const explicitSha = typeof rawName === 'object' && rawName
          ? (rawName.contentSha256 ?? rawName.sha256 ?? '')
          : (turn?.skillLoadHashes?.[name] ?? fallbackHashes[name] ?? '')
        const sha = String(explicitSha ?? '').trim()
        const key = `${name}\u0000${sha}`
        if (seenInTurn.has(key)) continue
        seenInTurn.add(key)
        let entry = table.get(key)
        if (!entry) {
          entry = {
            name,
            contentSha256: sha || null,
            uses: 0,
            turns: 0,
            successes: 0,
            failed: 0,
            stalled: 0,
            error: 0,
            unverified: 0,
            sessions: new Set(),
            errorSigs: new Map(),
            firstTs: '',
            lastTs: '',
          }
          table.set(key, entry)
        }
        entry.uses += 1
        entry.turns += 1
        if (digest.session) entry.sessions.add(digest.session)
        if (turn.ts) {
          if (!entry.firstTs || turn.ts < entry.firstTs) entry.firstTs = turn.ts
          if (turn.ts > entry.lastTs) entry.lastTs = turn.ts
        }
        // 成功：回合正常收尾（含等待后台任务的 waiting）且完成闸门没有判 unverified。
        const clean = turn.status === 'completed' && (turn.endReason === 'completed' || turn.endReason === 'waiting') && turn.gate !== 'unverified'
        if (clean) {
          entry.successes += 1
          continue
        }
        entry.failed += 1
        if (turn.endReason === 'stalled') entry.stalled += 1
        else if (turn.endReason === 'error' || turn.status === 'error') entry.error += 1
        if (turn.gate === 'unverified') entry.unverified += 1
        for (const call of turn.calls ?? []) {
          if (call?.ok === false && call.errorSig) entry.errorSigs.set(call.errorSig, (entry.errorSigs.get(call.errorSig) ?? 0) + 1)
        }
      }
    }
  }

  return [...table.values()]
    .map(entry => ({
      name: entry.name,
      contentSha256: entry.contentSha256,
      uses: entry.uses,
      turns: entry.turns,
      successes: entry.successes,
      failed: entry.failed,
      stalled: entry.stalled,
      error: entry.error,
      unverified: entry.unverified,
      failureRate: entry.turns > 0 ? Math.round((entry.failed / entry.turns) * 1000) / 1000 : 0,
      sessions: [...entry.sessions].slice(0, 5),
      errorSigs: [...entry.errorSigs.entries()]
        .map(([sig, count]) => ({ sig, count }))
        .sort((a, b) => b.count - a.count || a.sig.localeCompare(b.sig))
        .slice(0, 3),
      firstTs: entry.firstTs,
      lastTs: entry.lastTs,
    }))
    .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name) || String(a.contentSha256 ?? '').localeCompare(String(b.contentSha256 ?? '')))
}

export function renderSkillUsage(rows = []) {
  if (!rows.length) return '(no skill usage recorded in the scanned sessions)\n'
  const percent = value => `${Math.round(value * 100)}%`
  const lines = [`技能使用统计（扫描到的会话里，按载入次数排序）：`]
  for (const row of rows) {
    const version = row.contentSha256 ? ` · 版本 ${String(row.contentSha256).slice(0, 12)}` : ''
    const signals = row.errorSigs.length ? `；常见失败：${row.errorSigs.map(item => `${item.sig} ×${item.count}`).join('、')}` : ''
    lines.push(`  ${row.name}: 载入 ${row.uses} 次 / 成功 ${row.successes} / 失败 ${row.failed}（${percent(row.failureRate)}）${version}${signals}`)
  }
  lines.push('改进建议（载入 ≥3 且失败 ≥2）：geini skill review --propose')
  return `${lines.join('\n')}\n`
}