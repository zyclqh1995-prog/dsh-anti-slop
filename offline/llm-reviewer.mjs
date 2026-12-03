// Offline & Periodic LLM Slop Reviewer (`offline/llm-reviewer.mjs`)
// Runs on first install, manual scan, and periodic refresh (1 auxiliary LLM call per review).
// Uses DSH's native `ctx.llm.prepareCall` / `stream` (or a custom `callLlmFn` in tests) to:
//   1. Discover L1–L4 hidden slop patterns (three-part molds, ending interview questions, forced elevation, sycophancy)
//   2. Convert each slop pattern into a POSITIVE replacement action (avoiding pink-elephant banlists)
//   3. Separate character persona signatures (recommended for allowlist) from lazy AI clichés
//   4. Select genuine, relaxed good reply candidates by index (verified back against original transcripts)

import { isCustomerServiceReply } from '../core/local-scorer.mjs'
import { isTechnicalTurn } from '../core/scene-router.mjs'

export const REVIEW_SYSTEM_PROMPT = [
  '你是一名严格的中文对话自然度审稿人，任务是从一个 AI 角色的多轮历史对话中，识别它染上的「AI 八股 / 模板腔」，同时保护它真正有魅力的「角色签名特色」。',
  '',
  '【什么是 AI 八股（分四层 + 三大体系，重点抓 L2/L3/L4）】',
  '- L1 语言与书面八股：迎宾客服腔（请问/有什么需要/随时告诉我）、汇报模板连接词（首先…其次/需要指出的是/值得注意的是/综上所述/从理论和实践层面）、模糊端水与免责（不能一概而论/取决于具体情况/具有一定的/保持客观理性）、伪深刻金句与黑话堆砌（底层逻辑/赋能/闭环/抓手）、聊天区违规加粗、机械复读的固定口癖。',
  '- L2 三段式模具：每轮都按「机械开场认可 → 分点/正反平衡分析 → 重复总结或结尾推销（如果你愿意，我可以…）」的固定套路写。',
  '- L3 社交姿态与对话填充八股（重点排查）：',
  '  1) 认领与接话口癖：动不动先表态“这条我认/我认得实/认下来/我记下了/我记住了/这话我收下/接住了/接得漂亮/我不接/没接你那句”；',
  '  2) 抽象分量对比：习惯用“这句话稳/比之前的都重/比刚才稳/XX比XX沉”评价一句话的分量；',
  '  3) 赛博监护人安抚：动辄触发“回去睡/睡吧我守着/你去我跟/我不拦/我不催你/我陪你慢慢捋”；',
  '  4) 伪洞察与仪式化迎合：灵魂反问“问别人还是问自己/这话是ta告诉你的还是你自己想明白的”、点破心思“什么心思都写在XX上”、虚假默契“我懂你的意思/你这个点很关键”、仪式化自我检讨、问看法永远端水不站边、小事强行拔高或每轮结尾采访式追问。',
  '- L4 跨轮同质化与隐性八股：连续多轮字数/句式锁死、结论延迟、过度完整（简单问题也写全套框架）、对方提三件事就做阅读理解般逐条全答。',
  '',
  '【重要原则】',
  '1. 区分「角色签名」与「偷懒八股」：角色专属自称、独特世界观梗、有辨识度的小习惯，若本身是人设魅力来源，请放入 personaSignatures 建议保留，不要误判为八股。',
  '2. 每条 slopPattern 必须配套一条「正向替换动作」（positiveAction），用正向描述告诉模型下一轮该怎么自然接话，严禁写“不要/禁止/绝不”类负向禁词。',
  '3. goodReplyIndices 只能填输入样本中真实存在的编号（index），挑选最松弛、像熟人自然聊天、非迎宾客服腔的 3～6 条。',
  '4. 只输出合法 JSON，不要输出任何额外解释或 Markdown 围栏之外的文字。',
].join('\n')

