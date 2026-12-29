// 确定性数学表达式求值（手写词法 + 递归下降，禁用 eval / Function）。
// 支持 + - * / % ^（或 **）、括号、一元正负、常量 pi/e/tau、常用数学函数与多参数 min/max/round 等。

const MAX_LENGTH = 1000
const MAX_TOKENS = 600
const MAX_DEPTH = 64

const FUNCTIONS = {
  sqrt: { min: 1, max: 1, fn: ([x]) => { if (x < 0) throw new Error('sqrt 参数不能为负数'); return Math.sqrt(x) } },
  cbrt: { min: 1, max: 1, fn: ([x]) => Math.cbrt(x) },
  abs: { min: 1, max: 1, fn: ([x]) => Math.abs(x) },
  round: { min: 1, max: 2, fn: ([x, d = 0]) => { if (!Number.isInteger(d) || d < 0 || d > 12) throw new Error('round 的位数 d 必须是 0..12 的整数'); const k = 10 ** d; return Math.round(Number((x * k).toPrecision(12))) / k } },
  floor: { min: 1, max: 1, fn: ([x]) => Math.floor(x) },
  ceil: { min: 1, max: 1, fn: ([x]) => Math.ceil(x) },
  trunc: { min: 1, max: 1, fn: ([x]) => Math.trunc(x) },
  sign: { min: 1, max: 1, fn: ([x]) => Math.sign(x) },
  min: { min: 1, max: 64, fn: args => Math.min(...args) },
  max: { min: 1, max: 64, fn: args => Math.max(...args) },
  pow: { min: 2, max: 2, fn: ([a, b]) => a ** b },
  exp: { min: 1, max: 1, fn: ([x]) => Math.exp(x) },
  ln: { min: 1, max: 1, fn: ([x]) => { if (x <= 0) throw new Error('ln 参数必须大于 0'); return Math.log(x) } },
  log: { min: 1, max: 2, fn: ([x, base]) => { if (x <= 0) throw new Error('log 真数必须大于 0'); if (base === undefined) return Math.log10(x); if (base <= 0 || base === 1) throw new Error('log 底数必须大于 0 且不等于 1'); return Math.log(x) / Math.log(base) } },
  log10: { min: 1, max: 1, fn: ([x]) => { if (x <= 0) throw new Error('log10 参数必须大于 0'); return Math.log10(x) } },
  log2: { min: 1, max: 1, fn: ([x]) => { if (x <= 0) throw new Error('log2 参数必须大于 0'); return Math.log2(x) } },
  sin: { min: 1, max: 1, fn: ([x]) => Math.sin(x) },
  cos: { min: 1, max: 1, fn: ([x]) => Math.cos(x) },
  tan: { min: 1, max: 1, fn: ([x]) => { const r = Math.cos(x); if (Math.abs(r) < 1e-15) throw new Error('tan 在该角度无定义（余弦为 0）'); return Math.tan(x) } },
  asin: { min: 1, max: 1, fn: ([x]) => { if (x < -1 || x > 1) throw new Error('asin 参数必须在 [-1, 1] 内'); return Math.asin(x) } },
  acos: { min: 1, max: 1, fn: ([x]) => { if (x < -1 || x > 1) throw new Error('acos 参数必须在 [-1, 1] 内'); return Math.acos(x) } },
  atan: { min: 1, max: 1, fn: ([x]) => Math.atan(x) },
  atan2: { min: 2, max: 2, fn: ([y, x]) => Math.atan2(y, x) },
  hypot: { min: 1, max: 16, fn: args => Math.hypot(...args) },
  gcd: { min: 2, max: 2, fn: ([a, b]) => { let x = Math.abs(Math.trunc(a)), y = Math.abs(Math.trunc(b)); if (x !== a || y !== b) throw new Error('gcd 只接受整数'); while (y) { [x, y] = [y, x % y] } return x } },
  lcm: { min: 2, max: 2, fn: ([a, b]) => { let x = Math.abs(Math.trunc(a)), y = Math.abs(Math.trunc(b)); if (x !== a || y !== b) throw new Error('lcm 只接受整数'); if (!x || !y) return 0; let g = x, h = y; while (h) { [g, h] = [h, g % h] } return (x / g) * y } },
  fact: { min: 1, max: 1, fn: ([x]) => { if (!Number.isInteger(x) || x < 0 || x > 170) throw new Error('阶乘只支持 0..170 的整数'); let r = 1; for (let i = 2; i <= x; i++) r *= i; return r } },
}

const CONSTANTS = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI }

function tokenize(source) {
  const tokens = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (/\s/.test(ch)) { i++; continue }
    if (ch === 'π') { tokens.push({ type: 'ident', value: 'pi' }); i++; continue }
    if (/[0-9.]/.test(ch)) {
      if (ch === '0' && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
        const m = /^0[xX][0-9a-fA-F]+/.exec(source.slice(i))
        if (!m) throw new Error(`非法十六进制字面量，位置 ${i + 1}`)
        tokens.push({ type: 'num', value: Number.parseInt(m[0].slice(2), 16), pos: i })
        i += m[0].length
        continue
      }
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(source.slice(i))
      if (!m) throw new Error(`无法识别的数字，位置 ${i + 1}（附近：${source.slice(i, i + 12)}）`)
      const value = Number(m[0])
      if (!Number.isFinite(value)) throw new Error(`数值超出范围：${m[0]}`)
      tokens.push({ type: 'num', value, pos: i })
      i += m[0].length
      continue
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const m = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(source.slice(i))
      tokens.push({ type: 'ident', value: m[0].toLowerCase(), raw: m[0], pos: i })
      i += m[0].length
      continue
    }
    if (source.slice(i, i + 2) === '**') { tokens.push({ type: 'op', value: '^', pos: i }); i += 2; continue }
    if ('+-*/%^'.includes(ch)) { tokens.push({ type: 'op', value: ch, pos: i }); i++; continue }
    if (ch === '(' || ch === ')' || ch === ',') { tokens.push({ type: ch, value: ch, pos: i }); i++; continue }
    throw new Error(`不允许的字符 "${ch}"（位置 ${i + 1}）。只支持数字、+ - * / % ^ 括号、逗号与内置数学函数；不支持变量、赋值或任意代码。`)
  }
  if (tokens.length > MAX_TOKENS) throw new Error(`表达式过复杂（超过 ${MAX_TOKENS} 个词法单元）`)
  tokens.push({ type: 'end', value: '', pos: source.length })
  return tokens
}

