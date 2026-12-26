// `geini profile` 子命令：从 cli.ts 抽出来，给技能子命令腾出 cli.ts 的行数预算。

export async function runProfileCommand(opts) {
  const { regenerateUserProfile, previewUserProfile, loadUserProfile, userProfilePath } = await import('./user-profile.ts')
  const cwd = opts.cwd ? opts.cwd : process.cwd()
  const file = userProfilePath()

  if (opts.show || opts._[1] === 'show') {
    const content = await loadUserProfile(file)
    process.stdout.write(content ? `${content}\n` : `(no user profile at ${file}; run "geini profile")\n`)
    return 0
  }

  if (opts.json) {
    const preview = await previewUserProfile({ cwd })
    process.stdout.write(`${JSON.stringify(preview.facts, null, 2)}\n`)
    return 0
  }
  if (opts.dryRun) {
    const preview = await previewUserProfile({ cwd })
    process.stdout.write(`${preview.content}\n`)
    return 0
  }

  const result = await regenerateUserProfile({ cwd })
  const facts = result.facts
  process.stdout.write(
    [
      `profile: ${result.file}`,
      `tools: ${facts.toolchain.found.length} detected, ${facts.toolchain.missing.length} missing`,
      `workspaces: ${facts.workspaces.length}, sessions: ${facts.totalSessions}`,
      `skills: ${facts.geini.skills.length}, mcp: ${facts.geini.servers.length}, plugins: ${facts.geini.plugins.length}`,
      result.keptManual ? 'kept hand-written text outside the auto block' : 'created a new file',
      '',
    ].join('\n'),
  )
  return 0
}