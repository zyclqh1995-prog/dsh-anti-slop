// 每个场景记最近几条回复的轻量特征（开头、结尾、用了哪个动作），
// 用来轮换接话动作、判断有没有在复读。

import fs from 'node:fs'
import path from 'node:path'
import { stripEmotes } from './text.mjs'

const FALLBACK_ACTION = { id: 'default', label: '自然回应', instruction: '直接自然回应对方内容。' }

export function extractOpening8(text) {
  return stripEmotes(text)
    .replace(/^[\s「“（(\[*]+/, '')
    .trim()
    .slice(0, 8)
}

export function extractTailTag(text) {
  return stripEmotes(text)
    .trim()
    .replace(/[。！!？?～~\s」”）)]+$/, '')
    .slice(-4)
}

export class ActionWindow {
  constructor(statePath) {
    this.statePath = statePath
    this.state = this._load()
  }

  _load() {
    if (!this.statePath || !fs.existsSync(this.statePath)) return {}
    try {
      return JSON.parse(fs.readFileSync(this.statePath, 'utf8')) || {}
    } catch {
      return {}
    }
  }

  _save() {
    if (!this.statePath) return
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true })
    // 先写临时文件再 rename，进程中途挂了也不会留下半截 JSON
    const tmp = `${this.statePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8')
    fs.renameSync(tmp, this.statePath)
  }

  getRecent(windowKey, windowSize = 5) {
    return (this.state[windowKey] || []).slice(-windowSize)
  }

  // 选最近用得最少的动作，并且不和上一轮重复；并列的随机挑
  pickAction(windowKey, actionPool, windowSize = 5, excludeIds = []) {
    if (!Array.isArray(actionPool) || actionPool.length === 0) return FALLBACK_ACTION

    const recent = this.getRecent(windowKey, windowSize)
    const excluded = new Set(excludeIds)
    const lastId = recent.at(-1)?.actionId ?? null

    const freq = {}
    for (const r of recent) freq[r.actionId] = (freq[r.actionId] || 0) + 1
    const used = a => freq[a.id] || 0

    let pool = actionPool.filter(a => !excluded.has(a.id) && a.id !== lastId)
    if (!pool.length) pool = actionPool.filter(a => !excluded.has(a.id))
    if (!pool.length) pool = actionPool

    const minUsed = Math.min(...pool.map(used))
    const tied = pool.filter(a => used(a) === minUsed)
    return tied[Math.floor(Math.random() * tied.length)]
  }

  record(windowKey, entry, maxKeep = 20) {
    const list = this.state[windowKey] || (this.state[windowKey] = [])
    list.push({
      actionId: entry.actionId || 'unknown',
      skeleton: entry.skeleton || 'plain',
      opening8: extractOpening8(entry.text),
      tailTag: extractTailTag(entry.text),
      endsWithQuestion: /[?？]\s*$/.test(stripEmotes(entry.text).trim()),
      ts: new Date().toISOString(),
    })
    if (list.length > maxKeep) this.state[windowKey] = list.slice(-maxKeep)
    this._save()
  }
}