const PREC = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2, '^': 4 }

function applyBinary(op, a, b) {
  if (op === '+') return a + b
  if (op === '-') return a - b
  if (op === '*') return a * b
  if (op === '/') {
    if (b === 0) throw new Error('除数不能为 0（division by zero）')
    return a / b
  }
  if (op === '%') {
    if (b === 0) throw new Error('取模的除数不能为 0')
    return a % b
  }
  if (op === '^') return a ** b
  throw new Error(`未知运算符 ${op}`)
}

export function evaluateExpression(expression) {
  if (typeof expression !== 'string' || !expression.trim()) {
    throw new Error('请提供非空数学表达式字符串，例如 "(128 * 1.15 - 20) / 3"')
  }
  const src = expression.trim()
  if (src.length > MAX_LENGTH) throw new Error(`表达式过长（${src.length} 字符，上限 ${MAX_LENGTH}）`)
  const tokens = tokenize(src)
  let pos = 0

  const peek = () => tokens[pos]
  const next = () => tokens[pos++]

  function expect(type, hint) {
    const tok = tokens[pos]
    if (tok.type !== type) throw new Error(`位置 ${tok.pos + 1}：期望 ${hint ?? type}，实际遇到 "${tok.value || '末尾'}"`)
    return next()
  }

  function parseExpr(minPrec, depth) {
    if (depth > MAX_DEPTH) throw new Error('括号嵌套过深（超过 64 层）')
    let left = parsePrefix(depth)
    for (;;) {
      const tok = peek()
      if (tok.type !== 'op' || !(tok.value in PREC)) break
      const prec = PREC[tok.value]
      if (prec < minPrec) break
      next()
      // 乘方右结合（2^3^2 = 2^(3^2)）；加减乘除模左结合。
      const right = parseExpr(tok.value === '^' ? prec : prec + 1, depth + 1)
      left = applyBinary(tok.value, left, right)
      if (!Number.isFinite(left)) throw new Error(`运算结果溢出（非有限数）：${tok.value}`)
    }
    return left
  }

  function parsePrefix(depth) {
    const tok = peek()
    if (tok.type === 'op' && (tok.value === '-' || tok.value === '+')) {
      next()
      const v = parseExpr(3, depth + 1)
      return tok.value === '-' ? -v : v
    }
    if (tok.type === 'num') { next(); return tok.value }
    if (tok.type === '(') {
      next()
      const v = parseExpr(0, depth + 1)
      expect(')', '右括号 ")"')
      return v
    }
    if (tok.type === 'ident') {
      next()
      if (peek().type === '(') {
        next()
        const args = []
        if (peek().type !== ')') {
          for (;;) {
            args.push(parseExpr(0, depth + 1))
            if (peek().type === ',') { next(); continue }
            break
          }
        }
        expect(')', `函数 ${tok.raw} 的右括号 ")"`)
        const spec = FUNCTIONS[tok.value]
        if (!spec) throw new Error(`未知函数 "${tok.raw}"。支持：${Object.keys(FUNCTIONS).join(', ')}`)
        if (args.length < spec.min || args.length > spec.max) {
          throw new Error(`函数 ${tok.raw} 参数个数不对：期望 ${spec.min === spec.max ? spec.min : `${spec.min}–${spec.max}`} 个，实际 ${args.length} 个`)
        }
        const result = spec.fn(args)
        if (!Number.isFinite(result)) throw new Error(`函数 ${tok.raw} 结果不是有限实数（定义域错误或上溢）`)
        return result
      }
      if (tok.value in CONSTANTS) return CONSTANTS[tok.value]
      throw new Error(`未知标识符 "${tok.raw}"（位置 ${tok.pos + 1}）。支持常量 pi、e、tau 和函数名；不支持未定义变量。`)
    }
    throw new Error(`位置 ${tok.pos + 1}：意外的 "${tok.value || '表达式结束'}"，此处应为数字、函数或括号`)
  }

  const value = parseExpr(0, 0)
  if (peek().type !== 'end') {
    const tok = peek()
    throw new Error(`位置 ${tok.pos + 1} 存在多余内容 "${tok.value}"（如果是相邻乘积，请显式写 *，如 2*pi）`)
  }
  if (!Number.isFinite(value)) throw new Error('计算结果不是有限实数')
  return value
}

export function formatMathResult(value, precision = 12) {
  if (!Number.isFinite(value)) throw new Error('结果非有限实数')
  const digits = Number.isInteger(precision) && precision >= 1 && precision <= 15 ? precision : 12
  if (value === 0) return '0'
  // 消除 0.1+0.2=0.30000000000000004 这类 IEEE754 显示尾差，同时保留足够有效数字。
  const cleaned = Number(value.toPrecision(digits))
  return Object.is(cleaned, -0) ? '0' : String(cleaned)
}
