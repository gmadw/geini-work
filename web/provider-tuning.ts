// 模型面板的第二段：长度、思考强度、单价与空闲时段价。
// 和「连哪个端点」那几个字段分开一个模块，provider.ts 只负责编排。
// 思考强度是 effort 档位（默认 / 关闭 / 低 / 中 / 高 / 最高），与输入坞那颗按钮读同一份；
// 数值预算只对支持的模型开放（Qwen / 旧版 Claude），不再按档位假定 8K/16K/32K。
import { defaultOutputTokens, isLocalBaseUrl, thinkingLevel } from '/core/model-registry.ts'
import { createThinkingControls } from './provider-thinking.ts'
import { icon } from './view.ts'
import { createTimeField, shiftClock } from './time-menu.ts'
import { getLanguage } from '../core/i18n.ts'
import { defaultCurrencyForLanguage } from '../core/ledger.ts'

const $ = selector => document.querySelector(selector)

// 空表单只有一段时的默认值，沿用原来的谷时窗口。
const FIRST_SLOT = { from: '00:30', to: '08:30' }
// 新加的一段接在上一段结束之后一小时：相邻、不重叠，改起来只需挪一个时间。
const SLOT_SPAN = 60

export function createTuning() {
  const els = {
    context: $('#provider-context'),
    output: $('#provider-output'),
    baseUrl: $('#provider-baseurl'),
    imagesToggle: $('#provider-images-toggle'),
    body: $('#provider-thinking-body'),
    budget: $('#provider-thinking-budget'),
    note: $('#provider-thinking-note'),
    currency: $('#provider-currency'),
    priceInput: $('#provider-price-input'),
    priceOutput: $('#provider-price-output'),
    priceCache: $('#provider-price-cache'),
    offPeakToggle: $('#provider-offpeak-toggle'),
    offPeakBody: $('#provider-offpeak-body'),
    offPeakSlots: $('#provider-offpeak-slots'),
    offPeakAdd: $('#provider-offpeak-add'),
  }

  const thinking = createThinkingControls({
    body: els.body,
    budget: els.budget,
    note: els.note,
    type: $('#provider-type'),
    modelInput: $('#provider-model'),
  })
  let relayout = () => {}
  // 一段空闲时段 = 一句 DOM + 两个时间菜单 + 三个价目输入；删除时整段拆走。
  let slots = []

  function closeMenus() {
    for (const slot of slots) {
      slot.from.close()
      slot.to.close()
    }
  }

  function setOffPeak(on) {
    els.offPeakToggle.setAttribute('aria-checked', String(on))
    els.offPeakBody.classList.toggle('hidden', !on)
    // 直接从「添加模型」页签进来时表单可能还没填过：打开就至少给一段，别让人对着空组发呆。
    if (on && !slots.length) addSlot()
    // 收起整段时，展开着的表体会留在原地：它是 fixed 定位的，不会跟着父节点隐藏。
    if (!on) closeMenus()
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

  function priceField(label, placeholder) {
    const field = document.createElement('div')
    field.className = 'provider-field'
    const title = document.createElement('span')
    title.className = 'provider-label'
    title.textContent = label
    const input = document.createElement('input')
    input.className = 'provider-input mono'
    input.type = 'number'
    input.min = '0'
    input.step = 'any'
    input.inputMode = 'decimal'
    input.spellcheck = false
    input.autocomplete = 'off'
    input.placeholder = placeholder
    input.setAttribute('aria-label', `空闲时段${label}`)
    field.append(title, input)
    return { field, input }
  }

  function timeField(text) {
    const field = document.createElement('div')
    field.className = 'provider-field'
    const title = document.createElement('span')
    title.className = 'provider-label'
    title.textContent = text
    const root = document.createElement('span')
    root.className = 'time-field'
    field.append(title, root)
    return { field, root }
  }

  function renumber() {
    // 只有一段时不摆「时段 1」和删除键：单段就是最常见的情形，不必为此多两行 chrome。
    const solo = slots.length < 2
    slots.forEach((slot, index) => {
      slot.head.classList.toggle('hidden', solo)
      slot.title.textContent = `时段 ${index + 1}`
      slot.remove.setAttribute('aria-label', `删除时段 ${index + 1}`)
      slot.from.setLabel(`时段 ${index + 1} 开始时间`)
      slot.to.setLabel(`时段 ${index + 1} 结束时间`)
      slot.priceInput.setAttribute('aria-label', `时段 ${index + 1} 输入价`)
      slot.priceOutput.setAttribute('aria-label', `时段 ${index + 1} 输出价`)
      slot.priceCache.setAttribute('aria-label', `时段 ${index + 1} 缓存价`)
    })
  }

  function dropSlot(slot) {
    slot.from.destroy()
    slot.to.destroy()
    slot.node.remove()
    slots = slots.filter(item => item !== slot)
  }

  function addSlot(seed = null) {
    const previous = slots[slots.length - 1]
    const source = seed ?? {
      from: previous ? previous.to.value : FIRST_SLOT.from,
      to: previous ? shiftClock(previous.to.value, SLOT_SPAN) : FIRST_SLOT.to,
      // 新一段默认沿用上一段的价格：多数人只是想多划一段时间，不想把三个价再抄一遍。
      input: previous?.priceInput.value ?? '',
      output: previous?.priceOutput.value ?? '',
      cacheRead: previous?.priceCache.value ?? '',
    }

    const node = document.createElement('div')
    node.className = 'offpeak-slot'

    const head = document.createElement('div')
    head.className = 'offpeak-slot-head'
    const title = document.createElement('span')
    title.className = 'offpeak-slot-title'
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'icon-btn offpeak-slot-del'
    remove.title = '删除这一段'
    remove.append(icon('trash'))
    head.append(title, remove)

    const timeRow = document.createElement('div')
    timeRow.className = 'provider-row'
    const from = timeField('开始')
    const to = timeField('结束')
    timeRow.append(from.field, to.field)

    const priceRow = document.createElement('div')
    priceRow.className = 'provider-row three'
    const inputPrice = priceField('输入价', '同正常价')
    const outputPrice = priceField('输出价', '同正常价')
    const cachePrice = priceField('缓存价', '同正常价')
    priceRow.append(inputPrice.field, outputPrice.field, cachePrice.field)

    node.append(head, timeRow, priceRow)
    els.offPeakSlots.append(node)

    const slot = {
      node,
      head,
      title,
      remove,
      from: createTimeField({
        root: from.root,
        value: source.from ?? FIRST_SLOT.from,
        label: '空闲时段开始时间',
        onChange: () => requestAnimationFrame(relayout),
      }),
      to: createTimeField({
        root: to.root,
        value: source.to ?? FIRST_SLOT.to,
        label: '空闲时段结束时间',
        onChange: () => requestAnimationFrame(relayout),
      }),
      priceInput: inputPrice.input,
      priceOutput: outputPrice.input,
      priceCache: cachePrice.input,
    }
    slot.priceInput.value = source.input ?? ''
    slot.priceOutput.value = source.output ?? ''
    slot.priceCache.value = source.cacheRead ?? ''
    remove.addEventListener('click', () => {
      // 只有一段时不留空：删掉最后一段等于把这一组关掉，不该从删除键里发生。
      if (slots.length < 2) return
      dropSlot(slot)
      renumber()
      requestAnimationFrame(relayout)
    })

    slots.push(slot)
    renumber()
    return slot
  }

  // 旧数据里 offPeak 是单个对象，新数据是数组；两种都读成数组。
  function readOffPeak(raw) {
    if (!raw) return null
    const list = Array.isArray(raw) ? raw : [raw]
    const parsed = list
      .filter(item => item && typeof item === 'object')
      .map(item => ({
        from: item.from,
        to: item.to,
        input: item.input ?? '',
        output: item.output ?? '',
        cacheRead: item.cacheRead ?? '',
      }))
    return parsed.length ? parsed : null
  }

  function rebuildSlots(list) {
    closeMenus()
    for (const slot of [...slots]) dropSlot(slot)
    for (const seed of list ?? [FIRST_SLOT]) addSlot(seed)
  }

  function collectPricing() {
    const pricing = {
      input: readPrice(els.priceInput, '输入价'),
      output: readPrice(els.priceOutput, '输出价'),
      cacheRead: readPrice(els.priceCache, '缓存价'),
      currency: els.currency.value,
    }
    if (!offPeakOn()) return { ...pricing, offPeak: null }
    if (!slots.length) throw new Error('空闲时段至少要留一段。')
    const windows = slots.map((slot, index) => {
      const from = slot.from.value
      const to = slot.to.value
      if (from === to) throw new Error(`时段 ${index + 1} 的开始与结束不能相同。`)
      const duplicate = slots.findIndex(item => item.from.value === from && item.to.value === to)
      if (duplicate < index) {
        throw new Error(`时段 ${index + 1} 与时段 ${duplicate + 1} 的时间相同：重叠时只有先列出的那段生效，改一下时间或合并这两段。`)
      }
      return {
        from,
        to,
        input: readPrice(slot.priceInput, `时段 ${index + 1} 输入价`),
        output: readPrice(slot.priceOutput, `时段 ${index + 1} 输出价`),
        cacheRead: readPrice(slot.priceCache, `时段 ${index + 1} 缓存价`),
      }
    })
    return { ...pricing, offPeak: windows }
  }

  let defaultContext = 1024000
  let apiDefaultOutput = 128000

  function effectiveContext() {
    const raw = els.context.value.trim()
    const typed = Number(raw)
    if (raw && Number.isInteger(typed) && typed > 0) return typed
    return defaultContext
  }

  // 只有接入本地模型时，输出长度默认取上下文长度的一半；云端 API 保持通用默认值。
  function syncOutputPlaceholder() {
    const fallback = isLocalBaseUrl(els.baseUrl?.value)
      ? defaultOutputTokens(effectiveContext()) || apiDefaultOutput
      : apiDefaultOutput
    els.output.placeholder = String(fallback)
  }

  function fill(info: any = {}) {
    defaultContext = Number(info.defaults?.maxContextTokens) || 1024000
    apiDefaultOutput = Number(info.defaults?.maxTokens) || 128000
    // placeholder 就是「留空会落到的默认值」，不再另写一行说明。
    els.context.placeholder = String(defaultContext)
    els.context.value = info.maxContextTokens ?? ''
    els.output.value = info.maxTokens ?? ''
    syncOutputPlaceholder()
    setImages(info.supportsImages === true)

    thinking.setModel(info.provider ?? '', info.model ?? '')
    thinking.setBudget(info.thinkingBudgetTokens)
    thinking.setThinking(info.thinking ?? thinkingLevel(info))

    const entry = info.pricing ?? {}
    els.priceInput.value = entry.input ?? ''
    els.priceOutput.value = entry.output ?? ''
    els.priceCache.value = entry.cacheRead ?? ''
    // 配置里有全局币种就沿用；否则按界面语言默认：中文人民币、英文美元。
    const currency = String(entry.currency || info.defaults?.configCurrency || defaultCurrencyForLanguage(getLanguage())).toUpperCase()
    ensureOption(currency)
    els.currency.value = currency

    const windows = readOffPeak(entry.offPeak)
    setOffPeak(Boolean(windows))
    rebuildSlots(windows)
  }

  function reset() {
    fill({})
    thinking.setThinking('auto')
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
      thinking: thinking.selectedLevel(),
      thinkingBudgetTokens: thinking.readBudget(),
    }
  }

  function bind(options: any = {}) {
    relayout = options.onRelayout ?? relayout
    thinking.bind()
    els.context.addEventListener('input', syncOutputPlaceholder)
    els.baseUrl?.addEventListener('input', syncOutputPlaceholder)
    els.baseUrl?.addEventListener('change', syncOutputPlaceholder)
    els.imagesToggle.addEventListener('click', () => setImages(!imagesOn()))
    els.offPeakToggle.addEventListener('click', () => setOffPeak(!offPeakOn()))
    els.offPeakAdd.addEventListener('click', () => {
      const added = addSlot()
      // 新的一段多半落在可视区外：滚出来并把光标放到「开始」上，直接敲 Enter 就能挑时间。
      added.node.scrollIntoView({ block: 'nearest' })
      added.from.focus({ preventScroll: true })
      requestAnimationFrame(relayout)
    })
  }

  return {
    fill,
    reset,
    collect,
    bind,
    setModel: thinking.setModel,
    contextValue: () => els.context.value,
    setContextValue: value => {
      els.context.value = value === null || value === undefined ? '' : String(value)
      syncOutputPlaceholder()
    },
    refreshLengthDefaults: syncOutputPlaceholder,
    closeMenus,
    relayout: () => requestAnimationFrame(relayout),
  }
}