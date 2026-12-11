const MARK_SPEC =
  '300-36f,483-489,591-5bd,5bf-5bf,5c1-5c2,5c4-5c5,5c7-5c7,610-61a,64b-65f,670-670,6d6-6dc,6df-6e4,6e7-6e8,6ea-6ed,711-711,730-74a,7a6-7b0,7eb-7f3,7fd-7f' +
  'd,816-819,81b-823,825-827,829-82d,859-85b,897-89f,8ca-8e1,8e3-903,93a-93c,93e-94f,951-957,962-963,981-983,9bc-9bc,9be-9c4,9c7-9c8,9cb-9cd,9d7-9d7,9e2-' +
  '9e3,9fe-9fe,a01-a03,a3c-a3c,a3e-a42,a47-a48,a4b-a4d,a51-a51,a70-a71,a75-a75,a81-a83,abc-abc,abe-ac5,ac7-ac9,acb-acd,ae2-ae3,afa-aff,b01-b03,b3c-b3c,b3' +
  'e-b44,b47-b48,b4b-b4d,b55-b57,b62-b63,b82-b82,bbe-bc2,bc6-bc8,bca-bcd,bd7-bd7,c00-c04,c3c-c3c,c3e-c44,c46-c48,c4a-c4d,c55-c56,c62-c63,c81-c83,cbc-cbc,' +
  'cbe-cc4,cc6-cc8,cca-ccd,cd5-cd6,ce2-ce3,cf3-cf3,d00-d03,d3b-d3c,d3e-d44,d46-d48,d4a-d4d,d57-d57,d62-d63,d81-d83,dca-dca,dcf-dd4,dd6-dd6,dd8-ddf,df2-df' +
  '3,e31-e31,e34-e3a,e47-e4e,eb1-eb1,eb4-ebc,ec8-ece,f18-f19,f35-f35,f37-f37,f39-f39,f3e-f3f,f71-f84,f86-f87,f8d-f97,f99-fbc,fc6-fc6,102b-103e,1056-1059,' +
  '105e-1060,1062-1064,1067-106d,1071-1074,1082-108d,108f-108f,109a-109d,135d-135f,1712-1715,1732-1734,1752-1753,1772-1773,17b4-17d3,17dd-17dd,180b-180d,' +
  '180f-180f,1885-1886,18a9-18a9,1920-192b,1930-193b,1a17-1a1b,1a55-1a5e,1a60-1a7c,1a7f-1a7f,1ab0-1add,1ae0-1aeb,1b00-1b04,1b34-1b44,1b6b-1b73,1b80-1b82,' +
  '1ba1-1bad,1be6-1bf3,1c24-1c37,1cd0-1cd2,1cd4-1ce8,1ced-1ced,1cf4-1cf4,1cf7-1cf9,1dc0-1dff,20d0-20f0,2cef-2cf1,2d7f-2d7f,2de0-2dff,302a-302f,3099-309a,' +
  'a66f-a672,a674-a67d,a69e-a69f,a6f0-a6f1,a802-a802,a806-a806,a80b-a80b,a823-a827,a82c-a82c,a880-a881,a8b4-a8c5,a8e0-a8f1,a8ff-a8ff,a926-a92d,a947-a953,' +
  'a980-a983,a9b3-a9c0,a9e5-a9e5,aa29-aa36,aa43-aa43,aa4c-aa4d,aa7b-aa7d,aab0-aab0,aab2-aab4,aab7-aab8,aabe-aabf,aac1-aac1,aaeb-aaef,aaf5-aaf6,abe3-abea,' +
  'abec-abed,fb1e-fb1e,fe00-fe0f,fe20-fe2f,101fd-101fd,102e0-102e0,10376-1037a,10a01-10a03,10a05-10a06,10a0c-10a0f,10a38-10a3a,10a3f-10a3f,10ae5-10ae6,10' +
  'd24-10d27,10d69-10d6d,10eab-10eac,10efa-10eff,10f46-10f50,10f82-10f85,11000-11002,11038-11046,11070-11070,11073-11074,1107f-11082,110b0-110ba,110c2-11' +
  '0c2,11100-11102,11127-11134,11145-11146,11173-11173,11180-11182,111b3-111c0,111c9-111cc,111ce-111cf,1122c-11237,1123e-1123e,11241-11241,112df-112ea,11' +
  '300-11303,1133b-1133c,1133e-11344,11347-11348,1134b-1134d,11357-11357,11362-11363,11366-1136c,11370-11374,113b8-113c0,113c2-113c2,113c5-113c5,113c7-11' +
  '3ca,113cc-113d0,113d2-113d2,113e1-113e2,11435-11446,1145e-1145e,114b0-114c3,115af-115b5,115b8-115c0,115dc-115dd,11630-11640,116ab-116b7,1171d-1172b,11' +
  '82c-1183a,11930-11935,11937-11938,1193b-1193e,11940-11940,11942-11943,119d1-119d7,119da-119e0,119e4-119e4,11a01-11a0a,11a33-11a39,11a3b-11a3e,11a47-11' +
  'a47,11a51-11a5b,11a8a-11a99,11b60-11b67,11c2f-11c36,11c38-11c3f,11c92-11ca7,11ca9-11cb6,11d31-11d36,11d3a-11d3a,11d3c-11d3d,11d3f-11d45,11d47-11d47,11' +
  'd8a-11d8e,11d90-11d91,11d93-11d97,11ef3-11ef6,11f00-11f01,11f03-11f03,11f34-11f3a,11f3e-11f42,11f5a-11f5a,13440-13440,13447-13455,1611e-1612f,16af0-16' +
  'af4,16b30-16b36,16f4f-16f4f,16f51-16f87,16f8f-16f92,16fe4-16fe4,16ff0-16ff1,1bc9d-1bc9e,1cf00-1cf2d,1cf30-1cf46,1d165-1d169,1d16d-1d172,1d17b-1d182,1d' +
  '185-1d18b,1d1aa-1d1ad,1d242-1d244,1da00-1da36,1da3b-1da6c,1da75-1da75,1da84-1da84,1da9b-1da9f,1daa1-1daaf,1e000-1e006,1e008-1e018,1e01b-1e021,1e023-1e' +
  '024,1e026-1e02a,1e08f-1e08f,1e130-1e136,1e2ae-1e2ae,1e2ec-1e2ef,1e4ec-1e4ef,1e5ee-1e5ef,1e6e3-1e6e3,1e6e6-1e6e6,1e6ee-1e6ef,1e6f5-1e6f5,1e8d0-1e8d6,1e' +
  '944-1e94a,e0100-e01ef'