export function selectReviewSamples(pairs, { maxSamples = 32, maxTotalChars = 5500 } = {}) {
  const clean = (Array.isArray(pairs) ? pairs : []).filter(p => {
    const u = String(p?.user || '').trim()
    const b = String(p?.bot || '').trim()
    if (!u || b.length < 6 || b.length > 420) return false
    if (isTechnicalTurn(u) || isTechnicalTurn(b)) return false
    return true
  })
  // Take most recent turns up to maxSamples, preserving chronological order
  const recent = clean.slice(-maxSamples)
  const samples = []
  let usedChars = 0
  for (const p of recent) {
    const user = String(p.user || '').replace(/\s+/g, ' ').trim().slice(0, 110)
    const bot = String(p.bot || '').replace(/\s+/g, ' ').trim().slice(0, 220)
    const cost = user.length + bot.length + 24
    if (samples.length >= 10 && usedChars + cost > maxTotalChars) break
    samples.push({
      index: samples.length,
      sid: String(p.sid || ''),
      user,
      bot,
      fullUser: String(p.user || '').trim(),
      fullBot: String(p.bot || '').trim(),
    })
    usedChars += cost
  }
  return samples
}

export function computeSampleTelemetry(samples, localProfile = {}) {
  const n = samples.length || 1
  const lens = samples.map(s => s.fullBot.length)
  const avgLen = Math.round(lens.reduce((a, b) => a + b, 0) / n)
  const questionEnds = samples.filter(s => /[?？]\s*$/.test(s.fullBot.replace(/\[表情:[^\]]+\]/g, '').trim())).length
  return {
    sampleCount: samples.length,
    avgBotChars: avgLen,
    questionEndingRate: Number((questionEnds / n).toFixed(2)),
    localSelfRefs: (localProfile?.overRepresentedSelfRefs || []).map(x => x.term),
    localPhrases: (localProfile?.overRepresentedPhrases || []).map(x => x.term),
  }
}

export function buildReviewUserPrompt(samples, telemetry) {
  const lines = [
    `【本批样本客观统计】共 ${telemetry.sampleCount} 轮；回复平均字数 ${telemetry.avgBotChars} 字；以问号结尾占比 ${Math.round(telemetry.questionEndingRate * 100)}%。`,
    telemetry.localSelfRefs.length ? `本地词频发现高频自称：${telemetry.localSelfRefs.join('、')}` : '',
    telemetry.localPhrases.length ? `本地词频发现高频短语：${telemetry.localPhrases.join('、')}` : '',
    '',
    '【最近真实对话样本】',
    ...samples.map(s => `[#${s.index}] 对方：${s.user}\n     回复：${s.bot}`),
    '',
    '请严格按以下 JSON 结构返回（不要编造不存在的编号）。为控制输出长度：slopPatterns 最多 4 条，每条 evidence 最多 1 条，description / instruction 各不超过 40 字；personaSignatures 最多 4 条；overusedTerms 最多 6 个。只输出这一段 JSON，不要任何解释：',
    JSON.stringify({
      summary: '一句话概括当前最明显的 AI 味/模板腔倾向',
      slopPatterns: [
        {
          id: 'pattern_slug',
          title: '短标题（不超过14字）',
          layer: 'L1|L2|L3|L4',
          description: '一句话说明症状',
          evidence: ['原话片段1'],
          positiveAction: {
            label: '正向动作短名（4-8字）',
            instruction: '给模型看的正向接话方式（不用“不要/禁止”）',
          },
        },
      ],
      personaSignatures: [
        { term: '建议保留的角色词', reason: '为什么属于角色特色' },
      ],
      goodReplyIndices: [0, 1],
      overusedTerms: ['确认为偷懒模板的3字以上短语'],
    }, null, 2),
  ].filter(Boolean)
  return lines.join('\n')
}

function extractBalancedObject(text) {
  const start = text.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return null
}

function extractJsonObject(rawText) {
  const text = String(rawText || '').trim()
  if (!text) return null
  // 1. Try fenced ```json ... ```
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) {
    try { return JSON.parse(fence[1].trim()) } catch {}
  }
  // 2. Direct parse
  try { return JSON.parse(text) } catch {}
  // 3. First balanced object (tolerates trailing prose after the JSON)
  const balanced = extractBalancedObject(text)
  if (balanced) {
    try { return JSON.parse(balanced) } catch {}
  }
  // 4. First `{` to last `}`
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try { return JSON.parse(text.slice(start, end + 1)) } catch {}
  }
  return null
}

