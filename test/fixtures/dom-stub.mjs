// 最小 DOM 桩：让 web/format.js 与 web/mermaid.js 能在 Node 里渲染出来，
// 用来断言渲染出的结构与按钮行为（复制、导出）。只在单个 check 里装上，用完还原。

class StubElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.children = []
    this.attrs = {}
    this.style = {}
    this.listeners = {}
    this.parentNode = null
    this._text = ''
    this._classes = new Set()
  }

  get className() {
    return [...this._classes].join(' ')
  }

  set className(value) {
    this._classes = new Set(String(value ?? '').split(/\s+/).filter(Boolean))
  }

  get classList() {
    const owner = this
    return {
      contains: name => owner._classes.has(name),
      add: name => owner._classes.add(name),
      remove: name => owner._classes.delete(name),
      toggle(name, force) {
        const on = force ?? !owner._classes.has(name)
        if (on) owner._classes.add(name)
        else owner._classes.delete(name)
        return on
      },
    }
  }

  append(...nodes) {
    for (const node of nodes) {
      if (!node) continue
      if (node.isFragment) {
        for (const child of [...node.children]) this.append(child)
        continue
      }
      node.parentNode = this
      this.children.push(node)
    }
  }

  replaceChildren(...nodes) {
    this._text = ''
    this.children = []
    this.append(...nodes)
  }

  remove() {
    const parent = this.parentNode
    if (!parent) return
    parent.children = parent.children.filter(child => child !== this)
    this.parentNode = null
  }

  setAttribute(name, value) {
    this.attrs[name] = String(value)
  }

  getAttribute(name) {
    return this.attrs[name] ?? null
  }

  addEventListener(type, handler) {
    this.listeners[type] ??= []
    this.listeners[type].push(handler)
  }

  click() {
    for (const handler of this.listeners.click ?? []) handler()
  }

  set textContent(value) {
    this._text = String(value)
    this.children = []
  }

  get textContent() {
    if (this.children.length === 0) return this._text
    return this._text + this.children.map(child => child.textContent).join('')
  }

  querySelectorAll(selector) {
    const wanted = selector.startsWith('.') ? selector.slice(1) : null
    const found = []
    const walk = node => {
      for (const child of node.children) {
        // 文本节点没有类名与标签名，只参与遍历。
        if (child._classes && (wanted ? child._classes.has(wanted) : child.tagName === selector.toUpperCase())) found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

class StubText {
  constructor(text) {
    this._text = String(text)
    this.children = []
    this.attrs = {}
  }

  get textContent() {
    return this._text
  }
}

class StubImage {
  constructor() {
    this.width = 0
    this.height = 0
    this.onload = null
    this.onerror = null
    this._src = ''
  }

  set src(value) {
    this._src = value
    queueMicrotask(() => {
      if (this.onload) this.onload()
    })
  }

  get src() {
    return this._src
  }
}

class StubFragment extends StubElement {
  constructor() {
    super('#fragment')
    this.isFragment = true
  }
}

const CSS_VARIABLES = {
  '--paper': '#ffffff',
  '--line-strong': '#cbd2d2',
  '--accent-soft': '#e4f2ec',
  '--accent': '#0f7a5f',
  '--ink': '#131a19',
  '--ink-2': '#3a4644',
  '--ui': 'ui-sans-serif, system-ui, sans-serif',
}

export function installDom() {
  const copied = []
  const downloads = []
  const anchors = []
  const body = new StubElement('body')
  const documentElement = new StubElement('html')

  const document = {
    body,
    documentElement,
    createElement: tag => {
      const element = new StubElement(tag)
      if (String(tag).toLowerCase() === 'canvas') {
        element.width = 0
        element.height = 0
        element.getContext = () => ({ fillStyle: '', fillRect() {}, scale() {}, drawImage() {} })
        element.toBlob = callback => callback(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }))
      }
      if (String(tag).toLowerCase() === 'a') {
        // 下载靠 <a download> 触发，链接点完就被移除，所以点击时就把名字记下来。
        const click = element.click.bind(element)
        element.click = () => {
          anchors.push({ name: element.attrs.download ?? '', href: element.attrs.href ?? '' })
          click()
        }
      }
      return element
    },
    createElementNS: (_namespace, tag) => new StubElement(tag),
    createTextNode: text => new StubText(text),
    createDocumentFragment: () => new StubFragment(),
    execCommand: () => false,
  }

  const saved = {
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    getComputedStyle: Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle'),
    Image: Object.getOwnPropertyDescriptor(globalThis, 'Image'),
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
  }

  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })

  define('document', document)
  define('navigator', { clipboard: { writeText: async text => { copied.push(text) } } })
  define('getComputedStyle', () => ({ getPropertyValue: name => CSS_VARIABLES[name] ?? '' }))
  define('Image', StubImage)
  URL.createObjectURL = blob => {
    const url = `blob:stub/${downloads.length}`
    downloads.push({ url, blob })
    return url
  }
  URL.revokeObjectURL = () => {}

  return {
    copied,
    downloads,
    anchors,
    restore() {
      for (const [name, descriptor] of Object.entries(saved)) {
        if (name === 'createObjectURL') { URL.createObjectURL = saved.createObjectURL; continue }
        if (name === 'revokeObjectURL') { URL.revokeObjectURL = saved.revokeObjectURL; continue }
        if (descriptor) Object.defineProperty(globalThis, name, descriptor)
        else delete globalThis[name]
      }
    },
  }
}
