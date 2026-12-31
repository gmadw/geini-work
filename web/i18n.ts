// Web 界面本地化：静态 HTML 与脚本生成的 DOM 都按中文原文查表翻译。
// 用 MutationObserver 跟踪后续渲染出来的节点，切回中文时从 WeakMap 里的原文恢复，
// 这样不必把每个模板都改成 t() 调用；对话正文（.prose / .bubble）与代码块保持不变。

import {
  getLanguage,
  hasPhrase,
  languageFromLocaleTag,
  parseLanguage,
  registerPhrases,
  setLanguage,
  translatePhrase,
} from '../core/i18n.ts'

import { WEB_PHRASES } from './i18n-zh-en.ts'
import { WEB_PHRASES_2 } from './i18n-zh-en-2.ts'
import { WEB_APP_PHRASES } from './i18n-app.ts'
import { WEB_APP_PHRASES_2 } from './i18n-app-2.ts'
import { WEB_EXTRA_PHRASES } from './i18n-extra.ts'
import { WEB_EXTRA_PHRASES_2 } from './i18n-extra-2.ts'
import { WEB_TIMELINE_PHRASES } from './i18n-timeline.ts'
import { WEB_WORKSPACE_PHRASES } from './i18n-workspaces.ts'
registerPhrases(WEB_PHRASES)
registerPhrases(WEB_WORKSPACE_PHRASES)
registerPhrases(WEB_PHRASES_2)
registerPhrases(WEB_APP_PHRASES)
registerPhrases(WEB_APP_PHRASES_2)
registerPhrases(WEB_EXTRA_PHRASES)
registerPhrases(WEB_EXTRA_PHRASES_2)
registerPhrases(WEB_TIMELINE_PHRASES)
import { translateEnglishCore, translateWebText } from './i18n-patterns.ts'

export { translateWebText }

export const STORAGE_KEY = 'geini.lang'

const TEXT_ORIGINALS = new WeakMap()
const ATTR_ORIGINALS = new WeakMap()
const ATTRS = ['title', 'aria-label', 'aria-valuetext', 'placeholder', 'alt']
const SKIP_SELECTOR = [
  'script',
  'style',
  'noscript',
  'code',
  'pre',
  'textarea',
  '[contenteditable="true"]',
  '[data-no-i18n]',
  '.prose',
  '.bubble',
  '.tool-body',
  '.tool-arg',
  '.session-title',
  '.workspace-name',
  '.file-summary-name',
  '.file-summary-path',
  '.file-name',
  '.file-path',
  '.tool-group-body',
  '.mermaid',
  '.palette-name',
  // 决策账本：会话正文、工具参数与长期记忆属于用户数据，不随界面语言翻译。
  '.said',
  '.turn-prompt',
  '.evicted-body',
  '.memlist',
  '.tool-args',
  '.tool-name',
  '.frame-text',
].join(',')

export function renderOriginal(raw, language, scope = '') {
  if (language !== 'en') return raw
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw)
  if (!match) return raw
  const [, lead, core, trail] = match
  if (!core || !/[\u4e00-\u9fff]/.test(core)) return raw
  // 静态 HTML 里跨行的文案在 DOM 中带换行与缩进，先用折叠空白后的形式查表/匹配，再保留原始首尾空白。
  const compact = core.replace(/\s+/g, ' ')
  // 同一个词在不同语境下译法不同（如思考档位「关闭」是 Off，按钮上的「关闭」是 Close）：
  // 容器声明 data-i18n-scope="thinking" 时优先查带前缀的词条。
  const scopedKey = scope ? `${scope}:${compact}` : ''
  const next = scopedKey && hasPhrase(scopedKey) ? translatePhrase(scopedKey) : translateEnglishCore(compact)
  return next === compact ? raw : `${lead}${next.replace(/\s+/g, ' ')}${trail}`
}

function localizeString(raw, scope = '') {
  return renderOriginal(raw, getLanguage(), scope)
}

function scopeOf(node) {
  return node.parentElement?.closest?.('[data-i18n-scope]')?.getAttribute('data-i18n-scope') ?? ''
}

function skipped(node) {
  const el = node.nodeType === 1 ? node : node.parentElement
  return Boolean(el?.closest?.(SKIP_SELECTOR))
}

