// AI生成
export function changedFilesFromStatus(status) {
  return String(status ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const path = line.replace(/^[A-Z?!]{1,2}\s+/, '')
    return path.includes(' -> ') ? path.split(' -> ').pop() : path
  }).filter(Boolean)
}

export function contractVerdict(changedFiles, allowedFiles) {
  if (!allowedFiles?.length) return { verdict: 'unknown', note: '未提供 files 边界，无法判断 diff 是否越界' }
  const allowed = allowedFiles.map(file => String(file).replace(/\\/g, '/').replace(/^\.\//, ''))
  const outside = changedFiles.filter(file => !allowed.some(boundary => file === boundary || file.startsWith(`${boundary}/`)))
  return outside.length
    ? { verdict: 'fail', note: `diff 超出声明边界：${outside.join('、')}` }
    : { verdict: 'pass', note: '改动文件均在声明边界内' }
}

export function aggregateAspects(aspects) {
  const values: any[] = Object.values(aspects ?? {})
  if (values.some(aspect => aspect?.verdict === 'fail')) return 'fail'
  if (values.some(aspect => aspect?.verdict !== 'pass')) return 'unknown'
  return values.length ? 'pass' : 'unknown'
}