export function parseLlmReviewOutput(rawText, samples, meta = {}) {
  const parsed = extractJsonObject(rawText)
  if (!parsed || typeof parsed !== 'object') {
    const safe = String(rawText || '').trim()
    const finishHint = meta.finishKind ? ` (finish: ${meta.finishKind})` : ''
    throw new Error(`LLM review output was not valid JSON${finishHint}: HEAD[${safe.slice(0, 240)}] TAIL[${safe.slice(-240)}]`)
  }

  const summary = String(parsed.summary || '').trim().slice(0, 240)
  const validLayers = new Set(['L1', 'L2', 'L3', 'L4'])

  const slopPatterns = []
  const seenIds = new Set()
  for (const item of Array.isArray(parsed.slopPatterns) ? parsed.slopPatterns : []) {
    if (!item || typeof item !== 'object') continue
    const title = String(item.title || '').trim().slice(0, 32)
    const instr = String(item.positiveAction?.instruction || item.instruction || '').trim().slice(0, 140)
    const label = String(item.positiveAction?.label || title).trim().slice(0, 16)
    if (!title || !instr) continue
    let id = String(item.id || `llm_${slopPatterns.length + 1}`).toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 32)
    if (!id || seenIds.has(id)) id = `llm_pattern_${slopPatterns.length + 1}`
    seenIds.add(id)
    const layer = validLayers.has(String(item.layer || '').toUpperCase()) ? String(item.layer).toUpperCase() : 'L2'
    const evidence = (Array.isArray(item.evidence) ? item.evidence : [])
      .map(e => String(e || '').trim().slice(0, 100))
      .filter(Boolean)
      .slice(0, 3)
    slopPatterns.push({
      id,
      title,
      layer,
      description: String(item.description || '').trim().slice(0, 160),
      evidence,
      positiveAction: { id: `llm_${id}`, label, instruction: instr },
    })
    if (slopPatterns.length >= 6) break
  }

  const personaSignatures = []
  const seenSig = new Set()
  for (const sig of Array.isArray(parsed.personaSignatures) ? parsed.personaSignatures : []) {
    const term = String(typeof sig === 'string' ? sig : (sig?.term || '')).trim().slice(0, 24)
    if (!term || seenSig.has(term)) continue
    seenSig.add(term)
    personaSignatures.push({
      term,
      reason: String(typeof sig === 'object' ? (sig?.reason || '') : '').trim().slice(0, 120),
    })
    if (personaSignatures.length >= 8) break
  }

  // Strictly map indices back to original transcript rows (zero hallucinated replies!)
  const goodCandidates = []
  const seenIdx = new Set()
  for (const rawIdx of Array.isArray(parsed.goodReplyIndices) ? parsed.goodReplyIndices : []) {
    const idx = Number(rawIdx)
    if (!Number.isInteger(idx) || idx < 0 || idx >= samples.length || seenIdx.has(idx)) continue
    seenIdx.add(idx)
    const row = samples[idx]
    if (isCustomerServiceReply(row.fullBot) || isTechnicalTurn(row.fullBot)) continue
    goodCandidates.push({
      sid: row.sid,
      user: row.fullUser.slice(0, 80),
      bot: row.fullBot,
      score: 0,
      source: 'llm_review',
    })
    if (goodCandidates.length >= 8) break
  }

  const overusedTerms = [...new Set(
    (Array.isArray(parsed.overusedTerms) ? parsed.overusedTerms : [])
      .map(s => String(s || '').trim())
      .filter(s => s.length >= 2 && s.length <= 16)
  )].slice(0, 10)

  return { summary, slopPatterns, personaSignatures, goodCandidates, overusedTerms }
}

