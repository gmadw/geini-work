import { isIP } from 'node:net'

export const MAX_BODY_BYTES = 1_000_000

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

export function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

export function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0
    let settled = false
    const chunks = []
    const fail = error => {
      if (settled) return
      settled = true
      req.removeListener('end', onEnd)
      req.removeListener('error', onError)
      reject(error)
    }
    const onData = chunk => {
      if (settled) return
      size += chunk.length
      if (size > maxBytes) {
        chunks.length = 0
        fail(new HttpError(413, 'request body too large'))
        req.resume()
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      if (settled) return
      settled = true
      req.removeListener('error', onError)
      resolve(Buffer.concat(chunks).toString('utf8'))
    }
    const onError = error => fail(error)
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
  })
}

export function readBytes(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0
    let settled = false
    const chunks = []
    const fail = error => {
      if (settled) return
      settled = true
      req.removeListener('end', onEnd)
      req.removeListener('error', onError)
      reject(error)
    }
    const onData = chunk => {
      if (settled) return
      size += chunk.length
      if (size > maxBytes) {
        chunks.length = 0
        fail(new HttpError(413, 'request body too large'))
        req.resume()
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      if (settled) return
      settled = true
      req.removeListener('error', onError)
      resolve(Buffer.concat(chunks))
    }
    const onError = error => fail(error)
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
  })
}

export async function readJson(req, maxBytes = MAX_BODY_BYTES) {
  const raw = await readBody(req, maxBytes)
  if (!raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('body must be a JSON object')
    }
    return parsed
  } catch (error) {
    throw new HttpError(400, `invalid JSON body: ${error.message}`)
  }
}

export function isLoopbackHost(host) {
  const value = String(host ?? '').replace(/^\[|\]$/g, '').toLowerCase()
  if (value === 'localhost' || value === '::1') return true
  if (isIP(value) === 4) {
    return value.split('.').every(part => Number(part) >= 0 && Number(part) <= 255) && value.startsWith('127.')
  }
  return false
}
