// 插件运行时。对外两个入口：
//   beforeGenerate()  生成前挑动作、拼提示（DSH 侧栏聊天走这个）
//   runGuarded()      完整流程：出 1~2 个候选 → 清理打分 → 超阈值重写，给外部发帖/群聊插件用
// 重写有任何问题（报错、空回复、丢了数字时间链接）都退回原草稿，宁可土一点也不能丢信息。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ActionWindow } from '../../core/action-window.mjs'
import { hardStrip } from '../../core/hard-strip.mjs'
import { scoreReply } from '../../core/local-scorer.mjs'
import { buildGenerationDirective, buildIntentRegeneratePrompt } from '../../core/prompt-builder.mjs'
import { isDirectQuestion, isTechnicalTurn, resolveScene, resolveWindowKey } from '../../core/scene-router.mjs'
import { isEmoteOnly, stripEmotes } from '../../core/text.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const DIRECT_QA_ACTION = {
  id: 'direct_qa',
  label: '直接答问',
  instruction: '用熟人聊天的口吻直接回答对方问的具体问题，把时间、数字、结论或要点说清楚，用自然段落直说，不写成一二三汇报体。',
}

const DEFAULT_MAX_LOG_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_LOG_LINES = 500

const positiveOr = (v, fallback) => (Number(v) > 0 ? Number(v) : fallback)

function readJsonSafe(p, fallback) {
  if (!p || !fs.existsSync(p)) return fallback
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return fallback }
}

