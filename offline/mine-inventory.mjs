#!/usr/bin/env node
// Zero-Hardcoding Offline Inventory Miner (`mine-inventory.mjs`)
// Reads DSH exported dialogue `.txt` files OR plugin `raw_outputs.jsonl` logs,
// statistically discovers THIS character's own over-represented self-references,
// catchphrases, emoji tails, openers, and skeleton patterns, and writes:
//   - data/slop-profile.json
//   - data/positive-examples.json
//   - data/negative-cases.json

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { extractOpening8 } from '../core/action-window.mjs'
import { isCustomerServiceReply, scoreReply } from '../core/local-scorer.mjs'
import { isTechnicalTurn } from '../core/scene-router.mjs'

const TECH_FILTER_RE = /```|NapCat|\.mjs|\.ts|\.json|\.yml|git |node |npm |python|pwsh|powershell|\bDSH\b|\bCordis\b|\bAPI\b|\bCLI\b|Word|补丁|权限|插件|token_usage|buildContext|LongMemEval|PersonaMem|recall|retract|store\.json|报错|脚本|代码|端口|进程|数据库|日志|环境变量|会话|人设|模型|记忆库|记忆系统/i

const COMMON_STOP_2GRAMS = new Set([
  '这个', '那个', '不是', '可以', '就是', '现在', '一下', '什么', '怎么', '因为',
  '所以', '但是', '如果', '不过', '没有', '还是', '已经', '直接', '自己', '我们',
  '你们', '他们', '时候', '知道', '觉得', '感觉', '今天', '明天', '昨天', '一点',
  '一个', '一样', '这样', '那样', '这么', '那么', '真的', '好像', '应该', '可能',
  '问题', '东西', '事情', '地方', '时间', '这里', '那里', '然后', '或者', '而且',
  '虽然', '只要', '只是', '一直', '出来', '起来', '进去', '回去', '过去', '过来',
  '不要', '不能', '不会', '不用', '不行', '好的', '好吧', '是的', '对的', '没啥',
  '的话', '的人', '的事', '的是', '我就', '你这', '我这', '那我', '那你', '给你',
  '帮你', '跟我', '和你', '我的', '你的', '他的', '她的', '它的', '看看', '聊聊',
  '说话', '聊天', '回复', '消息', '内容', '记录', '表情', '主人', '晚上', '其实',
  '确实', '实话', '这是', '那是', '之后', '之前', '以后', '以前', '要是', '那条',
  '这条', '一句', '完整', '改成', '的那', '刚才', '先看', '再看', '不用', '还有',
  '本来', '本身', '其实', '确实', '比如', '例如', '说明', '意思', '最后', '开始',
  '后面', '前面', '里面', '外面', '上面', '下面', '旁边', '一起', '一边', '一下',
  '有点', '有些', '很多', '比较', '非常', '特别', '挺好', '不错', '可以', '需要',
])

export function parseDshTextLogs(filePaths, botSpeaker = '') {
  const raw = filePaths.map(f => fs.readFileSync(f, 'utf8')).join('\n')
  const lines = raw.split(/\r?\n/)
  const headerRe = /^\[([^:\]]+):(\d+)\]\s+\[([^\]]+)\]\s+([^：:]+)[：:](.*)$/
  const msgs = []
  let cur = null
  for (const line of lines) {
    const m = line.match(headerRe)
    if (m) {
      if (cur) msgs.push(cur)
      cur = { sid: m[1], seq: Number(m[2]), time: m[3], speaker: m[4].trim(), text: m[5].trim() }
    } else if (cur) {
      if (line.startsWith('====') || line.startsWith('会话 ')) continue
      cur.text += (cur.text ? '\n' : '') + line
    }
  }
  if (cur) msgs.push(cur)
  for (const m of msgs) m.text = m.text.trim()

  // Auto-detect bot speaker if not specified (most frequent non-user/non-system speaker)
  let detectedBot = botSpeaker
  if (!detectedBot) {
    const counts = {}
    for (const m of msgs) {
      if (m.speaker !== '用户' && m.speaker !== '系统' && m.speaker.toLowerCase() !== 'user' && m.speaker.toLowerCase() !== 'system') {
        counts[m.speaker] = (counts[m.speaker] || 0) + 1
      }
    }
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1])
    detectedBot = sorted[0]?.[0] || 'assistant'
  }

  const pairs = []
  for (let i = 1; i < msgs.length; i++) {
    const prev = msgs[i - 1]
    const curr = msgs[i]
    if (curr.speaker === detectedBot && (prev.speaker === '用户' || prev.speaker.toLowerCase() === 'user') && curr.sid === prev.sid) {
      pairs.push({ sid: curr.sid, seq: curr.seq, time: curr.time, user: prev.text, bot: curr.text })
    }
  }
  return { detectedBot, pairs }
}

export function parseRawJsonl(filePath) {
  if (!fs.existsSync(filePath)) return []
  return fs.readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(l => { try { return JSON.parse(l) } catch { return null } })
    .filter(x => x && x.bot)
}

function extractVisibleTextParts(content) {
  if (!content) return ''
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    return content
      .filter(p => typeof p === 'string' || p?.type === 'text')
      .map(p => (typeof p === 'string' ? p : String(p?.text || '')))
      .join('')
      .trim()
  }
  return ''
}

export function isCompletedTurn(reason) {
  // Older adapters emitted turn/end without a reason, or used the string "stop".
  if (reason == null) return true
  const kind = typeof reason === 'string' ? reason : reason.kind
  return kind === 'completed' || kind === 'stop'
}

export function isAbortedTurnReason(reason) {
  return !isCompletedTurn(reason)
}

const PLUGIN_RPC_RE = /^(?:wake|say|boot|report|letter|sleep|nudge|probe|turn|sys)[-_]/i
const EDGE_FUNCTION_CHAR_RE = /^[了的地得着过吗呢吧啊呀啦哦噢呗嘛不没也都还就才又再在我你他她它咱这那哪谁什怎是有会能要想去来到给把被让跟和与或但却只很太真最更同每各一二三四五六七八九十两几条个件次份篇期段句章张只位名种套轮项步点]|[了的地得着过吗呢吧啊呀啦哦噢呗嘛不没也都还就才又再在我你他她它咱这那哪谁什怎是有会能要想去来到给把被让跟和与或但却只很太真最更一二三两几条个件次份篇期段句]$|(?:同一|有一|这一|那一|每一|哪一)/
const COMMON_STOP_PHRASES = new Set([
  '为什么', '怎么样', '怎么弄', '怎么办', '是不是', '能不能', '要不要', '有没有', '好不好', '可以吗',
  '不知道', '没问题', '没关系', '差不多', '先这样', '接下来', '下一步', '顺便说', '换句话', '总而言之',
  '说实话', '老实说', '坦白说', '实际上', '事实上', '基本上', '一般来说', '正常情况',
  '直接说', '说清楚', '看一眼', '看一看', '想一想', '等一下', '顺便问', '留一句',
])

// Filters domain/occupation/place/device nouns (e.g. 摄影师, 程序员, 咖啡店, 朋友圈, 数据集)
// that can legitimately span multiple sessions without being conversational catchphrases.
const TOPIC_NOUN_3_RE = /^[\u4e00-\u9fa5]{2}(?:师|员|家|者|官|店|馆|院|厂|局|厅|室|站|城|圈|群|网|机|器|仪|镜|屏|表|图|书|册|件|款|型|版|度|率|价|费|量|词|库|集|流)$/
const TOPIC_NOUN_4_RE = /^[\u4e00-\u9fa5]{3}(?:师|员|机|器|店|馆|院|厂|库|集)$/

export function isLikelyTopicNoun(term) {
  const s = String(term || '').trim()
  if (!s) return false
  return TOPIC_NOUN_3_RE.test(s) || TOPIC_NOUN_4_RE.test(s)
}

function isHumanSessionUserEvent(data) {
  if (!data || typeof data !== 'object') return false
  const src = data.source
  if (src && typeof src === 'object') {
    if (src.kind && src.kind !== 'user') return false
    if (src.rpcId && PLUGIN_RPC_RE.test(String(src.rpcId))) return false
  }
  return true
}

const ZSTD_MAGIC = 0xFD2FB528
const ZSTD_SKIPPABLE_MASK = 0xFFFFFFF0
const ZSTD_SKIPPABLE_BASE = 0x184D2A50

// RFC 8878 multi-frame zstd decompressor:
// Node 22.15–24.21's `zlib.zstdDecompressSync` stops after frame 1 on concatenated multi-frame
// DSH session logs. Walking exact RFC 8878 frame boundaries decompresses every frame cleanly.
export function decompressZstdFrames(buf) {
  if (typeof zlib.zstdDecompressSync !== 'function') {
    throw new Error('Reading .zstd session files requires Node.js >= 22.15.0 (zlib.zstdDecompressSync)')
  }
  const chunks = []
  let offset = 0
  while (offset + 4 <= buf.length) {
    const magic = buf.readUInt32LE(offset)
    if ((magic & ZSTD_SKIPPABLE_MASK) === ZSTD_SKIPPABLE_BASE) {
      if (offset + 8 > buf.length) break
      const skipSize = buf.readUInt32LE(offset + 4)
      offset += 8 + skipSize
      continue
    }
    if (magic !== ZSTD_MAGIC) {
      // Unexpected trailing bytes after valid frames: stop gracefully if we already decoded frames
      if (chunks.length) break
      return zlib.zstdDecompressSync(buf)
    }

    let pos = offset + 4
    if (pos >= buf.length) break
    const fhd = buf[pos++]
    const fcsFlag = (fhd >> 6) & 3
    const singleSegment = (fhd >> 5) & 1
    const checksumFlag = (fhd >> 2) & 1
    const dictIdFlag = fhd & 3
    const dictIdBytes = [0, 1, 2, 4][dictIdFlag]
    const fcsBytes = fcsFlag === 0 ? (singleSegment ? 1 : 0) : (1 << fcsFlag)
    if (!singleSegment) pos += 1 // Window_Descriptor
    pos += dictIdBytes + fcsBytes

    let validFrame = true
    while (true) {
      if (pos + 3 > buf.length) { validFrame = false; break }
      const bh = buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16)
      pos += 3
      const lastBlock = bh & 1
      const blockType = (bh >> 1) & 3
      const blockSize = bh >> 3
      if (blockType === 3) { validFrame = false; break } // reserved
      pos += blockType === 1 ? 1 : blockSize // RLE block payload is always 1 byte
      if (pos > buf.length) { validFrame = false; break }
      if (lastBlock) break
    }
    if (!validFrame) break
    if (checksumFlag) {
      if (pos + 4 > buf.length) break
      pos += 4
    }

    chunks.push(zlib.zstdDecompressSync(buf.subarray(offset, pos)))
    offset = pos
  }
  return chunks.length ? Buffer.concat(chunks) : zlib.zstdDecompressSync(buf)
}

export function isSubagentHeader(header) {
  if (!header || typeof header !== 'object') return false
  const depth = Number(header.delegationDepth ?? header.data?.delegationDepth ?? header.header?.delegationDepth ?? 0)
  if (depth > 0) return true
  if (header.parentSession || header.data?.parentSession || header.header?.parentSession) return true
  if (header.parentSessionId || header.data?.parentSessionId || header.header?.parentSessionId) return true
  const origin = String(header.origin ?? header.data?.origin ?? header.header?.origin ?? '').toLowerCase()
  if (origin === 'subagent') return true
  return false
}

export function parseDshSessionEvents(events, fallbackSid = '', header = null) {
  if (isSubagentHeader(header)) return []
  const list = Array.isArray(events) ? events : []
  const hasTurnEndEvents = list.some(e => e?.type === 'turn/end' || e?.type === 'turn/start')

  const pairs = []
  let sid = String(header?.id || fallbackSid || '')
  let lastUserText = ''
  let pendingPair = null

  for (const obj of list) {
    if (!obj || typeof obj !== 'object') continue
    if (obj.type === 'session') {
      if (isSubagentHeader(obj)) return []
      if (obj.id) sid = String(obj.id)
    } else if (obj.type === 'user/message') {
      if (!isHumanSessionUserEvent(obj.data)) continue
      const u = extractVisibleTextParts(obj.data?.content)
      if (u && !u.startsWith('<system-reminder>')) {
        if (!hasTurnEndEvents && pendingPair) {
          pairs.push(pendingPair)
          pendingPair = null
        }
        lastUserText = u
      }
    } else if (obj.type === 'assistant/message') {
      const b = extractVisibleTextParts(obj.data?.message?.content)
      if (b && lastUserText) {
        pendingPair = { sid, seq: obj.seq ?? 0, time: obj.time || '', user: lastUserText, bot: b }
      }
    } else if (obj.type === 'turn/end') {
      const reason = obj.data?.reason ?? obj.reason
      if (pendingPair && !isAbortedTurnReason(reason)) {
        pairs.push({ ...pendingPair, turn: obj.data?.turn })
      }
      pendingPair = null
      lastUserText = ''
    }
  }
  if (!hasTurnEndEvents && pendingPair) {
    pairs.push(pendingPair)
  }
  return pairs
}

// Zero-dependency parser for DSH native `session.v4.jsonl.zstd` (and plain `.jsonl` session logs)
// Buffers assistant reply per turn and only commits on non-aborted `turn/end` (if `turn/end` events exist).
export function parseDshSessionFile(filePath) {
  if (!fs.existsSync(filePath)) return []
  let text = ''
  if (filePath.endsWith('.zstd')) {
    if (typeof zlib.zstdDecompressSync !== 'function') {
      throw new Error('Reading .zstd session files requires Node.js >= 22.15.0 (zlib.zstdDecompressSync)')
    }
    try {
      text = decompressZstdFrames(fs.readFileSync(filePath)).toString('utf8')
    } catch {
      return []
    }
  } else {
    try {
      text = fs.readFileSync(filePath, 'utf8')
    } catch {
      return []
    }
  }

  const events = []
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue
    try { events.push(JSON.parse(line)) } catch {}
  }
  return parseDshSessionEvents(events, path.basename(path.dirname(filePath)))
}

function collectFilesRecursive(dir, exts, limit = 200, out = []) {
  if (!dir || !fs.existsSync(dir) || out.length >= limit) return out
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    if (out.length >= limit) break
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      collectFilesRecursive(full, exts, limit, out)
    } else if (exts.some(ext => e.name.endsWith(ext))) {
      out.push(full)
    }
  }
  return out
}

// Multi-source history discovery:
//   1. Explicit `historySources` (files or dirs, supports .zstd / .jsonl / .txt)
//   2. Standard DSH sessions dir (`DSH_HOME/sessions` or `~/.dsh/sessions`)
//   3. Plugin's own `raw_outputs.jsonl`
function historyFiles({ historySources = [], onlyCustomSources = true, dshHome = '', dataDir = '', maxFiles = 150 } = {}) {
  const sourceRoots = []
  const fileQueue = []
  const enqueuePath = (target) => {
    if (!target || !fs.existsSync(target)) return
    const abs = path.resolve(target)
    if (!sourceRoots.includes(abs)) sourceRoots.push(abs)
    const stat = fs.statSync(abs)
    if (stat.isFile()) {
      fileQueue.push(abs)
    } else if (stat.isDirectory()) {
      const files = collectFilesRecursive(abs, ['.zstd', '.jsonl', '.txt'], maxFiles)
      files.sort((a, b) => {
        try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs } catch { return 0 }
      })
      for (const f of files.slice(0, maxFiles)) fileQueue.push(path.resolve(f))
    }
  }

  const customList = (historySources || []).map(s => String(s || '').trim()).filter(Boolean)
  for (const s of customList) enqueuePath(s)

  const skipDefault = customList.length > 0 && onlyCustomSources !== false
  if (!skipDefault) {
    const resolvedDshHome = dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const defaultSessionsDir = path.join(resolvedDshHome, 'sessions')
    if (fs.existsSync(defaultSessionsDir)) enqueuePath(defaultSessionsDir)
    if (dataDir) {
      const rawLog = path.join(dataDir, 'logs', 'raw_outputs.jsonl')
      if (fs.existsSync(rawLog)) enqueuePath(rawLog)
    }
  }

  return { sourceRoots, files: [...new Set(fileQueue)] }
}

// Keep repeated real turns. Match mirror logs by session/turn when available;
// old logs without an identity consume one matching native occurrence at a time.
function historyCollector() {
  const native = []
  const mirrors = []
  const seenTurns = new Set()
  let sourcesCount = 0

  function ingest(file) {
    const ext = path.extname(file).toLowerCase()
    let rows
    let target = native
    if (ext === '.jsonl') {
      const raw = parseRawJsonl(file)
      if (raw.length) {
        rows = raw.filter(r => r.candidateIdx == null && typeof r.user === 'string' && typeof r.bot === 'string')
        target = mirrors
      } else rows = parseDshSessionFile(file)
    } else if (ext === '.zstd') rows = parseDshSessionFile(file)
    else if (ext === '.txt') rows = parseDshTextLogs([file]).pairs
    else throw new Error('Unsupported history format: ' + file)
    if (rows.length) sourcesCount++
    for (const row of rows) target.push(row)
  }

  function finish(sourceRoots) {
    const pairs = []
    const legacyCounts = new Map()
    const textKey = r => JSON.stringify([r.user, r.bot])
    const turnKey = r => r.sid && r.turn != null ? JSON.stringify([r.sid, r.turn]) : null
    for (const row of native) {
      const key = turnKey(row)
      if (key && seenTurns.has(key)) continue
      if (key) seenTurns.add(key)
      pairs.push(row)
      const text = textKey(row)
      legacyCounts.set(text, (legacyCounts.get(text) || 0) + 1)
    }
    // Resolve identified mirrors first so legacy rows cannot consume their matches.
    const matchedMirrors = new Set()
    for (const row of mirrors) {
      const key = turnKey(row)
      if (!key || matchedMirrors.has(key)) continue
      matchedMirrors.add(key)
      if (seenTurns.has(key)) {
        const text = textKey(row)
        legacyCounts.set(text, Math.max(0, (legacyCounts.get(text) || 0) - 1))
        continue
      }
      seenTurns.add(key)
      pairs.push(row)
    }
    for (const row of mirrors) {
      if (turnKey(row)) continue
      const text = textKey(row)
      const remaining = legacyCounts.get(text) || 0
      if (remaining) legacyCounts.set(text, remaining - 1)
      else pairs.push(row)
    }
    return { pairs, sourcesCount, sourceRoots }
  }
  return { ingest, finish }
}

export function discoverAndLoadHistory(options = {}) {
  const { files, sourceRoots } = historyFiles(options)
  const collector = historyCollector()
  for (const file of files) collector.ingest(file)
  return collector.finish(sourceRoots)
}

export async function discoverAndLoadHistoryAsync(options = {}) {
  const { files, sourceRoots } = historyFiles(options)
  const collector = historyCollector()
  for (const [i, file] of files.entries()) {
    collector.ingest(file)
    if (i % 8 === 7) await new Promise(resolve => setImmediate(resolve))
  }
  return collector.finish(sourceRoots)
}

export function writeMinedArtifacts(outDir, { profile, positiveExamples, negativeCases }) {
  fs.mkdirSync(outDir, { recursive: true })
  const writeAtomic = (file, content) => {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, file)
  }
  writeAtomic(path.join(outDir, 'slop-profile.json'), JSON.stringify(profile, null, 2))
  writeAtomic(path.join(outDir, 'positive-candidates.json'), JSON.stringify(positiveExamples, null, 2))
  writeAtomic(path.join(outDir, 'negative-cases.json'), JSON.stringify(negativeCases, null, 2))

  // Human-friendly Notepad files (zero JSON editing required!)
  const candMdLines = [
    '# 候选好回复（自动从历史对话里挑出来的，用记事本打开就能看）',
    '> 挑出 2～3 句你觉得最像真人、最像这个角色的话，直接复制到同目录的 `我的口吻参考.md` 里保存即可。',
    '',
    ...positiveExamples.map(ex => `- 对方：${String(ex.user || '').replace(/\s+/g, ' ').slice(0, 40)} -> 回复：${String(ex.bot || '').replace(/\s+/g, ' ')}`),
    '',
  ]
  writeAtomic(path.join(outDir, '候选好回复.md'), candMdLines.join('\n'))

  const myRefPath = path.join(outDir, '我的口吻参考.md')
  const legacyExamples = path.join(outDir, 'positive-examples.json')
  if (!fs.existsSync(myRefPath) && !fs.existsSync(legacyExamples)) {
    const template = [
      '# 我的口吻参考（用记事本直接写，保存立即生效，不用碰 JSON）',
      '> 把你最喜欢这个角色说的话写在下面，每条用 `- ` 开头（建议留 2～3 条即可）。',
      '> 例如：',
      '> - 行，那我不动它了，回头嫌慢再叫我改。',
      '',
    ].join('\n')
    writeAtomic(myRefPath, template)
  }

  const curatedPosPath = path.join(outDir, 'positive-examples.json')
  if (!fs.existsSync(curatedPosPath)) {
    fs.writeFileSync(curatedPosPath, '[]\n', 'utf8')
  }
}

function extractClausePhrases(rawText, minLen = 3, maxLen = 5) {
  const clean = String(rawText || '')
    .replace(/\[表情:[^\]]+\]/g, ' ')
    .replace(/[（(][^）)\n]{0,30}[）)]/g, m => ` ${m.slice(1, -1)} `)
  // Split strictly on punctuation/whitespace so n-grams NEVER glue across sentence boundaries (e.g. "了一")
  const clauses = clean.match(/[\u4e00-\u9fa5]{3,}/g) || []
  const seen = new Set()
  for (const seg of clauses) {
    const upper = Math.min(maxLen, seg.length)
    for (let len = minLen; len <= upper; len++) {
      for (let i = 0; i <= seg.length - len; i++) {
        const ng = seg.slice(i, i + len)
        if (EDGE_FUNCTION_CHAR_RE.test(ng) || COMMON_STOP_PHRASES.has(ng) || isLikelyTopicNoun(ng)) continue
        seen.add(ng)
      }
    }
  }
  return seen
}

export function mineInventory(pairs, options = {}) {
  const casual = pairs.filter(p =>
    p.bot && p.bot.length >= 6 && p.bot.length <= 350 &&
    !TECH_FILTER_RE.test(p.user || '') && !TECH_FILTER_RE.test(p.bot)
  )
  const sample = options.recentLimit ? casual.slice(-options.recentLimit) : casual
  const n = sample.length || 1
  const preservedAllowlist = Array.isArray(options.allowlistTerms) ? options.allowlistTerms : []
  const preservedRuleSettings = options.ruleSettings && typeof options.ruleSettings === 'object' ? options.ruleSettings : undefined

  // 1. Auto-discover over-represented character self-references (e.g. 本X / 咱家 / 人家)
  const selfRefCounts = {}
  const selfRefRe = /(?:本[\u4e00-\u9fa5]|咱家|人家|小生|在下)/g
  for (const p of sample) {
    const seen = new Set(p.bot.match(selfRefRe) || [])
    for (const term of seen) {
      if (term === '本来' || term === '本身' || term === '本地' || term === '本机' || term === '本人' || term === '本版' || term === '本周' || term === '本月' || term === '本次' || term === '本文' || term === '本书') continue
      selfRefCounts[term] = (selfRefCounts[term] || 0) + 1
    }
  }
  const overRepresentedSelfRefs = Object.entries(selfRefCounts)
    .filter(([, c]) => c / n >= 0.04 && c >= 4)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([term, count]) => ({ term, rate: Number((count / n).toFixed(3)), weight: count / n >= 0.15 ? 2.0 : 1.5 }))

  // 2. Auto-discover over-represented TEXT trailing clichés (ignore DSH `[表情:...]` sticker tags & bare function fragments!)
  const tailCounts = {}
  for (const p of sample) {
    const clean = p.bot.replace(/\[表情:[^\]]+\]/g, '').trim()
    const m = clean.match(/([\u4e00-\u9fa5]{2,4}[～~！!]*)\s*$/)
    if (m) {
      const tail = m[1]
      const base = tail.replace(/[～~！!]+$/, '')
      const hasExpressiveWave = /[～~]/.test(tail)
      if (
        !COMMON_STOP_2GRAMS.has(base) &&
        !COMMON_STOP_PHRASES.has(base) &&
        (base.length >= 3 || (base.length === 2 && hasExpressiveWave)) &&
        !(base.length < 3 && EDGE_FUNCTION_CHAR_RE.test(base))
      ) {
        tailCounts[tail] = (tailCounts[tail] || 0) + 1
      }
    }
  }
  const overRepresentedTails = Object.entries(tailCounts)
    .filter(([, c]) => c / n >= 0.02 && c >= 4)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([term, count]) => ({ term, rate: Number((count / n).toFixed(3)), weight: 1.0 }))

  // 3. Auto-discover over-represented 3..5-char clause-bounded catchphrases via Bot-vs-User Lift Ratio
  //    + cross-session dispersion filter (prevents single-session topic nouns like "摄影师" from becoming catchphrases)
  const botDf = {}
  const botSess = {}
  const userDf = {}
  const selfRefSet = new Set(overRepresentedSelfRefs.map(x => x.term))
  const allSids = new Set(sample.map(p => String(p.sid || '')).filter(Boolean))
  const enforceCrossSession = allSids.size >= 2
  for (const p of sample) {
    const sid = String(p.sid || '')
    const seenBot = extractClausePhrases(p.bot, 3, 5)
    for (const ng of seenBot) {
      if ([...selfRefSet].some(sr => ng === sr)) continue
      botDf[ng] = (botDf[ng] || 0) + 1
      if (sid) {
        if (!botSess[ng]) botSess[ng] = new Set()
        botSess[ng].add(sid)
      }
    }
    const seenUser = extractClausePhrases(p.user || '', 3, 5)
    for (const ng of seenUser) {
      userDf[ng] = (userDf[ng] || 0) + 1
    }
  }
  const rawPhraseCandidates = Object.entries(botDf)
    .map(([term, count]) => {
      const botRate = count / n
      const userRate = (userDf[term] || 0) / n
      const lift = (botRate + 0.01) / (userRate + 0.01)
      const sessionSpread = botSess[term]?.size || 0
      return { term, count, botRate, lift, sessionSpread }
    })
    .filter(x => x.botRate >= 0.02 && x.count >= 4 && x.lift >= 2.0 && (!enforceCrossSession || x.sessionSpread >= 2))
    .sort((a, b) => (b.term.length !== a.term.length && Math.abs(b.count - a.count) <= 1)
      ? b.term.length - a.term.length
      : (b.count * Math.log1p(b.lift)) - (a.count * Math.log1p(a.lift)))

  // Deduplicate substrings subsumed by a longer kept phrase (e.g. keep "记进小本本", drop "进小本")
  const dedupedPhrases = []
  for (const cand of rawPhraseCandidates) {
    const subsumed = dedupedPhrases.some(kept =>
      (kept.term.includes(cand.term) && cand.count <= kept.count * 1.35) ||
      (cand.term.includes(kept.term) && kept.count >= cand.count * 0.9)
    )
    if (!subsumed) dedupedPhrases.push(cand)
    if (dedupedPhrases.length >= 10) break
  }

  const overRepresentedPhrases = dedupedPhrases.map(x => ({
    term: x.term,
    rate: Number(x.botRate.toFixed(3)),
    lift: Number(x.lift.toFixed(2)),
    weight: x.botRate >= 0.08 ? 1.8 : 1.2,
  }))

  // 4. Auto-discover over-represented openings (first 3+ meaningful Chinese chars, rejecting grammatical glue)
  const open3Counts = {}
  for (const p of sample) {
    const o = extractOpening8(p.bot).slice(0, 3)
    if (/^[\u4e00-\u9fa5]{3}$/.test(o) && !EDGE_FUNCTION_CHAR_RE.test(o) && !COMMON_STOP_PHRASES.has(o)) {
      open3Counts[o] = (open3Counts[o] || 0) + 1
    }
  }
  const overRepresentedOpeners = Object.entries(open3Counts)
    .filter(([, c]) => c / n >= 0.02 && c >= 4)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([term, count]) => ({ term, rate: Number((count / n).toFixed(3)), weight: 1.0 }))

  const profile = {
    version: 1,
    minedAt: new Date().toISOString(),
    corpusStats: { totalPairs: pairs.length, casualPairs: casual.length, analyzedSample: sample.length },
    overRepresentedSelfRefs,
    overRepresentedPhrases,
    overRepresentedTails,
    overRepresentedOpeners,
    ...(preservedAllowlist.length ? { allowlistTerms: preservedAllowlist } : {}),
    ...(preservedRuleSettings ? { ruleSettings: preservedRuleSettings } : {}),
  }

  // 5. Auto-extract separated positive examples & negative cases using the newly mined profile
  const scored = sample.map(p => ({
    ...p,
    eval: scoreReply({ userText: p.user, botText: p.bot, profile }),
  }))

  const WELCOME_ONLY_RE = /^(?:好的|收到|明白|没问题|我还在|我在的|在的|你好|您好|嗯嗯)[！!。，,\s]{0,8}(?:我在的|有什么|请问)?/
  const positiveExamples = scored
    .filter(x =>
      x.eval.score === 0 &&
      x.bot.length >= 16 &&
      x.bot.length <= 120 &&
      !isCustomerServiceReply(x.bot) &&
      !isTechnicalTurn(x.bot) &&
      !WELCOME_ONLY_RE.test(x.bot.trim())
    )
    .slice(-15)
    .map(x => ({ sid: x.sid || '', user: x.user.slice(0, 80), bot: x.bot, score: 0 }))

  const negativeCases = [...scored]
    .filter(x => x.eval.score >= 3.5)
    .sort((a, b) => b.eval.score - a.eval.score)
    .slice(0, 15)
    .map(x => ({ user: x.user.slice(0, 80), bot: x.bot, score: x.eval.score, reasons: x.eval.reasons }))

  return { profile, positiveExamples, negativeCases }
}

// CLI execution
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2)
  const forceWrite = args.includes('--force')
  const outDirIdx = args.indexOf('--out')
  const outDir = outDirIdx >= 0 ? args[outDirIdx + 1] : path.resolve('data')
  const inputs = args.filter((a, i) => a !== '--out' && a !== '--force' && (outDirIdx < 0 || i !== outDirIdx + 1))

  if (!inputs.length) {
    console.error('Usage: node offline/mine-inventory.mjs <log1.txt|raw.jsonl|session.zstd> [...] [--out data/] [--force]')
    process.exit(1)
  }

  const collector = historyCollector()
  for (const file of new Set(inputs.map(f => path.resolve(f)))) {
    if (!fs.statSync(file).isFile()) throw new Error('Expected a history file: ' + file)
    collector.ingest(file)
  }
  const { pairs } = collector.finish(inputs)
  const mined = mineInventory(pairs)
  const analyzedPairs = mined.profile.corpusStats.analyzedSample || 0
  if (!forceWrite && analyzedPairs < 10) {
    console.log(`[mine-inventory] skipped writing: read ${pairs.length} pairs, only ${analyzedPairs} casual pairs after filtering (< 10). Existing profile preserved.`)
    process.exit(0)
  }

  writeMinedArtifacts(outDir, mined)
  console.log('[mine-inventory] mined profile summary:', JSON.stringify(mined.profile, null, 2))
  console.log(`[mine-inventory] wrote slop-profile.json, ${mined.positiveExamples.length} positive candidates (pending review), ${mined.negativeCases.length} negative cases -> ${outDir}`)
}
