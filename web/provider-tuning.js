// 模型面板的第二段：长度、思考强度、单价与空闲时段价。
// 和「连哪个端点」那几个字段分开一个模块，provider.js 只负责编排。
// 思考强度是五档（默认 / 关闭 / 中 / 高 / 最高），与输入坞那颗按钮读的是同一份档位。
import { THINKING_HINTS, THINKING_LABELS, thinkingLevel } from '/core/model-registry.js'

export function createTuning() {
  const els = {
    context: document.querySelector('#provider-context'),
    output: document.querySelector('#provider-output'),
    imagesToggle: document.querySelector('#provider-images-toggle'),
    body: document.querySelector('#provider-thinking-body'),
    note: document.querySelector('#provider-thinking-note'),
    currency: document.querySelector('#provider-currency'),
    priceInput: document.querySelector('#provider-price-input'),
    priceOutput: document.querySelector('#provider-price-output'),
    priceCache: document.querySelector('#provider-price-cache'),
    offPeakToggle: document.querySelector('#provider-offpeak-toggle'),
    offPeakBody: document.querySelector('#provider-offpeak-body'),
    offPeakFrom: document.querySelector('#provider-offpeak-from'),
    offPeakTo: document.querySelector('#provider-offpeak-to'),
    offPeakInput: document.querySelector('#provider-offpeak-input'),
    offPeakOutput: document.querySelector('#provider-offpeak-output'),
    offPeakCache: document.querySelector('#provider-offpeak-cache'),
  }

  const radios = () => [...els.body.querySelectorAll('input[type="radio"]')]
  let relayout = () => {}

  function setThinking(level) {
    for (const radio of radios()) radio.checked = radio.value === level
    els.note.textContent = `${THINKING_LABELS[level]}：${THINKING_HINTS[level]}。`
  }

  const selectedLevel = () => radios().find(radio => radio.checked)?.value ?? 'auto'

  function setOffPeak(on) {
    els.offPeakToggle.setAttribute('aria-checked', String(on))
    els.offPeakBody.classList.toggle('hidden', !on)
    requestAnimationFrame(relayout)
  }

  const offPeakOn = () => els.offPeakToggle.getAttribute('aria-checked') === 'true'

  function setImages(on) {
    els.imagesToggle.setAttribute('aria-checked', String(on))
  }

  const imagesOn = () => els.imagesToggle.getAttribute('aria-checked') === 'true'

  function ensureOption(value) {
    if (!value) return
    if ([...els.currency.options].some(option => option.value === value)) return
    const option = document.createElement('option')
    option.value = value
    option.textContent = value
    els.currency.append(option)
  }

  // 空串 = 没填，交给服务端落回默认值；填了就必须是正整数。
  function readCount(input, label) {
    const text = input.value.trim()
    if (!text) return ''
    const value = Number(text)
    if (!Number.isInteger(value) || value <= 0) throw new Error(`${label}必须是正整数，留空则用默认值。`)
    return value
  }

  function readPrice(input, label) {
    const text = input.value.trim()
    if (!text) return undefined
    const value = Number(text)
    if (!Number.isFinite(value) || value < 0) throw new Error(`${label}必须是非负数。`)
    return value
  }

  function collectPricing() {
    const pricing = {
      input: readPrice(els.priceInput, '输入价'),
      output: readPrice(els.priceOutput, '输出价'),
      cacheRead: readPrice(els.priceCache, '缓存价'),
      currency: els.currency.value,
    }
    if (!offPeakOn()) return { ...pricing, offPeak: null }
    const from = els.offPeakFrom.value.trim()
    const to = els.offPeakTo.value.trim()
    if (!from || !to) throw new Error('空闲时段要填开始与结束时间。')
    return {
      ...pricing,
      offPeak: {
        from,
        to,
        input: readPrice(els.offPeakInput, '空闲时段输入价'),
        output: readPrice(els.offPeakOutput, '空闲时段输出价'),
        cacheRead: readPrice(els.offPeakCache, '空闲时段缓存价'),
      },
    }
  }

  function fill(info = {}) {
    const defaultContext = Number(info.defaults?.maxContextTokens) || 1024000
    const defaultOutput = Number(info.defaults?.maxTokens) || 128000
    // placeholder 就是「留空会落到的默认值」，不再另写一行说明。
    els.context.placeholder = String(defaultContext)
    els.output.placeholder = String(defaultOutput)
    els.context.value = info.maxContextTokens ?? ''
    els.output.value = info.maxTokens ?? ''
    setImages(info.supportsImages === true)

    setThinking(info.thinking ?? thinkingLevel(info))

    const entry = info.pricing ?? {}
    els.priceInput.value = entry.input ?? ''
    els.priceOutput.value = entry.output ?? ''
    els.priceCache.value = entry.cacheRead ?? ''
    const currency = String(entry.currency || info.defaults?.currency || 'CNY').toUpperCase()
    ensureOption(currency)
    els.currency.value = currency

    const offPeak = entry.offPeak && typeof entry.offPeak === 'object' ? entry.offPeak : null
    setOffPeak(Boolean(offPeak))
    els.offPeakFrom.value = offPeak?.from ?? '00:30'
    els.offPeakTo.value = offPeak?.to ?? '08:30'
    els.offPeakInput.value = offPeak?.input ?? ''
    els.offPeakOutput.value = offPeak?.output ?? ''
    els.offPeakCache.value = offPeak?.cacheRead ?? ''
  }

  function reset() {
    fill({})
    setThinking('auto')
    setImages(false)
    setOffPeak(false)
  }

  // 面向登记表：长度、单价与图片能力总是带上（留空 = 用默认 / 删条目），思考只给档位，
  // 三件套由服务端按档位展开，浏览器不自己拼。
  function collect() {
    return {
      maxContextTokens: readCount(els.context, '上下文长度'),
      maxTokens: readCount(els.output, '输出长度'),
      supportsImages: imagesOn(),
      pricing: collectPricing(),
      thinking: selectedLevel(),
    }
  }

  function bind(options = {}) {
    relayout = options.onRelayout ?? relayout
    for (const radio of radios()) {
      radio.addEventListener('change', () => setThinking(selectedLevel()))
    }
    els.imagesToggle.addEventListener('click', () => setImages(!imagesOn()))
    els.offPeakToggle.addEventListener('click', () => setOffPeak(!offPeakOn()))
  }

  return { fill, reset, collect, bind, relayout: () => requestAnimationFrame(relayout) }
}