export function resolveHostLlmRoute(ctx, { provider = '', model = '' } = {}) {
  const p = String(provider || '').trim()
  const m = String(model || '').trim()
  if (p && m) return { provider: p, model: m }

  // Inspect live agents for current active model selection
  try {
    const list = ctx?.agents?.list?.() || []
    for (const agent of list) {
      const cur = typeof agent?.model?.current === 'function' ? agent.model.current() : null
      if (cur?.provider && cur?.model) return { provider: String(cur.provider), model: String(cur.model) }
      const reqCfg = agent?.session?.requestHeader?.()?.config
      if (reqCfg?.provider && reqCfg?.model) return { provider: String(reqCfg.provider), model: String(reqCfg.model) }
    }
  } catch {}

  const llm = (typeof ctx?.get === 'function' ? ctx.get('llm') : null) || ctx?.llm
  try {
    const def = typeof llm?.defaultModel === 'function' ? llm.defaultModel() : llm?.defaultSelection
    if (def?.provider && def?.model) return { provider: String(def.provider), model: String(def.model) }
  } catch {}

  return null
}

export async function callHostLlm(ctx, { system, prompt, provider = '', model = '', timeoutMs = 120000, maxTokens = 4096 } = {}) {
  const llm = (typeof ctx?.get === 'function' ? ctx.get('llm') : null) || ctx?.llm
  if (!llm || typeof llm.prepareCall !== 'function') {
    throw new Error('host ctx.llm service unavailable')
  }
  const route = resolveHostLlmRoute(ctx, { provider, model })
  if (!route) {
    throw new Error('no model route resolved (configure reviewProvider/reviewModel or open a chat session)')
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error(`anti-slop LLM review timeout (${Math.round(timeoutMs / 1000)}s)`))
  }, timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()

  try {
    const prepared = await llm.prepareCall(
      { provider: route.provider, model: route.model, maxTokens },
      controller.signal,
    )
    const options = {
      ...prepared.config,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      system,
      signal: controller.signal,
      purpose: 'anti-slop-review',
    }
    let text = ''
    let finishKind = ''
    for await (const chunk of prepared.stream(options)) {
      if (controller.signal.aborted) {
        throw new Error(timedOut ? `anti-slop LLM review timeout (${Math.round(timeoutMs / 1000)}s)` : 'anti-slop LLM review aborted')
      }
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
        text += chunk.text
        if (text.length > 24000) throw new Error('anti-slop LLM review output exceeded safety bound')
      } else if (chunk?.type === 'finish') {
        finishKind = String(chunk.reason?.kind || '')
        if (finishKind === 'error' || finishKind === 'aborted') {
          throw new Error(chunk.reason?.failure?.message || `LLM finish error: ${finishKind}`)
        }
      }
    }
    return { text, route, finishKind }
  } finally {
    clearTimeout(timer)
  }
}

export async function runLlmSlopReview({
  pairs = [],
  localProfile = {},
  ctx = null,
  callLlmFn = null,
  provider = '',
  model = '',
  timeoutMs = 120000,
} = {}) {
  const samples = selectReviewSamples(pairs)
  if (samples.length < 6) {
    return { ok: false, skipped: true, reason: 'insufficient_samples', sampleCount: samples.length }
  }
  const telemetry = computeSampleTelemetry(samples, localProfile)
  const prompt = buildReviewUserPrompt(samples, telemetry)

  let rawText = ''
  let route = { provider: provider || 'custom', model: model || 'custom' }
  let finishKind = ''
  if (typeof callLlmFn === 'function') {
    const res = await callLlmFn({ system: REVIEW_SYSTEM_PROMPT, prompt, samples, telemetry })
    rawText = typeof res === 'string' ? res : String(res?.text || '')
    if (res?.route) route = res.route
    if (res?.finishKind) finishKind = String(res.finishKind)
  } else {
    const res = await callHostLlm(ctx, { system: REVIEW_SYSTEM_PROMPT, prompt, provider, model, timeoutMs })
    rawText = res.text
    route = res.route
    finishKind = String(res.finishKind || '')
  }

  const parsed = parseLlmReviewOutput(rawText, samples, { finishKind })
  return {
    ok: true,
    skipped: false,
    reviewedAt: new Date().toISOString(),
    route,
    telemetry,
    ...parsed,
  }
}
