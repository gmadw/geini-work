// 零依赖语法高亮：只把原文切成 token，不生成 HTML、不碰 DOM。
// Web 预览与 TUI 代码块共用这一份规则；扫描器按语言拆在 code / markup / markdown。

import { coalesce } from './core.js'
import { codeConfig, scanCode } from './code.js'
import { scanCss, scanMarkup } from './markup.js'
import { scanMarkdown } from './markdown.js'

const LANGUAGE_BY_EXTENSION = {
  js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js',
  json: 'json', jsonc: 'json', json5: 'json',
  py: 'python', pyw: 'python', pyi: 'python',
  sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', env: 'shell',
  bat: 'cmd', cmd: 'cmd',
  yml: 'yaml', yaml: 'yaml', toml: 'toml',
  sql: 'sql',
  go: 'clike', rs: 'clike', java: 'clike', c: 'clike', h: 'clike', cc: 'clike', cpp: 'clike',
  cxx: 'clike', hpp: 'clike', cs: 'clike', php: 'clike', swift: 'clike', kt: 'clike', kts: 'clike',
  dart: 'clike', scala: 'clike', m: 'clike', mm: 'clike',
  rb: 'ruby', lua: 'lua',
  html: 'html', htm: 'html', xhtml: 'html', svg: 'html', xml: 'html', vue: 'html', svelte: 'html',
  css: 'css', scss: 'css', less: 'css',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
}

const LANGUAGE_BY_NAME = {
  dockerfile: 'shell',
  makefile: 'clike',
  'cmakelists.txt': 'clike',
}

// 围栏代码块写的是语言标签，不是扩展名：`javascript` / `typescript` / `bash` 都要认。
const LANGUAGE_BY_LABEL = {
  js: 'js', javascript: 'js', ts: 'js', typescript: 'js', jsx: 'js', tsx: 'js',
  json: 'json', jsonc: 'json', json5: 'json',
  py: 'python', python: 'python',
  sh: 'shell', shell: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', console: 'shell',
  bat: 'cmd', cmd: 'cmd', batch: 'cmd',
  yml: 'yaml', yaml: 'yaml', toml: 'toml',
  sql: 'sql',
  go: 'clike', golang: 'clike', rs: 'clike', rust: 'clike', java: 'clike',
  c: 'clike', cpp: 'clike', 'c++': 'clike', csharp: 'clike', 'c#': 'clike', cs: 'clike',
  php: 'clike', swift: 'clike', kt: 'clike', kotlin: 'clike', dart: 'clike', scala: 'clike',
  rb: 'ruby', ruby: 'ruby', lua: 'lua',
  html: 'html', htm: 'html', xhtml: 'html', svg: 'html', xml: 'html', vue: 'html', svelte: 'html',
  css: 'css', scss: 'css', less: 'css',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown', text: '',
}

export function languageOf(path) {
  const name = String(path ?? '').replace(/\\/g, '/').split('/').pop().toLowerCase()
  if (!name) return ''
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 ? name.slice(dot + 1) : ''
  return LANGUAGE_BY_EXTENSION[extension] ?? LANGUAGE_BY_NAME[name] ?? ''
}

export function languageFromLabel(label) {
  const key = String(label ?? '').trim().toLowerCase()
  if (!key) return ''
  return LANGUAGE_BY_LABEL[key] ?? LANGUAGE_BY_EXTENSION[key] ?? ''
}

export function highlight(code, language) {
  const text = String(code ?? '')
  if (!text) return []
  const id = String(language ?? '').toLowerCase()
  let tokens
  if (id === 'html') tokens = scanMarkup(text)
  else if (id === 'css') tokens = scanCss(text)
  else if (id === 'markdown') tokens = scanMarkdown(text)
  else tokens = scanCode(text, codeConfig(id))
  return coalesce(tokens)
}