function localizeTextNode(node) {
  if (skipped(node)) return
  const current = node.nodeValue ?? ''
  const stored = TEXT_ORIGINALS.get(node)
  const scope = scopeOf(node)
  // 页面脚本可能改写同一文本节点：含中文就是新的源文案；不含中文且既不是旧原文也不是旧译文，说明它被改成了动态值。
  if (stored === undefined || /[\u4e00-\u9fff]/.test(current)) {
    TEXT_ORIGINALS.set(node, current)
  } else if (current !== stored && current !== renderOriginal(stored, 'en', scope)) {
    TEXT_ORIGINALS.set(node, current)
  }
  const original = TEXT_ORIGINALS.get(node)
  if (original === undefined) return
  const next = localizeString(original, scope)
  if (node.nodeValue !== next) node.nodeValue = next
}

function localizeAttr(el, attr) {
  if (!el.hasAttribute?.(attr)) return
  let map = ATTR_ORIGINALS.get(el)
  if (!map) {
    map = new Map()
    ATTR_ORIGINALS.set(el, map)
  }
  const current = el.getAttribute(attr) ?? ''
  const stored = map.get(attr)
  if (stored === undefined || /[\u4e00-\u9fff]/.test(current)) map.set(attr, current)
  else if (current !== stored && current !== renderOriginal(stored, 'en', scopeOf(el))) map.set(attr, current)
  const original = map.get(attr)
  if (original === undefined) return
  const next = localizeString(original, scopeOf(el))
  if (current !== next) el.setAttribute(attr, next)
}

function localizeNode(node) {
  if (!node) return
  if (node.nodeType === 3) {
    localizeTextNode(node)
    return
  }
  if (node.nodeType !== 1) return
  const blocked = node.matches?.(SKIP_SELECTOR)
  // 输入框与 textarea 本身不翻译文本，但 placeholder / title / aria-label 属于界面文案，照常本地化。
  if (blocked) {
    if (!node.matches?.('[data-no-i18n]')) for (const attr of ATTRS) localizeAttr(node, attr)
    return
  }
  for (const attr of ATTRS) localizeAttr(node, attr)
  for (const child of node.childNodes) localizeNode(child)
}

let applying = false
let observer = null

export function localizeDom(root = typeof document === 'undefined' ? null : document.body) {
  if (!root || typeof document === 'undefined') return
  applying = true
  try {
    localizeNode(root)
  } finally {
    applying = false
    observer?.takeRecords()
  }
}

function handleRecords(records) {
  if (applying || getLanguage() !== 'en') return
  applying = true
  try {
    for (const record of records) {
      if (record.type === 'characterData') {
        localizeTextNode(record.target)
      } else if (record.type === 'attributes') {
        localizeAttr(record.target, record.attributeName)
      } else if (record.type === 'childList') {
        for (const node of record.addedNodes) localizeNode(node)
      }
    }
  } finally {
    applying = false
    observer?.takeRecords()
  }
}

export function hasStoredLanguage() {
  try {
    return Boolean(parseLanguage(localStorage.getItem(STORAGE_KEY)))
  } catch {
    return false
  }
}

export function detectBrowserLanguage(navigatorLike: any = null) {
  try {
    const nav = navigatorLike ?? (globalThis as any).navigator
    const candidates = [nav?.language, ...(Array.isArray(nav?.languages) ? nav.languages : [])]
    for (const item of candidates) {
      const hit = languageFromLocaleTag(item)
      if (hit) return hit
    }
  } catch {
    // 没有 navigator 的环境（测试 / SSR）继续走兜底。
  }
  return null
}

export function initWebI18n({ root = document.body, navigatorLanguage = null }: any = {}) {
  const stored = parseLanguage(localStorage.getItem(STORAGE_KEY))
  if (stored) setLanguage(stored)
  else {
    // 用户没显式选过语言：跟随浏览器/系统语言，而不是固定中文。
    const detected = navigatorLanguage
      ? languageFromLocaleTag(navigatorLanguage)
      : detectBrowserLanguage()
    if (detected) setLanguage(detected)
  }
  localizeDom(root)
  if (!observer && typeof MutationObserver === 'function') {
    observer = new MutationObserver(handleRecords)
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS,
    })
  }
  return getLanguage()
}

export function applyWebLanguage(language, { root = document.body, persist = true }: any = {}) {
  const parsed = parseLanguage(language)
  if (!parsed) return getLanguage()
  setLanguage(parsed)
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, parsed)
    } catch {
      // 隐私模式下 localStorage 可能不可写；语言仍然在当前页面生效。
    }
  }
  localizeDom(root)
  return parsed
}