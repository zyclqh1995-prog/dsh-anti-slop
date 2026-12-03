// Sliding-window state + Reply Action Pool rotation.
// Stores only lightweight metadata for the last N sent replies per scene:
// { actionId, skeleton, opening8, tailTag, ts }

import fs from 'node:fs'
import path from 'node:path'

export function extractOpening8(text) {
  return String(text || '')
    .replace(/\[表情:[^\]]+\]/g, '')
    .replace(/^[\s「“（(\[*]+/, '')
    .trim()
    .slice(0, 8)
}

export function extractTailTag(text) {
  const s = String(text || '')
    .replace(/\[表情:[^\]]+\]/g, '')
    .trim()
  const clean = s.replace(/[。！!？?～~\s」”）)]+$/, '')
  return clean.slice(-4)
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
    const tmpPath = `${this.statePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8')
    fs.renameSync(tmpPath, this.statePath)
  }

  getRecent(windowKey, windowSize = 5) {
    const arr = this.state[windowKey] || []
    return arr.slice(-windowSize)
  }

  pickAction(windowKey, actionPool, windowSize = 5, excludeIds = []) {
    if (!Array.isArray(actionPool) || actionPool.length === 0) {
      return { id: 'default', label: '自然回应', instruction: '直接自然回应对方内容。' }
    }
    const recent = this.getRecent(windowKey, windowSize)
    const excluded = new Set(excludeIds)
    const lastActionId = recent.length ? recent[recent.length - 1].actionId : null

    // Count frequency in recent window
    const freq = {}
    for (const r of recent) freq[r.actionId] = (freq[r.actionId] || 0) + 1

    const candidates = actionPool.filter(a => !excluded.has(a.id) && a.id !== lastActionId)
    const pool = candidates.length ? candidates : actionPool.filter(a => !excluded.has(a.id))
    const finalPool = pool.length ? pool : actionPool

    // Pick least-recently / least-frequently used action
    finalPool.sort((a, b) => (freq[a.id] || 0) - (freq[b.id] || 0))
    const minFreq = freq[finalPool[0].id] || 0
    const tied = finalPool.filter(a => (freq[a.id] || 0) === minFreq)
    return tied[Math.floor(Math.random() * tied.length)]
  }

  record(windowKey, entry, maxKeep = 20) {
    if (!this.state[windowKey]) this.state[windowKey] = []
    const cleanText = String(entry.text || '').replace(/\[表情:[^\]]+\]/g, '').trim()
    this.state[windowKey].push({
      actionId: entry.actionId || 'unknown',
      skeleton: entry.skeleton || 'plain',
      opening8: extractOpening8(entry.text),
      tailTag: extractTailTag(entry.text),
      endsWithQuestion: /[?？]\s*$/.test(cleanText),
      ts: new Date().toISOString(),
    })
    if (this.state[windowKey].length > maxKeep) {
      this.state[windowKey] = this.state[windowKey].slice(-maxKeep)
    }
    this._save()
  }
}
