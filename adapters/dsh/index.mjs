// DSH Anti-Slop Plugin Entry (`adapters/dsh/index.mjs`)
// Provides `createAntiSlopPlugin({ dataDir, configPath })` with:
//   - `beforeGenerate({ scene, userText, personaId, sessionId })`
//   - `runGuarded({ scene, userText, personaId, sessionId, generateFn, extractFactsFn })`
// Safeguards:
//   1. Never lets empty / punctuation-only replies win over substantive replies.
//   2. Best-of-2 uses Promise.allSettled; single-branch timeout/error falls back to surviving candidate.
//   3. Regen failure or fact-loss (numbers/times/URLs) falls back to the selected draft.
//   4. Private chat windows are isolated by `${personaId}:${scene}:${sessionId}`.
//   5. Direct factual questions bypass playful action rotation ("反问"/"吐槽").
//   6. Online prompt only injects human-curated `positive-examples.json` (never raw auto-mined candidates).

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ActionWindow } from '../../core/action-window.mjs'
import { hardStrip } from '../../core/hard-strip.mjs'
import { scoreReply } from '../../core/local-scorer.mjs'
import { buildGenerationDirective, buildIntentRegeneratePrompt } from '../../core/prompt-builder.mjs'
import { isDirectQuestion, isTechnicalTurn, resolveScene, resolveWindowKey } from '../../core/scene-router.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const DIRECT_QA_ACTION = {
  id: 'direct_qa',
  label: '直接答问',
  instruction: '直接回答对方问的具体问题，把时间、数字、步骤或结论说清楚，不绕弯。',
}

function readJsonSafe(p, fallback) {
  if (!p || !fs.existsSync(p)) return fallback
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return fallback }
}

export function appendBoundedJsonl(p, obj, { maxBytes = 2 * 1024 * 1024, keepLines = 500 } = {}) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  const line = JSON.stringify(obj) + '\n'
  fs.appendFileSync(p, line, 'utf8')
  try {
    const st = fs.statSync(p)
    if (st.size > maxBytes) {
      const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean)
      const tail = lines.slice(-Math.max(1, keepLines)).join('\n') + '\n'
      const tmp = `${p}.${process.pid}.${Date.now()}.tmp`
      fs.writeFileSync(tmp, tail, 'utf8')
      fs.renameSync(tmp, p)
    }
  } catch {}
}

export function hasSubstantiveText(text) {
  const raw = String(text || '').trim()
  if (!raw) return false
  // Allow standalone emoji or host emoji-tag confirmations (e.g. "👌", "[表情:好的]")
  if (/^\p{Extended_Pictographic}+$/u.test(raw) || /^\[表情:[^\]]+\]$/.test(raw)) {
    return true
  }
  const clean = raw
    .replace(/\[表情:[^\]]+\]/g, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
  return clean.length > 0
}

