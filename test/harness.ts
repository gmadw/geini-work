// 轻量测试 harness：把 check()、过滤与计数从 test/verify.js 抽出，后续按域拆套件时共用。
// 注意：verify.js 内仍有顺序共享 fixture（root/ctx）；过滤只适合独立前缀，完整回归请不带参数运行。

export function parseFilter(argv = [], env: any = {}) {
  const args = Array.isArray(argv) ? argv : []
  for (let index = 0; index < args.length; index += 1) {
    const arg = String(args[index] ?? '')
    if (arg === '--filter' || arg === '--grep') return String(args[index + 1] ?? '').trim()
    if (arg.startsWith('--filter=')) return arg.slice('--filter='.length).trim()
    if (arg.startsWith('--grep=')) return arg.slice('--grep='.length).trim()
  }
  return String(env?.GEINI_VERIFY_FILTER ?? '').trim()
}

export function matchesFilter(name, filter = '') {
  const pattern = String(filter ?? '').trim()
  if (!pattern) return true
  const label = String(name ?? '')
  const regex = pattern.match(/^\/(.+)\/([a-z]*)$/i)
  if (regex) {
    try {
      return new RegExp(regex[1], regex[2]).test(label)
    } catch {
      // 非法正则退回子串匹配，避免一个笔误让整个测试入口静默失败。
    }
  }
  const needles = pattern.split('|').map(part => part.trim().toLowerCase()).filter(Boolean)
  if (needles.length === 0) return true
  const haystack = label.toLowerCase()
  return needles.some(needle => haystack.includes(needle))
}

export function createChecker({ filter = parseFilter(process.argv.slice(2), process.env), log = console.log } = {}) {
  let passed = 0
  let failed = 0
  let skipped = 0

  function check(name, fn) {
    if (!matchesFilter(name, filter)) {
      skipped += 1
      return Promise.resolve()
    }
    return Promise.resolve()
      .then(fn)
      .then(() => {
        passed += 1
        log(`  ok   ${name}`)
      })
      .catch(error => {
        failed += 1
        log(`  FAIL ${name}\n       ${error.message}`)
      })
  }

  function summary() {
    const skippedPart = skipped > 0 ? `, ${skipped} skipped` : ''
    return `\n${passed} passed, ${failed} failed${skippedPart}`
  }

  return {
    check,
    summary,
    filter: filter || '',
    get passed() {
      return passed
    },
    get failed() {
      return failed
    },
    get skipped() {
      return skipped
    },
  }
}