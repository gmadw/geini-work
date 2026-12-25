// 参数校验小工具：内置服务器共用，零依赖。
// 统一报错格式「哪个参数 + 期望什么 + 实际是什么」，让模型一次就能改对。

import { resolve as resolveRoot, sep } from 'node:path'

export function requireString(args, key, { max = 4000 } = {}) {
  const value = args?.[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`参数 "${key}" 必须是非空字符串`)
  }
  if (value.length > max) throw new Error(`参数 "${key}" 过长（${value.length} > ${max} 字符）`)
  return value
}

export function optionalString(args, key, fallback = '') {
  const value = args?.[key]
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'string') throw new Error(`参数 "${key}" 必须是字符串`)
  return value
}

export function optionalInt(args, key, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const value = args?.[key]
  if (value === undefined || value === null || value === '') return fallback
  const num = typeof value === 'string' ? Number(value) : value
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new Error(`参数 "${key}" 必须是 ${min}–${max} 之间的整数，收到 ${JSON.stringify(value)}`)
  }
  return num
}

export function optionalBool(args, key, fallback = false) {
  const value = args?.[key]
  if (value === undefined || value === null) return fallback
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  throw new Error(`参数 "${key}" 必须是布尔值`)
}

export function optionalStringArray(args, key, { max = 200 } = {}) {
  const value = args?.[key]
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(`参数 "${key}" 必须是字符串数组`)
  }
  if (value.length > max) throw new Error(`参数 "${key}" 最多 ${max} 项`)
  return value
}

// 相对路径解析到工作区根，逃出根目录的路径直接拒绝：内置服务器只读本项目。
export function resolveInside(root, target) {
  const value = requireString({ target }, 'target')
  const resolved = resolveRoot(root, value)
  if (resolved !== root && !resolved.startsWith(root + sep)) {
    throw new Error(`路径 "${value}" 超出了工作区 ${root}`)
  }
  return resolved
}

export function formatBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = Number(bytes) || 0
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`
}
