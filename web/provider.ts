
// 模型面板：左页是已登记的模型（web/model-registry.ts），右页是添加/编辑一条。
// 只依赖宿主注入的 api / onChanged，DOM 与事件都留在本模块内，app.ts 不再膨胀。
// 长度、思考强度、单价这些「调优参数」在 provider-tuning.ts。
import { showToast } from './view.ts'
import { createTuning } from './provider-tuning.ts'
import { PROVIDER_LABELS, createModelRegistry } from './model-registry.ts'
import { createBaseUrlMenu, DEFAULT_BASE_URLS, rewireUrl } from './base-url-menu.ts'
import { MODEL_NAME_MAX, displayNameFor } from './model-name.ts'
import { createModelDetect } from './provider-detect.ts'
import { trapModalTab } from './focus-nav.ts'

const $ = selector => document.querySelector(selector)

export function createProviderPanel({ api, onChanged, onVoiceChanged }) {
  const els = {
    model: $('#model'),
    panel: $('#provider'),
    form: $('#provider-form'),
    tabList: $('#provider-tab-list'),
    tabAdd: $('#provider-tab-add'),
    tabVoice: $('#provider-tab-voice'),
    paneList: $('#provider-pane-list'),
    formVoice: $('#provider-voice-form'),
    footList: $('#provider-foot-list'),
    footAdd: $('#provider-foot-add'),
    footVoice: $('#provider-foot-voice'),
    name: $('#provider-name'),
    type: $('#provider-type'),
    baseUrl: $('#provider-baseurl'),
    baseUrlPick: $('#provider-baseurl-pick'),
    baseUrlMenu: $('#provider-baseurl-menu'),
    apiKey: $('#provider-apikey'),
    modelId: $('#provider-model'),
    context: $('#provider-context'),
    detect: $('#provider-detect'),
    models: $('#provider-models'),
    status: $('#provider-status'),
    note: $('#provider-note'),
    close: $('#provider-close'),
    cancel: $('#provider-cancel'),
    fresh: $('#provider-new'),
    back: $('#provider-back'),
    save: $('#provider-save'),
  }
  const voice = {
    provider: $('#voice-provider'),
    baseUrl: $('#voice-baseurl'),
    apiKey: $('#voice-apikey'),
    asrModel: $('#voice-asr-model'),
    ttsModel: $('#voice-tts-model'),
    ttsVoice: $('#voice-tts-voice'),
    protocol: $('#voice-protocol'),
    format: $('#voice-format'),
    recordSeconds: $('#voice-record-seconds'),
    autoRead: $('#voice-auto-read'),
    status: $('#voice-status'),
    save: $('#provider-voice-save'),
    cancel: $('#provider-voice-cancel'),
  }
  const VOICE_MISSING = { baseUrl: '接口地址', apiKey: 'API Key', asrModel: 'ASR 模型', ttsModel: 'TTS 模型', ttsVoice: 'TTS 音色' }
  let voiceInfo = null
  let voicePresets: any = {}

  const tuning = createTuning()
  const detect = createModelDetect({ container: els.models, tuning, contextInput: els.context })
  const registry = createModelRegistry({
    api,
    onEdit: entry => {
      fillForm(entry)
      switchTab('add')
      setStatus(
        entry?.name
          ? `正在编辑 ${entry.name}：改完「保存并应用」覆盖它。`
          : '把当前这套配置登记成一条模型：填个显示名称再保存。',
      )
      els.name.focus()
    },
    onChanged,
  })

  let defaults = { ...DEFAULT_BASE_URLS }
  let configInfo: any = {}
  let tab = 'list'
  // 显示名称是我们替用户填的（还没被人手改过）时，换模型可以继续跟着改；人手写过的就不动。
  let nameAuto = true
  // 正在编辑的那条：算重名时要把它自己排除，否则编辑时一选模型就自动加了个 _1。
  let editingName = null

  // 清单只列当前 API 类型能直连的地址，所以选中时不用再换类型。
  const urlMenu = createBaseUrlMenu({
    button: els.baseUrlPick,
    anchor: els.baseUrlPick.parentElement,
    menu: els.baseUrlMenu,
    protocol: () => els.type.value,
    current: () => els.baseUrl.value,
    onPick: preset => {
      els.baseUrl.value = preset.url
      els.baseUrl.placeholder = defaults[els.type.value] ?? ''
      tuning.refreshLengthDefaults()
      // 只是先垫一个能认出来的名字；真的选完模型 ID 之后会换成模型名。
      if (!els.name.value.trim()) {
        els.name.value = preset.name
        nameAuto = true
      }
      // 换了端点，上一次探测到的模型清单就作废。
      resetDetected()
      els.baseUrl.focus()
      selectPlaceholder(preset.url)
      setStatus(`已填入 ${preset.name} 的接口地址（${PROVIDER_LABELS[els.type.value] ?? els.type.value}）。`, 'ok')
    },
  })

  function setStatus(text, kind = '') {
    els.status.textContent = text
    els.status.className = `provider-status${kind ? ` is-${kind}` : ''}`
  }

  function switchTab(next, { focus = false }: any = {}) {
    urlMenu.close()
    // 时间菜单是 fixed 浮层，表单收起来不会跟着消失，切页前先收。
    tuning.closeMenus()
    tab = next === 'add' ? 'add' : next === 'voice' ? 'voice' : 'list'
    const onList = tab === 'list'
    const onAdd = tab === 'add'
    const onVoice = tab === 'voice'
    els.tabList.setAttribute('aria-selected', String(onList))
    els.tabAdd.setAttribute('aria-selected', String(onAdd))
    els.tabVoice.setAttribute('aria-selected', String(onVoice))
    els.tabList.tabIndex = onList ? 0 : -1
    els.tabAdd.tabIndex = onAdd ? 0 : -1
    els.tabVoice.tabIndex = onVoice ? 0 : -1
    els.paneList.classList.toggle('hidden', !onList)
    els.form.classList.toggle('hidden', !onAdd)
    els.formVoice.classList.toggle('hidden', !onVoice)
    els.footList.classList.toggle('hidden', !onList)
    els.footAdd.classList.toggle('hidden', !onAdd)
    els.footVoice.classList.toggle('hidden', !onVoice)
    if (onVoice) loadVoice().catch(error => setVoiceStatus(`读取语音配置失败：${error.message}`, 'error'))
    requestAnimationFrame(updateMore)
    if (focus) (onList ? els.tabList : onAdd ? els.tabAdd : els.tabVoice).focus()
  }

  function setVoiceStatus(text, kind = '') {
    if (!voice.status) return
    voice.status.textContent = text
    voice.status.className = `provider-status${kind ? ` is-${kind}` : ''}`
  }

  function applyVoicePreset(provider) {
    const preset = voicePresets[provider] ?? {}
    voice.baseUrl.placeholder = preset.baseUrl ?? ''
    voice.asrModel.placeholder = preset.asrModel ?? ''
    voice.ttsModel.placeholder = preset.ttsModel ?? ''
    voice.ttsVoice.placeholder = preset.ttsVoice ?? ''
  }

  function paintVoice(info) {
    voiceInfo = info ?? {}
    voicePresets = info?.presets ?? voicePresets
    const provider = voiceInfo.provider ?? 'siliconflow'
    voice.provider.value = provider
    applyVoicePreset(provider)
    const overrides = voiceInfo.overrides ?? {}
    voice.baseUrl.value = overrides.baseUrl ?? ''
    voice.apiKey.value = ''
    voice.apiKey.placeholder = voiceInfo.apiKeySet
      ? (voiceInfo.apiKeySource === 'voice'
        ? '已设置：留空则不修改'
        : `沿用${voiceInfo.apiKeySource === 'main' ? '同源主模型' : '环境变量'}密钥；留空不修改`)
      : '粘贴语音 API Key'
    voice.asrModel.value = overrides.asrModel ?? ''
    voice.ttsModel.value = overrides.ttsModel ?? ''
    voice.ttsVoice.value = overrides.ttsVoice ?? ''
    voice.protocol.value = overrides.protocol ?? 'auto'
    voice.format.value = voiceInfo.format ?? 'wav'
    voice.recordSeconds.value = voiceInfo.recordSeconds ?? 10
    voice.autoRead.setAttribute('aria-checked', String(voiceInfo.autoRead === true))
    const missing = (voiceInfo.missing ?? []).map(key => VOICE_MISSING[key] ?? key)
    const summary = `${voiceInfo.label ?? provider} · 识别 ${voiceInfo.asrModel || '—'} · 合成 ${voiceInfo.ttsModel || '—'}${voiceInfo.ttsVoice ? `（${voiceInfo.ttsVoice}）` : ''}`
    setVoiceStatus(voiceInfo.configured ? `${summary} · 已就绪` : `${summary} · 缺少：${missing.join('、') || '配置'}`, voiceInfo.configured ? 'ok' : 'error')
    onVoiceChanged?.(voiceInfo)
  }

  async function loadVoice() {
    paintVoice(await api('/api/voice'))
  }

  async function saveVoice() {
    if (!voice.provider) return
    const body: any = {
      provider: voice.provider.value,
      baseUrl: voice.baseUrl.value.trim(),
      asrModel: voice.asrModel.value.trim(),
      ttsModel: voice.ttsModel.value.trim(),
      ttsVoice: voice.ttsVoice.value.trim(),
      protocol: voice.protocol.value,
      format: voice.format.value,
      recordSeconds: Number(voice.recordSeconds.value) || 10,
      autoRead: voice.autoRead.getAttribute('aria-checked') === 'true',
    }
    if (voice.apiKey.value.trim()) body.apiKey = voice.apiKey.value.trim()
    voice.save.disabled = true
    voice.save.textContent = '保存中…'
    try {
      paintVoice(await api('/api/voice/config', { method: 'POST', body }))
      setVoiceStatus(`已保存 · ${voiceInfo.configured ? '语音服务已就绪' : `仍缺少：${(voiceInfo.missing ?? []).map(key => VOICE_MISSING[key] ?? key).join('、')}`}`, voiceInfo.configured ? 'ok' : '')
      showToast('语音设置已保存')
    } catch (error) {
      setVoiceStatus(`保存失败：${error.message}`, 'error')
    } finally {
      voice.save.disabled = false
      voice.save.textContent = '保存语音设置'
    }
  }

  function onVoiceProviderChange() {
    const provider = voice.provider.value
    // 换服务商：清掉上一家的端点/模型/音色与密钥输入，让占位符显示新预设。
    voice.baseUrl.value = ''
    voice.asrModel.value = ''
    voice.ttsModel.value = ''
    voice.ttsVoice.value = ''
    voice.apiKey.value = ''
    applyVoicePreset(provider)
    const preset = voicePresets[provider] ?? {}
    setVoiceStatus(`已切换为 ${preset.label ?? provider}：端点、模型与音色已清空，留空即使用预设；保存后生效。`)
  }

  function fillOptions(providers) {
    els.type.replaceChildren()
    for (const provider of providers) {
      const option = document.createElement('option')
      option.value = provider
      option.textContent = PROVIDER_LABELS[provider] ?? provider
      els.type.append(option)
    }
  }

  function resetDetected() {
    detect.reset()
  }

  // 表单比弹层高时，页脚上方浮一层渐隐，提示下面还有单价之类的设置。
  function updateMore() {
    const pane = tab === 'list' ? els.paneList : tab === 'add' ? els.form : els.formVoice
    const more = pane.scrollHeight - pane.scrollTop - pane.clientHeight > 2
    els.panel.classList.toggle('is-more', more)
  }

  // entry 来自登记表（已脱敏）或当前配置；都没有时就是一条全新的模型。
  function fillForm(entry = null) {
    const source = entry ?? {}
    els.name.value = source.name ?? ''
    nameAuto = !source.name
    editingName = source.name ?? null
    if (source.provider) els.type.value = source.provider
    els.baseUrl.value = source.baseUrl ?? defaults[els.type.value] ?? ''
    els.baseUrl.placeholder = defaults[els.type.value] ?? ''
    els.apiKey.value = ''
    els.apiKey.placeholder = source.apiKeySet ? '已设置：留空则不修改' : '粘贴 API Key'
    els.modelId.value = source.model ?? ''
    detect.resetContextAuto()
    tuning.fill({ ...source, defaults: configInfo.defaults })
    resetDetected()
  }

  async function open(options: any = {}) {
    const initial = options?.tab === 'voice' ? 'voice' : 'list'
    els.panel.classList.remove('hidden')
    els.model.setAttribute('aria-expanded', 'true')
    switchTab(initial)
    setStatus('')
    try {
      configInfo = await api('/api/config')
      defaults = { ...DEFAULT_BASE_URLS, ...(configInfo.baseUrls ?? {}) }
      fillOptions(configInfo.providers ?? Object.keys(PROVIDER_LABELS))
      // 配置文件路径放在 tooltip：页脚保持一行，想查的人悬停就能看到。
      els.note.title = configInfo.configFile ? `配置文件：${configInfo.configFile}` : ''
    } catch (error) {
      if (!els.type.options.length) fillOptions(Object.keys(PROVIDER_LABELS))
      configInfo = {}
      setStatus(`读取配置失败：${error.message}`, 'error')
    }
    if (initial === 'voice') {
      await loadVoice().catch(error => setVoiceStatus(`读取语音配置失败：${error.message}`, 'error'))
      els.tabVoice.focus()
      return
    }
    await registry.load()
    els.tabList.focus()
  }

  function close({ focus = true }: any = {}) {
    urlMenu.close()
    tuning.closeMenus()
    els.panel.classList.add('hidden')
    els.model.setAttribute('aria-expanded', 'false')
    if (!focus) return
    // 触发按钮收在折叠组里时，把焦点还给那颗组按钮，别让键盘用户丢位置。
    const target = els.model.offsetParent ? els.model : els.model.closest('.head-cluster')?.querySelector('.head-cluster-toggle')
    target?.focus()
  }

  // 换 API 类型：地址跟着协议对齐（默认地址，或同一家厂商的该协议端点），密钥必须清空——
  // 密钥属于具体端点，切到别家还留着上一家的密钥，探测与请求都会以失败告终。
  function onTypeChange() {
    const next = els.type.value
    const currentUrl = els.baseUrl.value.trim()
    const nextDefault = defaults[next] ?? ''
    // 还是三种默认地址之一就按新类型换默认值；预设地址找同一家的对应端点；自建网关原样保留。
    const untouched = !currentUrl || Object.values(defaults).includes(currentUrl)
    const aligned = untouched ? nextDefault : rewireUrl(currentUrl, next)
    if (aligned !== undefined) els.baseUrl.value = aligned
    els.baseUrl.placeholder = nextDefault
    tuning.refreshLengthDefaults()
    els.apiKey.value = ''
    els.apiKey.placeholder = '粘贴当前提供商的 API Key'
    resetDetected()
    setStatus('API 类型已切换，旧密钥已清空；请填写当前提供商的密钥。')
  }

  // 百炼这类地址里带 {WorkspaceId}：填入后直接选中它，敲字就替换。
  function selectPlaceholder(url) {
    const start = url.indexOf('{')
    const end = url.indexOf('}')
    if (start < 0 || end < start) return
    els.baseUrl.setSelectionRange(start, end + 1)
  }

  // 选完模型 ID 就把显示名称改成模型名（qwen/qwen4-max → qwen4-max）；重名加 _1、_2，
  // 因为登记表同名即覆盖，不区分开就会把之前那条顶掉。人手写过的名称不覆盖。
  function applyModelName() {
    const id = els.modelId.value.trim()
    if (!id) return
    if (!nameAuto && els.name.value.trim()) return
    const taken = registry.names().filter(name => name !== editingName)
    els.name.value = displayNameFor(id, taken)
    nameAuto = true
  }

  function pickStatus(id, filled) {
    return filled ? `已选择 ${id} · 上下文长度已填入 ${filled}` : `已选择 ${id}`
  }

  function pickDetectedModel(id, context) {
    els.modelId.value = id
    applyModelName()
    const filled = detect.applyContext(context)
    detect.markCurrent(id)
    setStatus(pickStatus(id, filled), 'ok')
  }

  async function detectModels() {
    const baseUrl = els.baseUrl.value.trim()
    if (!baseUrl) {
      setStatus('先填写接口地址，再探测模型。', 'error')
      els.baseUrl.focus()
      return
    }
    els.detect.disabled = true
    els.detect.textContent = '探测中…'
    setStatus('正在请求模型列表…')
    try {
      const payload = await api('/api/models', {
        method: 'POST',
        body: {
          name: els.name.value.trim(),
          provider: els.type.value,
          baseUrl,
          apiKey: els.apiKey.value.trim(),
        },
      })
      if (!payload.ok) {
        resetDetected()
        setStatus(payload.error ?? '探测失败：接口没有返回模型列表。', 'error')
        return
      }
      detect.load(payload)
      detect.render(els.modelId.value.trim(), pickDetectedModel)
      // 模型 ID 已经填着探测结果里的某一条时，直接把它的上下文长度也带进来。
      const current = detect.find(els.modelId.value.trim())
      if (current) detect.applyContext(current.maxContextTokens)
      const withContext = detect.withContext()
      setStatus(
        withContext
          ? `发现 ${detect.count()} 个模型（${withContext} 个带上下文长度，点一行自动填入）· 点一行填入`
          : `发现 ${detect.count()} 个模型 · 点一行填入`,
        'ok',
      )
    } catch (error) {
      resetDetected()
      setStatus(`探测失败：${error.message}`, 'error')
    } finally {
      els.detect.disabled = false
      els.detect.textContent = '自动探测'
    }
  }

  async function save(event) {
    event?.preventDefault()
    const name = els.name.value.trim()
    const baseUrl = els.baseUrl.value.trim()
    const model = els.modelId.value.trim()
    if (!name) {
      setStatus('显示名称不能为空：顶栏和输入坞要靠它认出这条模型。', 'error')
      els.name.focus()
      return
    }
    if (name.length > MODEL_NAME_MAX) {
      setStatus(`显示名称不要超过 ${MODEL_NAME_MAX} 个字符（当前 ${name.length} 个）；请缩短后再保存。`, 'error')
      els.name.focus()
      return
    }
    if (!baseUrl) {
      setStatus('接口地址不能为空。', 'error')
      els.baseUrl.focus()
      return
    }
    if (!model) {
      setStatus('模型 ID 不能为空；可以先自动探测。', 'error')
      els.modelId.focus()
      return
    }
    let body
    try {
      // collect() 里做长度与单价的就地校验，不合法就抛错由这里显示。
      body = { name, provider: els.type.value, baseUrl, model, ...tuning.collect() }
    } catch (error) {
      setStatus(error.message, 'error')
      return
    }
    // 留空表示沿用这条模型已存的密钥：页面拿不到旧值，不能让它误清空。
    if (els.apiKey.value.trim()) body.apiKey = els.apiKey.value.trim()
    els.save.disabled = true
    els.save.textContent = '保存中…'
    try {
      const saved = await api('/api/model-registry', { method: 'POST', body })
      await registry.refresh({ silent: true })
      // 存下来之后这条就算「已有的」，再改模型不该给自己加 _1。
      editingName = name
      nameAuto = true
      switchTab('list')
      setStatus('')
      showToast(saved.applied === 'next-turn' ? `下一轮使用：${name}` : `模型已切换：${name}`)
      onChanged(saved)
    } catch (error) {
      setStatus(`保存失败：${error.message}`, 'error')
    } finally {
      els.save.disabled = false
      els.save.textContent = '保存并应用'
    }
  }

  tuning.bind({ onRelayout: updateMore })
  els.model.addEventListener('click', open)
  els.close.addEventListener('click', () => close())
  els.cancel.addEventListener('click', () => close())
  els.fresh.addEventListener('click', () => {
    fillForm(null)
    switchTab('add')
    setStatus('')
    els.name.focus()
  })
  els.back.addEventListener('click', () => {
    switchTab('list')
    setStatus('')
  })
  els.form.addEventListener('submit', save)
  els.detect.addEventListener('click', detectModels)
  // 手敲或粘贴模型 ID 后离开输入框，名称与探测到的上下文长度也跟上（探测结果点选时走的是同一套逻辑）。
  els.modelId.addEventListener('change', () => {
    const before = els.name.value
    applyModelName()
    const id = els.modelId.value.trim()
    const filled = detect.applyContext(detect.find(id)?.maxContextTokens ?? null)
    if (id && (els.name.value !== before || filled)) setStatus(pickStatus(id, filled), 'ok')
  })
  els.name.addEventListener('input', () => {
    nameAuto = false
  })
  els.type.addEventListener('change', onTypeChange)
  els.panel.addEventListener('keydown', event => { trapModalTab(event, els.panel) })
  els.tabList.addEventListener('click', () => switchTab('list'))
  els.tabAdd.addEventListener('click', () => switchTab('add'))
  els.tabVoice?.addEventListener('click', () => switchTab('voice'))
  // 三页之间的箭头切换：tablist 的常规键盘约定。
  const tabNodes = [els.tabList, els.tabAdd, els.tabVoice].filter(Boolean)
  for (const [index, node] of tabNodes.entries()) {
    node.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      const step = event.key === 'ArrowRight' ? 1 : -1
      const target = tabNodes[(index + step + tabNodes.length) % tabNodes.length]
      switchTab(target === els.tabList ? 'list' : target === els.tabAdd ? 'add' : 'voice', { focus: true })
    })
  }
  for (const pane of [els.paneList, els.form, els.formVoice].filter(Boolean)) {
    pane.addEventListener('scroll', updateMore, { passive: true })
  }
  voice.provider?.addEventListener('change', onVoiceProviderChange)
  voice.autoRead?.addEventListener('click', () => {
    const on = voice.autoRead.getAttribute('aria-checked') !== 'true'
    voice.autoRead.setAttribute('aria-checked', String(on))
  })
  voice.save?.addEventListener('click', saveVoice)
  voice.cancel?.addEventListener('click', () => close())
  window.addEventListener('resize', () => {
    if (!els.panel.classList.contains('hidden')) updateMore()
  })
  els.panel.addEventListener('click', event => {
    if (event.target === els.panel) close()
  })

  return {
    open,
    openVoice: () => open({ tab: 'voice' }),
    close,
    isOpen: () => !els.panel.classList.contains('hidden'),
  }
}