// 超过上限就只留最后 keepLines 行
export function appendBoundedJsonl(p, obj, { maxBytes = DEFAULT_MAX_LOG_BYTES, keepLines = DEFAULT_MAX_LOG_LINES } = {}) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.appendFileSync(p, JSON.stringify(obj) + '\n', 'utf8')
  try {
    if (fs.statSync(p).size <= maxBytes) return
    const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean)
    const tail = lines.slice(-Math.max(1, keepLines)).join('\n') + '\n'
    const tmp = `${p}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, tail, 'utf8')
    fs.renameSync(tmp, p)
  } catch {}
}

export function hasSubstantiveText(text) {
  const raw = String(text || '').trim()
  if (!raw) return false
  // 单独一个 emoji 或 [表情:好的] 也算正常回复
  if (/^\p{Extended_Pictographic}+$/u.test(raw) || isEmoteOnly(raw)) return true
  return stripEmotes(raw).replace(/[\s\p{P}\p{S}]+/gu, '').length > 0
}

const CN_DIGITS = { 零: '0', 一: '1', 二: '2', 两: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9' }

// 把中文数字和时间写法归一，"明天 下午 三点" 和 "明天下午3点" 才能对上
export function normalizeNumerals(text) {
  let s = String(text || '')
  s = s.replace(/[－−]/g, '-')
  // 顺序别动：先"二十五"，再"十五"，最后单独的"十"
  s = s.replace(/([二三四五六七八九])十([一二三四五六七八九])?/g, (_, d1, d2) => CN_DIGITS[d1] + (d2 ? CN_DIGITS[d2] : '0'))
  s = s.replace(/十([一二三四五六七八九])/g, (_, d) => '1' + CN_DIGITS[d])
  s = s.replace(/十/g, '10')
  s = s.replace(/[零一二两三四五六七八九]/g, ch => CN_DIGITS[ch])
  s = s.replace(/(今天|明天|后天|昨天|大后天|今早|今晚|明早|明晚)\s*(早上|上午|中午|下午|傍晚|晚上|凌晨)/g, '$1$2')
  s = s.replace(/(今天|明天|后天|昨天|大后天|早上|上午|中午|下午|傍晚|晚上|凌晨|今早|今晚|明早|明晚)\s+(-?\d)/g, '$1$2')
  s = s.replace(/(-?\d)\s+([点时分号天月年元块半度℃])/g, '$1$2')
  return s
}

// 按出现顺序抽出链接、"明天下午3点半"这类时间、"现价20元""-3度"这类带单位的数字
export function extractCriticalFacts(text) {
  const s = normalizeNumerals(text)
  const re = /https?:\/\/\S+|(?:今天|明天|后天|昨天|大后天)?(?:早上|上午|中午|下午|傍晚|晚上|凌晨|今早|今晚|明早|明晚)?\d+(?:[:：]\d+|点半|点\d+分?|点|时\d+分?|时)|(?:原价|现价|折后价?|单价|总价|到手价?|满|减|立减|气温|温度|零下)?-?\d+(?:\.\d+)?(?:元|块|毛|分|号|日|天|月|年|小时|分钟|秒|个|张|次|%|折|度|℃|元\/[^\s，。]+)?/g
  const tokens = []
  const seen = new Set()
  for (const m of s.match(re) || []) {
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

const isCommercial = t => COMMERCIAL_TERMS_RE.test(t) || FABRICATED_PROMISE_RE.test(t)

function hasNegationBefore(normText, phrase) {
  const idx = normText.indexOf(phrase)
  if (idx < 0) return false
  return NEGATION_PREFIX_RE.test(normText.slice(Math.max(0, idx - 6), idx))
}

function hasNegationAfter(normText, phrase) {
  const idx = normText.indexOf(phrase)
  if (idx < 0) return false
  const start = idx + phrase.length
  return NEGATION_SUFFIX_RE.test(normText.slice(start, start + 8))
}

function samePolarity(normA, normB, phrase) {
  return hasNegationBefore(normA, phrase) === hasNegationBefore(normB, phrase) &&
    hasNegationAfter(normA, phrase) === hasNegationAfter(normB, phrase)
}

// 重写稿必须和原稿事实一致，否则宁可用原稿
export function preservesCriticalFacts(originalText, regenText, requiredFacts = []) {
  const normOrig = normalizeNumerals(originalText)
  const normRegen = normalizeNumerals(regenText)
  const origTokens = extractCriticalFacts(originalText)
  const regenTokens = extractCriticalFacts(regenText)
  const regenTokenSet = new Set(regenTokens)

  // "东门集合，安排取消了"这种取消词可能隔着逗号，整句看
  if (GLOBAL_CANCEL_RE.test(normOrig) !== GLOBAL_CANCEL_RE.test(normRegen)) return false
  // 涉及价格、运费、承诺的，风格分说明不了什么，一个字都别改
  if (isCommercial(normOrig) || isCommercial(normRegen)) return normOrig === normRegen

  for (const tok of origTokens) {
    if (!regenTokenSet.has(tok)) return false
    if (!samePolarity(normOrig, normRegen, tok)) return false
  }

  // 不许凭空多出数字，比如"现价20元" → "现价20元，另收80元"
  const allowed = new Set(origTokens)
  for (const rf of requiredFacts || []) {
    for (const t of extractCriticalFacts(rf)) allowed.add(t)
  }
  if (regenTokens.some(tok => !allowed.has(tok))) return false

  // 顺序也要一致，防止"原价30现价20"被写反
  if (origTokens.length >= 2) {
    let lastPos = -1
    for (const tok of origTokens) {
      const idx = regenTokens.indexOf(tok)
      if (idx <= lastPos) return false
      lastPos = idx
    }
  }

  for (const rf of requiredFacts || []) {
    const cleanRf = normalizeNumerals(rf).trim()
    if (!cleanRf) continue
    const rfTokens = extractCriticalFacts(cleanRf)
    if (rfTokens.length && !rfTokens.every(t => regenTokenSet.has(t))) return false
    if (!normRegen.includes(cleanRf)) return false
    if (!samePolarity(normOrig, normRegen, cleanRf)) return false
  }
  return true
}

// 我的口吻参考.md 支持两种写法：
//   - 对方：xxx -> 回复：yyy
//   - 一句顺眼的回复
function parseMarkdownExamples(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return []
  try {
    const out = []
    for (const raw of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
      const line = raw.trim()
      if (!line || line.startsWith('#') || line.startsWith('>')) continue
      const m = line.match(/^[-*•]\s+(.+)$/)
      if (!m) continue
      const body = m[1].trim()
      const pair = body.match(/^对方[：:]\s*(.+?)\s*(?:->|→)\s*回复[：:]\s*(.+)$/)
      if (pair) out.push({ user: pair[1].trim(), bot: pair[2].trim() })
      else if (body.length >= 2) out.push({ user: '日常聊天', bot: body })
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
  const logOpts = {
    maxBytes: positiveOr(options.maxLogBytes, DEFAULT_MAX_LOG_BYTES),
    keepLines: positiveOr(options.maxLogLines, DEFAULT_MAX_LOG_LINES),
  }
  const rawLogPath = path.join(dataDir, 'logs', 'raw_outputs.jsonl')
  const finalLogPath = path.join(dataDir, 'logs', 'final_outputs.jsonl')

  // 先读用户数据目录，没有再读插件自带的 data/
  const readWithFallback = (filename, defaultVal) => {
    const primary = path.join(dataDir, filename)
    if (fs.existsSync(primary)) return readJsonSafe(primary, defaultVal)
    if (fallbackDataDir && fallbackDataDir !== dataDir) {
      const fb = path.join(fallbackDataDir, filename)
      if (fs.existsSync(fb)) return readJsonSafe(fb, defaultVal)
    }
    return defaultVal
  }

  const loadRuntimeData = () => {
    // 有 md 就优先用 md，方便直接拿记事本改
    const mdPath = path.join(dataDir, '我的口吻参考.md')
    const baseProfile = readWithFallback('slop-profile.json', {})
    const overrides = options.getProfileOverrides?.() || {}
    const mergedAllowlist = [
      ...(Array.isArray(baseProfile?.allowlistTerms) ? baseProfile.allowlistTerms : []),
      ...(Array.isArray(overrides?.allowlistTerms) ? overrides.allowlistTerms : []),
    ]
    const mergedRules = { ...(baseProfile?.ruleSettings || {}), ...(overrides?.ruleSettings || {}) }
    const profile = {
      ...baseProfile,
      ...(mergedAllowlist.length ? { allowlistTerms: [...new Set(mergedAllowlist)] } : {}),
      ...(Object.keys(mergedRules).length ? { ruleSettings: mergedRules } : {}),
    }
    return {
      profile,
      positiveExamples: fs.existsSync(mdPath) ? parseMarkdownExamples(mdPath) : readWithFallback('positive-examples.json', []),
      negativeCases: readWithFallback('negative-cases.json', []),
    }
  }

  function pickAlternativeAction(pre) {
    if (pre.isDirectQa) return DIRECT_QA_ACTION
    if (pre.windowKey) {
      return windowState.pickAction(pre.windowKey, config.actionPool, pre.sceneConfig.windowSize, [pre.action.id])
    }
    return config.actionPool?.find(a => a.id !== pre.action.id) || pre.action
  }

  function beforeGenerate({ scene, userText = '', personaId = 'default', sessionId = '', skipCodingTurns = false }) {
    const routed = resolveScene(scene, config)
    const windowKey = resolveWindowKey({ scene: routed.scene, personaId, sessionId })
    const skipped = (reason, isDirectQa) => ({
      bypass: true, reason, scene: routed.scene, windowKey, action: null, directive: '', sceneConfig: routed.config, isDirectQa,
    })
    if (routed.bypass) return skipped('scene_bypass', false)
    if (skipCodingTurns && isTechnicalTurn(userText)) return skipped('technical_turn', true)

    const { positiveExamples } = loadRuntimeData()
    const extraActions = (options.getExtraActions?.() || []).filter(a => a && a.id && a.instruction)
    const pool = [...(config.actionPool || []), ...extraActions]
    const isDirectQa = isDirectQuestion(userText)

    let action
    if (isDirectQa) action = DIRECT_QA_ACTION
    else if (windowKey) action = windowState.pickAction(windowKey, pool, routed.config.windowSize)
    else action = pool[Math.floor(Math.random() * (pool.length || 1))] || DIRECT_QA_ACTION

    return {
      bypass: false,
      scene: routed.scene,
      windowKey,
      action,
      directive: buildGenerationDirective({ action, positiveExamples }),
      sceneConfig: routed.config,
      isDirectQa,
    }
  }

  async function runGuarded({ scene, userText = '', personaId = 'default', sessionId = '', generateFn, extractFactsFn = null }) {
    const pre = beforeGenerate({ scene, userText, personaId, sessionId })
    if (pre.bypass) {
      const text = await generateFn({ directive: '', temperature: undefined, model: null })
      return { text, bypassed: true, regenerated: false, score: 0 }
    }

    const { profile, positiveExamples, negativeCases } = loadRuntimeData()
    const cfg = pre.sceneConfig
    const recentWindow = pre.windowKey ? windowState.getRecent(pre.windowKey, cfg.windowSize) : []
    const temps = cfg.mode === 'best_of_2'
      ? (cfg.temperatures?.slice(0, 2) || [0.7, 0.95])
      : [cfg.temperatures?.[0] ?? 0.8]
    const clean = text => hardStrip(text, { stripMarkdownInChat: cfg.stripMarkdownInChat })
    const score = (text, stripped) => scoreReply({ userText, botText: text, profile, recentWindow, strippedFlags: stripped })

    // 用 allSettled：两个候选挂一个，另一个照样能用
    const settled = await Promise.allSettled(
      temps.map(t => generateFn({ directive: pre.directive, temperature: t, model: null }))
    )
    options.assertActive?.()

    const candidates = []
    const errors = []
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') candidates.push({ text: String(r.value ?? ''), idx: i, temperature: temps[i] })
      else errors.push(r.reason)
    })
    if (!candidates.length) throw errors[0] || new Error('All generation candidates failed')

    // 原始输出单独记一份，离线挖口癖要用没清理过的
    for (const c of candidates) {
      appendBoundedJsonl(rawLogPath, {
        ts: new Date().toISOString(),
        scene: pre.scene,
        windowKey: pre.windowKey,
        actionId: pre.action.id,
        candidateIdx: c.idx,
        temperature: c.temperature,
        user: userText,
        bot: c.text,
      }, logOpts)
    }

    // 清理完变空的（整条都是客服尾巴）直接丢掉，不参与比较
    const evaluated = []
    for (const c of candidates) {
      const s = clean(c.text)
      if (!hasSubstantiveText(s.text)) continue
      evaluated.push({ text: s.text, stripped: s.stripped, ...score(s.text, s.stripped) })
    }
    if (!evaluated.length) throw new Error('All generation candidates were empty after cleaning')

    evaluated.sort((a, b) => a.score - b.score)
    let best = evaluated[0]
    let regenerated = false
    let finalAction = pre.action

    const threshold = cfg.slopThreshold ?? 3.5
    const commercialTurn = isCommercial(userText) || isCommercial(best.text)
    if (!commercialTurn && best.score >= threshold && cfg.allowRegenerate) {
      try {
        let factPoints = []
        if (extractFactsFn) {
          try { factPoints = (await extractFactsFn(best.text, userText)) || [] } catch { factPoints = [] }
        }
        const altAction = pickAlternativeAction(pre)
        const regenPrompt = buildIntentRegeneratePrompt({
          userText,
          factPoints: [...new Set([...factPoints, ...extractCriticalFacts(best.text)])],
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

        const r = clean(regenRaw)
        if (hasSubstantiveText(r.text) && preservesCriticalFacts(best.text, r.text, factPoints)) {
          const regenEval = score(r.text, r.stripped)
          if (regenEval.score < best.score) {
            best = { text: r.text, stripped: r.stripped, ...regenEval }
            finalAction = altAction
            regenerated = true
          }
        }
      } catch {
        // 重写失败就用原来那条，不能因为这个把回复弄没了
      }
    }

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
    }, logOpts)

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

export { name, inject, apply, inferHostScene } from './cordis-plugin.mjs'