export function normalizeNumerals(text) {
  let s = String(text || '')
  const map = { 零: '0', 一: '1', 二: '2', 两: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9' }
  // Normalize minus signs
  s = s.replace(/[－−]/g, '-')
  // Order matters: match "二十五" BEFORE "十五", BEFORE standalone "十"
  s = s.replace(/([二三四五六七八九])十([一二三四五六七八九])?/g, (_, d1, d2) => map[d1] + (d2 ? map[d2] : '0'))
  s = s.replace(/十([一二三四五六七八九])/g, (_, d) => '1' + map[d])
  s = s.replace(/十/g, '10')
  s = s.replace(/[零一二两三四五六七八九]/g, ch => map[ch])
  s = s.replace(/(今天|明天|后天|昨天|大后天|今早|今晚|明早|明晚)\s*(早上|上午|中午|下午|傍晚|晚上|凌晨)/g, '$1$2')
  s = s.replace(/(今天|明天|后天|昨天|大后天|早上|上午|中午|下午|傍晚|晚上|凌晨|今早|今晚|明早|明晚)\s+(-?\d)/g, '$1$2')
  s = s.replace(/(-?\d)\s+([点时分号天月年元块半度℃])/g, '$1$2')
  return s
}

// Extract ordered critical factual tokens:
// - URLs
// - Compound date+period+time (e.g. "明天下午3点半")
// - Labeled numbers (e.g. "原价30元", "现价20元") and signed numbers with units (e.g. "-3度", "3元")
export function extractCriticalFacts(text) {
  const s = normalizeNumerals(text)
  const tokens = []
  const seen = new Set()
  const re = /https?:\/\/\S+|(?:今天|明天|后天|昨天|大后天)?(?:早上|上午|中午|下午|傍晚|晚上|凌晨|今早|今晚|明早|明晚)?\d+(?:[:：]\d+|点半|点\d+分?|点|时\d+分?|时)|(?:原价|现价|折后价?|单价|总价|到手价?|满|减|立减|气温|温度|零下)?-?\d+(?:\.\d+)?(?:元|块|毛|分|号|日|天|月|年|小时|分钟|秒|个|张|次|%|折|度|℃|元\/[^\s，。]+)?/g
  const matches = s.match(re) || []
  for (const m of matches) {
    const tok = m.trim()
    if (tok && !seen.has(tok)) {
      seen.add(tok)
      tokens.push(tok)
    }
  }
  return tokens
}

const NEGATION_PREFIX_RE = /(?:不要|别|不能|不可|不会|切勿|严禁|禁止|取消|改为不|不准|不是|并非|没|没有)[^，。！？!\n]{0,3}$/
const NEGATION_SUFFIX_RE = /^[^，。！？!\n]{0,4}(?:取消|作废|推迟|延期|改期|没了|不去了|不开了|不行|不算|停了|暂停|终止)/
const GLOBAL_CANCEL_RE = /(?:取消|作废|推迟|延期|改期|不去了|不开了|暂停|终止|不算了)/
const COMMERCIAL_TERMS_RE = /运费|邮费|快递费|配送费|邮寄|退款|退货|收费|付款|定金|订金|价格|价钱|报价|多少钱|几块钱|售价|现价|原价|到手价|[\d零一二三四五六七八九十百千万两]\s*[元块]|[￥¥]/
const FABRICATED_PROMISE_RE = /(?:免运费|包邮|免费|白送|赠送|赠品|打折|退全款|包退|保修|保证|承诺|另收|加收|额外收费)/

function hasNegationBefore(normText, phrase) {
  const idx = normText.indexOf(phrase)
  if (idx < 0) return false
  const prefix = normText.slice(Math.max(0, idx - 6), idx)
  return NEGATION_PREFIX_RE.test(prefix)
}

function hasNegationAfter(normText, phrase) {
  const idx = normText.indexOf(phrase)
  if (idx < 0) return false
  const suffix = normText.slice(idx + phrase.length, idx + phrase.length + 8)
  return NEGATION_SUFFIX_RE.test(suffix)
}

export function preservesCriticalFacts(originalText, regenText, requiredFacts = []) {
  const normOrig = normalizeNumerals(originalText)
  const normRegen = normalizeNumerals(regenText)
  const origTokens = extractCriticalFacts(originalText)
  const regenTokens = extractCriticalFacts(regenText)
  const origTokenSet = new Set(origTokens)
  const regenTokenSet = new Set(regenTokens)

  // 0. Global cancellation flip & fabricated promise/fee guard (even across commas, e.g. "东门集合，安排取消了" or "现价20元，免运费")
  if (GLOBAL_CANCEL_RE.test(normOrig) !== GLOBAL_CANCEL_RE.test(normRegen)) return false
  // A style score cannot validate commercial obligations. Keep the selected draft.
  if ([normOrig, normRegen].some(t => COMMERCIAL_TERMS_RE.test(t) || FABRICATED_PROMISE_RE.test(t))) {
    return normOrig === normRegen
  }

  // 1. Every factual token in original must appear as an EXACT token in regen with matching polarity (before & after)
  for (const tok of origTokens) {
    if (!regenTokenSet.has(tok)) return false
    if (hasNegationBefore(normOrig, tok) !== hasNegationBefore(normRegen, tok)) return false
    if (hasNegationAfter(normOrig, tok) !== hasNegationAfter(normRegen, tok)) return false
  }

  // 2. Block fabricated extra factual/numeric/currency tokens (e.g. "现价20元" -> "现价20元，另收80元")
  const allowedTokens = new Set(origTokenSet)
  for (const rf of requiredFacts || []) {
    for (const t of extractCriticalFacts(rf)) allowedTokens.add(t)
  }
  for (const tok of regenTokens) {
    if (!allowedTokens.has(tok)) return false
  }

  // 3. Preserve relative order of factual tokens when multiple exist (prevents "原价30元，现价20元" -> "原价20元，现价30元")
  if (origTokens.length >= 2) {
    let lastPos = -1
    for (const tok of origTokens) {
      const idx = regenTokens.indexOf(tok)
      if (idx <= lastPos) return false
      lastPos = idx
    }
  }

  // 4. Every caller-specified required fact (e.g. "东门集合") must be preserved with matching polarity before & after
  for (const rf of requiredFacts || []) {
    const cleanRf = normalizeNumerals(rf).trim()
    if (!cleanRf) continue
    const rfTokens = extractCriticalFacts(cleanRf)
    if (rfTokens.length && !rfTokens.every(t => regenTokenSet.has(t))) return false
    if (!normRegen.includes(cleanRf)) return false
    if (hasNegationBefore(normOrig, cleanRf) !== hasNegationBefore(normRegen, cleanRf)) return false
    if (hasNegationAfter(normOrig, cleanRf) !== hasNegationAfter(normRegen, cleanRf)) return false
  }
  return true
}

function parseMarkdownExamples(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return []
  try {
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/)
    const out = []
    for (const raw of lines) {
      const line = raw.trim()
      if (!line || line.startsWith('#') || line.startsWith('>')) continue
      const m = line.match(/^[-*•]\s+(.+)$/)
      if (!m) continue
      const body = m[1].trim()
      // Supports either "- 对方：xxx -> 回复：yyy" or plain "- 一句顺眼的回复"
      const pair = body.match(/^对方[：:]\s*(.+?)\s*(?:->|→)\s*回复[：:]\s*(.+)$/)
      if (pair) {
        out.push({ user: pair[1].trim(), bot: pair[2].trim() })
      } else if (body.length >= 2) {
        out.push({ user: '日常聊天', bot: body })
      }
    }
    return out
  } catch {
    return []
  }
}

