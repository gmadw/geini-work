// 时序图绘制：参与者盒子 + 生命线 + 消息箭头 + 注释 + 分块边框。

export function drawSequence(canvas, model, opts: any = {}) {
  const m = canvas.metrics
  const people = model.participants ?? []
  if (!people.length) return null
  const limit = opts.maxWidth ?? (canvas.kind === 'ascii' ? 80 : 720)
  const boxH = m.lineH + m.padY * 2
  const labelLimit = canvas.kind === 'ascii' ? 22 : 190
  const boxes = people.map(person => ({ ...person, text: canvas.clip(person.label, labelLimit) }))
  const wide = Math.max(1, ...boxes.map(box => canvas.textWidth(box.text)))
  const boxW = Math.max(canvas.kind === 'ascii' ? 7 : 70, wide + m.padX * 2)
  const margin = m.padX
  const natural = m.gapX * 3 + (canvas.kind === 'ascii' ? 10 : 100)
  let step = boxW + natural
  if (boxes.length > 1) {
    const room = limit - margin * 2 - boxW
    step = Math.max(boxW + (canvas.kind === 'ascii' ? 4 : 30), Math.min(step, room / (boxes.length - 1)))
  }
  const centers = new Map<any, number>(boxes.map((box, index) => [box.id, margin + boxW / 2 + index * step]))
  const right = centers.get(boxes[boxes.length - 1].id) + boxW / 2

  let cursor = boxH + m.lineH * 2
  const items = []
  const frames = []
  const stack = []
  for (const item of model.items ?? []) {
    if (item.kind === 'blockStart') {
      const frame = { item, top: cursor, bottom: 0 }
      frames.push(frame)
      stack.push(frame)
      cursor += m.lineH + 3
      continue
    }
    if (item.kind === 'blockEnd') {
      const frame = stack.pop()
      if (frame) frame.bottom = cursor + 1
      cursor += m.lineH * 2
      continue
    }
    if (item.kind === 'divider') {
      items.push({ ...item, y: cursor + m.lineH })
      cursor += m.lineH * 2
      continue
    }
    if (item.kind === 'note') {
      const ids = item.ids.filter(id => centers.has(id))
      const from = centers.get(ids[0]) ?? margin
      const to = centers.get(ids[ids.length - 1]) ?? from
      const span = Math.abs(to - from) + boxW
      const ideal = Math.min(limit - margin * 2, Math.max(span, canvas.textWidth(item.text) + m.padX * 2 + 2))
      let left = Math.min(from, to) - boxW / 2
      if (item.side === 'right of') left = from + boxW / 2 + 1
      else if (item.side === 'left of') left = from - boxW / 2 - ideal - 1
      const width = Math.max(boxW, ideal)
      const text = canvas.wrap(item.text, width - m.padX * 2)
      const height = text.length * m.lineH + m.padY * 2
      items.push({ ...item, y: cursor, x: left, w: width, h: height, lines: text })
      cursor += height + m.lineH
      continue
    }
    if (item.kind === 'message') {
      items.push({ ...item, y: cursor + m.lineH })
      cursor += m.lineH * 2
    }
  }
  const bottom = cursor + m.lineH

  for (const frame of frames) {
    canvas.rect(margin / 2, frame.top, right - margin / 2 + margin / 2, frame.bottom - frame.top, { dash: true })
  }

  for (const box of boxes) {
    const center = centers.get(box.id)
    canvas.line(center, boxH, center, bottom, { dash: true })
  }

  // 分块标签最后画：生命线是虚线，先画会把标题戳出缺口。
  for (const frame of frames) {
    canvas.text(margin / 2 + m.padX, frame.top, `${frame.item.type} ${frame.item.label}`.trim(), {
      maxWidth: right - margin,
      color: canvas.palette?.ink2,
    })
  }

  for (const box of boxes) {
    const center = centers.get(box.id)
    const left = center - boxW / 2
    canvas.rect(left, 0, boxW, boxH, { corners: box.actor ? ['╭', '╮', '╰', '╯'] : undefined })
    canvas.text(center, m.padY + (m.lineH - 1) / 2, box.text, {
      align: 'center',
      maxWidth: boxW - m.padX,
      color: canvas.palette?.ink2,
    })
  }

  for (const item of items) {
    if (item.kind === 'divider') {
      canvas.line(margin, item.y, right, item.y, { dash: true })
      canvas.text((margin + right) / 2, item.y - m.lineH, `[${item.label}]`, { align: 'center', color: canvas.palette?.ink2 })
      continue
    }
    if (item.kind === 'note') {
      canvas.rect(item.x, item.y, item.w, item.h, { dash: true })
      item.lines.forEach((line, index) => {
        canvas.text(item.x + m.padX, item.y + m.padY + (m.lineH - 1) / 2 + index * m.lineH, line, {
          maxWidth: item.w - m.padX,
          color: canvas.palette?.ink2,
        })
      })
      continue
    }
    const from = centers.get(item.from)
    const to = centers.get(item.to)
    if (from === undefined || to === undefined) continue
    const prefix = item.number ? `${item.number}. ` : ''
    if (from === to) {
      const loop = canvas.kind === 'ascii' ? 5 : 42
      canvas.polyline([[from, item.y], [from + loop, item.y], [from + loop, item.y + m.lineH], [from, item.y + m.lineH]], {
        arrow: 'end',
        dash: item.style === 'dotted',
      })
      canvas.text(from + loop + 2, item.y, `${prefix}${item.text}`, { color: canvas.palette?.ink2, maxWidth: 22 })
      continue
    }
    canvas.line(from, item.y, to, item.y, { arrow: 'end', dash: item.style === 'dotted' })
    if (canvas.kind === 'ascii' && item.head !== 'filled') {
      canvas.text(to, item.y, item.head === 'cross' ? '×' : '▷', { align: 'center' })
    }
    if (item.text) {
      canvas.text((from + to) / 2, item.y - m.lineH, `${prefix}${item.text}`, {
        align: 'center',
        maxWidth: Math.max(6, Math.abs(to - from) - 2),
        color: canvas.palette?.ink2,
      })
    }
  }
  return { width: right + margin, height: bottom }
}