const MARK_RANGES = new Uint32Array((MARK_SPEC.split(',').length) * 2)
const MARK_BLOCKS = new Uint8Array(0x1100)

let slot = 0
for (const part of MARK_SPEC.split(',')) {
  const dash = part.indexOf('-')
  const start = parseInt(part.slice(0, dash), 16)
  const end = parseInt(part.slice(dash + 1), 16)
  MARK_RANGES[slot++] = start
  MARK_RANGES[slot++] = end
  for (let block = start >> 8; block <= end >> 8; block++) MARK_BLOCKS[block] = 1
}

function isMark(code) {
  if (MARK_BLOCKS[code >> 8] === 0) return false
  let lo = 0
  let hi = (MARK_RANGES.length >> 1) - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (code < MARK_RANGES[mid * 2]) hi = mid - 1
    else if (code > MARK_RANGES[mid * 2 + 1]) lo = mid + 1
    else return true
  }
  return false
}

export function charWidth(char) {
  const code = char.codePointAt(0)
  if (code < 0x300) return 1
  if (code === 0x200d || isMark(code)) return 0
  const wide =
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff)
  return wide ? 2 : 1
}

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g
const NEEDS_SANITIZE = /[\x00-\x08\x0b-\x1f\x7f\r\x1b]/

export function sanitizeTuiText(value) {
  const text = String(value ?? '')
  if (!NEEDS_SANITIZE.test(text)) return text
  return text.replace(/\r\n?/g, '\n').replace(ANSI, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ')
}

export function displayWidth(text) {
  let used = 0
  for (const char of sanitizeTuiText(text)) used += charWidth(char)
  return used
}

function wrapSanitized(raw, limit, lines) {
  if (!raw) {
    lines.push('')
    return
  }
  let line = ''
  let used = 0
  for (const char of raw) {
    const size = charWidth(char)
    if (used + size > limit && line) {
      lines.push(line)
      line = ''
      used = 0
    }
    if (size > limit) continue
    line += char
    used += size
  }
  lines.push(line)
}

export function wrapTuiLines(text, width = 80) {
  const limit = Math.max(1, width)
  const lines = []
  for (const raw of sanitizeTuiText(text).split('\n')) wrapSanitized(raw, limit, lines)
  return lines.length ? lines : ['']
}

export function wrapSanitizedLines(text, width = 80) {
  const limit = Math.max(1, width)
  const lines = []
  for (const raw of text.split('\n')) wrapSanitized(raw, limit, lines)
  return lines.length ? lines : ['']
}

export function clipTuiLine(line, width) {
  const limit = Math.max(0, width)
  let out = ''
  let used = 0
  for (const char of sanitizeTuiText(line)) {
    const cells = charWidth(char)
    if (used + cells > limit) break
    out += char
    used += cells
  }
  return out + ' '.repeat(Math.max(0, limit - used))
}

export function fitTuiText(text, width) {
  const limit = Math.max(0, width)
  let out = ''
  let used = 0
  for (const char of sanitizeTuiText(text)) {
    const size = charWidth(char)
    if (used + size > limit) break
    out += char
    used += size
  }
  return out
}

export function sliceTuiCells(text, start, end) {
  const from = Math.max(0, Math.floor(start))
  const to = Math.max(from, Math.floor(end))
  let out = ''
  let used = 0
  for (const char of sanitizeTuiText(text)) {
    if (used >= to) break
    const size = charWidth(char)
    if (used >= from || used + size > from) out += char
    used += size
  }
  return out
}

export function layoutTuiInput(input, cursor, width) {
  const chars = Array.from(sanitizeTuiText(input))
  const index = Math.max(0, Math.min(cursor, chars.length))
  const widths = chars.map(charWidth)
  const total = widths.reduce((sum, size) => sum + size, 0)
  const cursorOffset = widths.slice(0, index).reduce((sum, size) => sum + size, 0)
  const cap = Math.max(1, Math.max(1, width - 2) - 1)
  const maxStart = Math.max(0, total - cap)
  const start = Math.min(Math.max(0, cursorOffset - cap), maxStart)

  let text = ''
  let offset = 0
  for (let position = 0; position < chars.length; position++) {
    const size = widths[position]
    if (offset >= start && offset - start + size <= cap) text += chars[position]
    offset += size
  }
  const column = Math.max(0, Math.min(cursorOffset - start, cap))
  return { text, column }
}