export function createAntiSlopPlugin(options = {}) {
  const bundledDataDir = path.resolve(__dirname, '..', '..', 'data')
  const dataDir = path.resolve(options.dataDir || bundledDataDir)
  const fallbackDataDir = options.fallbackDataDir === null ? null : path.resolve(options.fallbackDataDir || bundledDataDir)
  const configPath = path.resolve(options.configPath || path.join(__dirname, 'config.json'))
  const config = readJsonSafe(configPath, {})
  const windowState = new ActionWindow(path.join(dataDir, 'window-state.json'))

  const readWithFallback = (filename, defaultVal) => {
    const primary = path.join(dataDir, filename)
    if (fs.existsSync(primary)) return readJsonSafe(primary, defaultVal)
    if (fallbackDataDir && fallbackDataDir !== dataDir) {
      const fb = path.join(fallbackDataDir, filename)
      if (fs.existsSync(fb)) return readJsonSafe(fb, defaultVal)
    }
    return defaultVal
  }

  const maxLogBytes = Number(options.maxLogBytes) > 0 ? Number(options.maxLogBytes) : 2 * 1024 * 1024
  const maxLogLines = Number(options.maxLogLines) > 0 ? Number(options.maxLogLines) : 500

  const loadRuntimeData = () => {
    // Prefer human-friendly Notepad file `我的口吻参考.md` (zero JSON editing needed)
    const mdPath = path.join(dataDir, '我的口吻参考.md')
    const jsonExamples = readWithFallback('positive-examples.json', [])
    const baseProfile = readWithFallback('slop-profile.json', {})
    const overrides = typeof options.getProfileOverrides === 'function' ? (options.getProfileOverrides() || {}) : {}
    const mergedAllowlist = [
      ...(Array.isArray(baseProfile?.allowlistTerms) ? baseProfile.allowlistTerms : []),
      ...(Array.isArray(overrides?.allowlistTerms) ? overrides.allowlistTerms : []),
    ]
    const mergedRules = {
      ...(baseProfile?.ruleSettings || {}),
      ...(overrides?.ruleSettings || {}),
    }
    const profile = {
      ...baseProfile,
      ...(mergedAllowlist.length ? { allowlistTerms: [...new Set(mergedAllowlist)] } : {}),
      ...(Object.keys(mergedRules).length ? { ruleSettings: mergedRules } : {}),
    }
    return {
      profile,
      positiveExamples: fs.existsSync(mdPath) ? parseMarkdownExamples(mdPath) : jsonExamples,
      negativeCases: readWithFallback('negative-cases.json', []),
    }
  }

  const rawLogPath = path.join(dataDir, 'logs', 'raw_outputs.jsonl')
  const finalLogPath = path.join(dataDir, 'logs', 'final_outputs.jsonl')

  function beforeGenerate({ scene, userText = '', personaId = 'default', sessionId = '', skipCodingTurns = false }) {
    const routed = resolveScene(scene, config)
    const windowKey = resolveWindowKey({ scene: routed.scene, personaId, sessionId })
    if (routed.bypass) {
      return { bypass: true, reason: 'scene_bypass', scene: routed.scene, windowKey, action: null, directive: '', sceneConfig: routed.config, isDirectQa: false }
    }
    if (skipCodingTurns && isTechnicalTurn(userText)) {
      return { bypass: true, reason: 'technical_turn', scene: routed.scene, windowKey, action: null, directive: '', sceneConfig: routed.config, isDirectQa: true }
    }

    const { positiveExamples } = loadRuntimeData()
    const extraActions = typeof options.getExtraActions === 'function' ? (options.getExtraActions() || []) : []
    const effectivePool = [...(config.actionPool || []), ...extraActions.filter(a => a && a.id && a.instruction)]
    const directQa = isDirectQuestion(userText)
    const action = directQa
      ? DIRECT_QA_ACTION
      : (windowKey
          ? windowState.pickAction(windowKey, effectivePool, routed.config.windowSize)
          : effectivePool[Math.floor(Math.random() * (effectivePool.length || 1))] || DIRECT_QA_ACTION)
    const directive = buildGenerationDirective({ action, positiveExamples })

    return {
      bypass: false,
      scene: routed.scene,
      windowKey,
      action,
      directive,
      sceneConfig: routed.config,
      isDirectQa: directQa,
    }
  }

  async function runGuarded({ scene, userText = '', personaId = 'default', sessionId = '', generateFn, extractFactsFn = null }) {
    const pre = beforeGenerate({ scene, userText, personaId, sessionId })
    if (pre.bypass) {
      const text = await generateFn({ directive: '', temperature: undefined, model: null })
      return { text, bypassed: true, regenerated: false, score: 0 }
    }

    const { profile, positiveExamples, negativeCases } = loadRuntimeData()
    const recentWindow = pre.windowKey ? windowState.getRecent(pre.windowKey, pre.sceneConfig.windowSize) : []
    const temps = pre.sceneConfig.mode === 'best_of_2'
      ? (pre.sceneConfig.temperatures?.slice(0, 2) || [0.7, 0.95])
      : [pre.sceneConfig.temperatures?.[0] ?? 0.8]

    // 1. Generate 1 or 2 candidates in parallel; survive single-branch failure via allSettled
    const settled = await Promise.allSettled(
      temps.map(t => generateFn({ directive: pre.directive, temperature: t, model: null }))
    )

    options.assertActive?.()
    const rawCandidates = []
    const errors = []
    for (let i = 0; i < settled.length; i++) {
      const r = settled[i]
      if (r.status === 'fulfilled') {
        rawCandidates.push({ text: String(r.value ?? ''), idx: i, temperature: temps[i] })
      } else {
        errors.push(r.reason)
      }
    }

    if (!rawCandidates.length) {
      throw errors[0] || new Error('All generation candidates failed')
    }

    // 2. Dual-track Log A: record RAW unedited outputs for clean offline mining
    for (const c of rawCandidates) {
      appendBoundedJsonl(rawLogPath, {
        ts: new Date().toISOString(),
        scene: pre.scene,
        windowKey: pre.windowKey,
        actionId: pre.action.id,
        candidateIdx: c.idx,
        temperature: c.temperature,
        user: userText,
        bot: c.text,
      }, { maxBytes: maxLogBytes, keepLines: maxLogLines })
    }

    // 3. Hard-strip + filter out empty/non-substantive candidates BEFORE scoring
    // Never resurrect a candidate that became empty because it was pure chatbot residue!
    const evaluated = []
    for (const c of rawCandidates) {
      const stripped = hardStrip(c.text, { stripMarkdownInChat: pre.sceneConfig.stripMarkdownInChat })
      if (!hasSubstantiveText(stripped.text)) continue
      const finalCandidateText = stripped.text
      const evalRes = scoreReply({ userText, botText: finalCandidateText, profile, recentWindow, strippedFlags: stripped.stripped })
      evaluated.push({ text: finalCandidateText, stripped: stripped.stripped, ...evalRes })
    }

    if (!evaluated.length) {
      throw new Error('All generation candidates were empty after cleaning')
    }

    evaluated.sort((a, b) => a.score - b.score)
    let best = evaluated[0]
    let regenerated = false
    let finalAction = pre.action

    // 4. Conditional intent-based regeneration (graceful fallback on error, empty text, or fact loss)
    const threshold = pre.sceneConfig.slopThreshold ?? 3.5
    const commercialTurn = [userText, best.text].some(t => COMMERCIAL_TERMS_RE.test(t) || FABRICATED_PROMISE_RE.test(t))
    if (!commercialTurn && best.score >= threshold && pre.sceneConfig.allowRegenerate) {
      try {
        let factPoints = []
        if (extractFactsFn) {
          try {
            factPoints = (await extractFactsFn(best.text, userText)) || []
          } catch {
            factPoints = []
          }
        }
        const criticalTokens = extractCriticalFacts(best.text)
        const mergedFacts = [...new Set([...factPoints, ...criticalTokens])]

        const altAction = pre.isDirectQa
          ? DIRECT_QA_ACTION
          : (pre.windowKey
              ? windowState.pickAction(pre.windowKey, config.actionPool, pre.sceneConfig.windowSize, [pre.action.id])
              : config.actionPool?.find(a => a.id !== pre.action.id) || pre.action)

        const regenPrompt = buildIntentRegeneratePrompt({
          userText,
          factPoints: mergedFacts,
          newAction: altAction,
          positiveExamples,
          negativeCases,
          hitReasons: best.reasons,
        })

        options.assertActive?.()
        const regenRaw = await generateFn({
          directive: regenPrompt,
          temperature: 0.85,
          model: config.fallbackModel || null,
          isRegen: true,
        })

        const regenStripped = hardStrip(regenRaw, { stripMarkdownInChat: pre.sceneConfig.stripMarkdownInChat })
        if (
          hasSubstantiveText(regenStripped.text) &&
          preservesCriticalFacts(best.text, regenStripped.text, factPoints)
        ) {
          const regenEval = scoreReply({ userText, botText: regenStripped.text, profile, recentWindow, strippedFlags: regenStripped.stripped })
          if (regenEval.score < best.score) {
            best = { text: regenStripped.text, stripped: regenStripped.stripped, ...regenEval }
            finalAction = altAction
            regenerated = true
          }
        }
      } catch {
        // Fallback silently to `best` draft so regen failure never drops a valid reply
      }
    }

    // 5. Update isolated sliding window (when windowKey is present) & Dual-track Log B
    options.assertActive?.()
    if (pre.windowKey) {
      windowState.record(pre.windowKey, { actionId: finalAction.id, skeleton: best.skeleton, text: best.text })
    }
    appendBoundedJsonl(finalLogPath, {
      ts: new Date().toISOString(),
      scene: pre.scene,
      windowKey: pre.windowKey,
      actionId: finalAction.id,
      score: best.score,
      skeleton: best.skeleton,
      reasons: best.reasons,
      regenerated,
      user: userText,
      bot: best.text,
    }, { maxBytes: maxLogBytes, keepLines: maxLogLines })

    return {
      text: best.text,
      bypassed: false,
      regenerated,
      actionId: finalAction.id,
      score: best.score,
      skeleton: best.skeleton,
      reasons: best.reasons,
    }
  }

  function getThreshold(scene) {
    return resolveScene(scene, config).config.slopThreshold ?? 3.5
  }
  return { beforeGenerate, runGuarded, windowState, loadRuntimeData, getThreshold }
}

// Re-export DSH Cordis host plugin lifecycle (`name`, `inject`, `apply`)
export { name, inject, apply, inferHostScene } from './cordis-plugin.mjs'
