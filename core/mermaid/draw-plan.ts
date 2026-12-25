// 甘特图、时间线、用户旅程：都以「时间/阶段」为骨架。

const DAY = 86_400_000

function dateOf(day) {
  const date = new Date(day * DAY)
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

export function drawGantt(canvas, model, opts: any = {}) {
  const m = canvas.metrics
  const limit = opts.maxWidth ?? 80
  const tasks = model.tasks ?? []
  if (!tasks.length) return null
  const span = Math.max(1, model.max - model.min)

  if (canvas.kind === 'ascii') {
    const labelLimit = Math.max(8, Math.min(22, Math.floor(limit / 3)))
    const chartWidth = Math.max(8, limit - labelLimit - 6)
    let y = 0
    let prevSection = ''
    for (const task of tasks) {
      if (task.section !== prevSection) {
        if (y > 0) y += 1
        canvas.text(0, y, `▌ ${task.section}`, { maxWidth: limit, color: canvas.palette?.ink2 })
        prevSection = task.section
        y += 1
      }
      canvas.text(labelLimit, y, task.label, { align: 'right', maxWidth: labelLimit, color: canvas.palette?.ink2 })
      const start = Math.round(((task.start - model.min) / span) * chartWidth)
      const length = task.milestone ? 1 : Math.max(1, Math.round(((task.end - task.start) / span) * chartWidth))
      if (task.milestone) {
        canvas.text(labelLimit + 2 + start, y, '◆')
      } else {
        canvas.text(labelLimit + 2 + start, y, (task.done ? '▓' : '█').repeat(Math.min(length, chartWidth - start)))
      }
      y += 1
    }
    canvas.text(labelLimit, y + 1, `${dateOf(model.min)} → ${dateOf(model.max)}`, {
      maxWidth: limit,
      color: canvas.palette?.ink2,
    })
    return
  }

  const labelWidth = 170
  const width = 560
  const rowHeight = 24
  let y = m.padY
  let prevSection = ''
  for (const task of tasks) {
    if (task.section !== prevSection) {
      if (prevSection) y += 6
      canvas.text(m.padX, y + 6, task.section, { bold: true, color: canvas.palette.ink })
      prevSection = task.section
      y += 22
    }
    canvas.text(labelWidth - 10, y + 10, task.label, { align: 'right', maxWidth: labelWidth - 14, color: canvas.palette.ink2 })
    const start = (labelWidth + ((task.start - model.min) / span) * width)
    const length = task.milestone ? 0 : Math.max(4, ((task.end - task.start) / span) * width)
    if (task.milestone) {
      canvas.polygon([[start, y + 3], [start + 7, y + 10], [start, y + 17], [start - 7, y + 10]], {
        fill: canvas.palette.warn,
        stroke: canvas.palette.warn,
      })
    } else {
      canvas.rect(start, y + 4, length, 12, {
        fill: task.done ? canvas.palette.lineStrong : task.crit ? canvas.palette.warn : canvas.palette.accent,
        stroke: 'none',
        radius: 3,
      })
    }
    y += rowHeight
  }
  const axisY = y + 8
  canvas.line(labelWidth, axisY, labelWidth + width, axisY, { color: canvas.palette.line })
  canvas.text(labelWidth, axisY + 12, dateOf(model.min), { color: canvas.palette.ink2 })
  canvas.text(labelWidth + width, axisY + 12, dateOf(model.max), { align: 'right', color: canvas.palette.ink2 })
}

export function drawTimeline(canvas, model, opts: any = {}) {
  const m = canvas.metrics
  const limit = opts.maxWidth ?? 80
  const sections = model.sections ?? []
  if (!sections.length) return null
  const labels = sections.flatMap(section => section.periods.map(period => period.label))
  const labelWidth = Math.max(4, ...labels.map(label => canvas.textWidth(label)))

  if (canvas.kind === 'ascii') {
    let y = 0
    sections.forEach(section => {
      if (section.name) {
        if (y > 0) y += 1
        canvas.text(0, y, `▌ ${section.name}`, { maxWidth: limit, color: canvas.palette?.ink2 })
        y += 1
      }
      section.periods.forEach(period => {
        canvas.text(labelWidth, y, period.label, { align: 'right', maxWidth: labelWidth, color: canvas.palette?.ink2 })
        canvas.text(labelWidth + 1, y, '─┬─')
        canvas.text(labelWidth + 4, y, period.events[0] ?? '', { maxWidth: Math.max(6, limit - labelWidth - 4) })
        y += 1
        for (let index = 1; index < period.events.length; index++) {
          canvas.text(labelWidth + 1, y, ' ├─')
          canvas.text(labelWidth + 4, y, period.events[index], { maxWidth: Math.max(6, limit - labelWidth - 4) })
          y += 1
        }
      })
    })
    return
  }

  const width = 620
  let y = m.padY
  let cx = m.padX * 2 + 80
  canvas.line(cx, y, cx, y + sections.reduce((sum, section) => sum + 10 + section.periods.reduce((inner, period) => inner + 24 + (period.events.length - 1) * 18, 0), 0), {
    thick: true,
    color: canvas.palette.lineStrong,
  })
  for (const section of sections) {
    if (section.name) {
      if (y > m.padY) y += 8
      canvas.text(m.padX, y + 6, section.name, { bold: true, color: canvas.palette.ink })
      y += 26
    }
    for (const period of section.periods) {
      canvas.circle(cx, y + 6, 5, { fill: canvas.palette.accent, stroke: canvas.palette.accent })
      canvas.text(cx - 12, y + 6, period.label, { align: 'right', color: canvas.palette.ink2 })
      canvas.text(cx + 16, y + 6, period.events[0] ?? '', { maxWidth: width, color: canvas.palette.ink })
      period.events.slice(1).forEach((event, index) => {
        canvas.text(cx + 16, y + 26 + index * 18, event, { maxWidth: width, color: canvas.palette.ink })
      })
      y += 24 + Math.max(0, period.events.length - 1) * 18
    }
  }
}

export function drawJourney(canvas, model, opts: any = {}) {
  const m = canvas.metrics
  const limit = opts.maxWidth ?? 80
  const sections = (model.sections ?? []).filter(section => section.tasks?.length)
  if (!sections.length) return null
  const tasks = sections.flatMap(section => section.tasks)
  const labelWidth = Math.max(6, ...tasks.map(task => canvas.textWidth(task.label)))

  if (canvas.kind === 'ascii') {
    let y = 0
    sections.forEach(section => {
      if (y > 0) y += 1
      canvas.text(0, y, `▌ ${section.name}`, { maxWidth: limit, color: canvas.palette?.ink2 })
      y += 1
      section.tasks.forEach(task => {
        canvas.text(labelWidth, y, task.label, { align: 'right', maxWidth: labelWidth, color: canvas.palette?.ink2 })
        const dots = `${'●'.repeat(task.score)}${'○'.repeat(5 - task.score)}`
        canvas.text(labelWidth + 2, y, dots)
        canvas.text(labelWidth + 8, y, String(task.score), { color: canvas.palette?.ink2 })
        if (task.actors.length) canvas.text(labelWidth + 11, y, task.actors.join(', '), {
          maxWidth: Math.max(4, limit - labelWidth - 11),
          color: canvas.palette?.ink2,
        })
        y += 1
      })
    })
    return
  }

  const rowHeight = 46
  const width = 520
  let y = m.padY + 10
  for (const section of sections) {
    canvas.text(m.padX, y, section.name, { bold: true, color: canvas.palette.ink })
    y += 22
    const points = section.tasks.map((task, index) => {
      const x = m.padX * 2 + (index / Math.max(1, section.tasks.length - 1)) * width
      return [x, y + 60 - task.score * 10]
    })
    canvas.polyline(points, { color: canvas.palette.accent, thick: true })
    points.forEach((point, index) => {
      canvas.circle(point[0], point[1], 6, { fill: canvas.palette.accent, stroke: canvas.palette.paper })
      canvas.text(point[0], y + 80, section.tasks[index].label, { align: 'center', maxWidth: 110, color: canvas.palette.ink2 })
      canvas.text(point[0], point[1] - 14, `${section.tasks[index].score}`, { align: 'center', color: canvas.palette.ink })
    })
    y += rowHeight + 70
  }
}