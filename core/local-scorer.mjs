// Zero-hardcoding, millisecond-level local anti-slop scorer.
// Reads dynamic character-specific patterns from `slop-profile.json` (mined offline)
// and combines them with universal structural detectors (report skeleton, pseudo-stoic short burst,
// persona checklist overload, sliding-window collision).

import { extractOpening8, extractTailTag } from './action-window.mjs'

// Universal structural & semantic-cliché regexes (no character-specific words hardcoded!)
const ARCHIVE_SLOT_RE = /(?:记下了|记住了|记进|小本本|放安全区|先记着|记着呢|记下来|收好了|记账|放进备忘|存好了)/
// Strictly RP/emote stage directions inside parentheses; NO `*...*` branch (markdown bold is handled separately)
const ACTION_BRACKET_RE = /[（(][^）)\n]{0,16}(?:眨眼|眨了眨|晃了晃|晃尾巴|蹭了蹭|歪头|低头|叹气|撇嘴|鼓嘴|呆毛|耳朵|尾巴|偷笑|窃笑|捂嘴|耸肩|托腮|摆手|挥手|挠头|跺脚|缩了缩|趴下|抱住|瞪了|眨巴)[^）)\n]{0,12}[）)]/
const CUTE_OR_TSUNDERE_RE = /(?:才、才不|呜[～~]|嘿嘿|哼哼|嘻嘻|呀[～~]|嘛[～~]|^哼[，,！!])/
const CUSTOMER_SERVICE_RE = /(?:请问(?:您|你)?|有什么(?:可以|能)?(?:帮|需要)|随时(?:告诉我|问我|联系|找我)|希望能帮到|很高兴(?:为您|能为您)|为您服务|用中文(?:和|与)(?:您|你)交流|我将用中文|如果还有其他问题|如有任何需要|^(?:我还在|我在的|好的，我将|会！我可以用中文))/

// Layer A: Universal AI & DeepSeek written boilerplate (linguistic / structural)
const MECHANICAL_OPENER_RE = /(?:这是一个非常好的问题|你提出了一个很有意思的?问题|你这个观察非常敏锐|你抓住了(?:问题的)?核心|这个问题问到了点子上|你提到的这一点非常关键|我很高兴你提出这个问题|你已经触及了问题的本质|你已经比大多数人想得更深入|你能够意识到这一点[，,]?本身就很难得|你已经超越了大多数人的认知)/
const FIRST_SECOND_STRUCT_RE = /首先[^。！？\n]{1,80}(?:其次|最后)|第一[，,、][^。！？\n]{1,80}第二[，,、]|一方面[^。！？\n]{1,80}另一方面/
const AI_CONNECTOR_ITEM_RE = /(?:综上(?:所述)?|总而言之|总的来说|总体而言|综合来看|综合以上分析|总结一下|简单来说|换句话说|由此可以看出|不难发现|值得(?:注意|强调|补充|关注)的是|需要(?:指出|说明|强调|特别说明|特别关注)的是|不容忽视的是|从(?:理论|实践|技术|应用|宏观|微观|短期|长期)(?:层面|角度)来看|从多个维度|下面(?:我将)?逐一(?:分析|展开)|我们需要明确一个(?:核心|基本)?概念|在讨论之前[，,]?需要明确)/g
const VAGUE_HEDGE_RE = /(?:不能(?:简单地?)?一概而论|取决于具体(?:的)?(?:情况|场景|环境|需求|使用场景)|需要(?:结合|根据)实际情况|辩证地看待|任何事物都有两面性|不能忽视另一面|从另一个角度来看|以上仅供参考|这并不意味着|很难给出绝对答案|保持客观理性(?:的态度)?|具体效果因人而异|不能简单地(?:下结论|判断|用好坏))/g
const CERTAIN_DEGREE_RE = /(?:具有一定的|存在一定的|在一定程度上|有一定的(?:提升|现实|参考|应用|道理|局限|优势)|取得了一定的|发挥了一定的|具备一定的)/g
const PSEUDO_PROFOUND_RE = /(?:真正的高手[，,]?往往|真正成熟的人[，,]?不会|高级的.{1,6}从来不是|认知决定边界|所有复杂的问题[，,]?最终都可以归结为|这是一个值得关注的方向|具有较大的发展潜力|有望在未来发挥重要作用|归根结底[，,]?(?:核心|真正)?问题在于|从本质上(?:来看|来说))/g
const BUZZWORD_RE = /(?:底层逻辑|全链路|闭环|颗粒度|抓手|赋能|范式转移|价值锚点|多维度|方法论|认知升级|生态化协同|系统性优化|差异化竞争优势)/g
const ENDING_UPSELL_RE = /(?:如果你(?:愿意|需要|感兴趣|希望)[，,]?我(?:可以|还可以)|需要我(?:继续|进一步|帮你)(?:分析|展开|整理|做)|要不要我帮你(?:整理|做成|生成)|还有什么需要我补充的吗|你希望我进一步展开吗)/
const OVER_AGREE_OPENER_RE = /^(?:说得太对了|完全理解|听起来你|确实如此|太棒了|好厉害|你真棒|你说得完全正确|我非常认同你的观点)[！!，,。]/
const FORCED_ELEVATION_RE = /(?:也是一种(?:幸福|成长|收获|治愈|体验)|生活的仪式感|慢慢来，?都会好|记得照顾好自己|给自己一点时间)/
const BINARY_CONTRAST_RE = /不是[^，。！？\n]{1,15}而是|不仅[^，。！？\n]{1,15}更|并非[^，。！？\n]{1,15}而是|与其说[^，。！？\n]{1,15}不如说|表面上[^，。！？\n]{1,15}(?:实际上|本质上)|看似[^，。！？\n]{1,15}实际上/
const FILLER_CRUTCH_RE = /(?:其实|确实|说实话)/g
const CHAT_MARKDOWN_RE = /\*\*[^*\n]{2,24}\*\*|\|[^|\n]+\|[^|\n]+\|/

// Layer B: Conversational padding & Fish-style dialogue boilerplate (works in BOTH short bursts AND full paragraphs)
const CONVO_CLAIM_CATCH_RE = /(?:(?:这条|这个|这点|这一点|这次)我认(?:[，,]?认得实|下来|了)?|我认[，,]?认得实|认下来|(?:这话|这个账|这条)我(?:收下|留着)|(?:这句话?|这句|这个(?:观点|想法|情绪|问题|点)?|你的意思|你说的这个)?(?:我接住了|接住了|接得漂亮|接的漂亮|我先接住|我接住(?:了|你)|我接得住|我不接|没接你那句))/g
const CONVO_WEIGHT_COMPARE_RE = /(?:(?:这句话?|这句)(?:很|够|挺|真)?(?:稳|沉|重)|比(?:之前|刚才|上次|以前)(?:的)?(?:都)?(?:重|轻|强|稳|沉|平)|[\u4e00-\u9fa5]{1,5}比[\u4e00-\u9fa5]{1,5}(?:更|都)?(?:沉|稳)(?:[，,。！？!\s]|$))/g
const CONVO_GUARDIAN_RE = /(?:(?:快)?回去睡(?:吧)?|睡吧[，,]?我守着|我守着(?:呢|你)?|你去[，,]?我跟|我不拦(?:你|着)?|我不催你|我陪你慢慢(?:捋|来|分析)|不着急[，,]?我们慢慢(?:来|分析)|(?:^|[，,。！？!\s])我一直在[，,。！!])/g
const CONVO_MINDREAD_RE = /(?:问别人还是问自己|这话是.{1,8}告诉你的[，,]?还是你自己(?:想明白|说)的|什么心思都写在.{1,8}上|我(?:完全)?懂你的意思(?:了)?|我明白你(?:的潜台词|真正(?:关心|想表达|想讨论)的是什么)|我知道你不是在问这个|你这个(?:点|观察|判断|角度|切入点)(?:很关键|很敏锐|很有意思|抓得很准|值得展开|说得特别好))/g
const CONVO_CEREMONY_RE = /(?:这次是我没有抓住重点|你指出的问题(?:完全成立|我完全接受)|这次我不找理由|我会调整自己的回答方式|我们顺着这个思路往下(?:聊|走)|这个问题可以再往深处挖|不绕弯子了[，,]?先说结论)/g

const STOIC_STANCE_RE = /(?:我认|我记|我收|我守着|我不拦|你掂量|这话我记|比之前的都重|问别人还是问自己)/
const GENERIC_STOIC_VERB_RE = /(?:^|[，,。！？!\s])(?:我)?(?:认|记|收|稳|掂量|不拦|守着)(?:了|着|吧)?(?:$|[，,。！？!\s])/
const QUOTED_SPAN_RE = /「[^」\n]{1,30}」|“[^”\n]{1,30}”|《[^》\n]{1,30}》|`[^`\n]{1,30}`|"[^"\n]{1,30}"/g

export function isCustomerServiceReply(text) {
  return CUSTOMER_SERVICE_RE.test(String(text || '').trim())
}

// Extract Chinese 2-gram / content tokens for lightweight overlap estimation
export function contentBigrams(text) {
  const clean = String(text || '')
    .replace(/\[表情:[^\]]+\]/g, '')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '')
  const set = new Set()
  for (let i = 0; i < clean.length - 1; i++) {
    set.add(clean.slice(i, i + 2).toLowerCase())
  }
  return set
}

export function jaccardOverlap(aText, bText) {
  const a = contentBigrams(aText)
  const b = contentBigrams(bText)
  if (!a.size || !b.size) return 0
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  return inter / Math.min(a.size, b.size)
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeAllowlist(profile = {}, extraAllowlist = []) {
  const raw = [
    ...(Array.isArray(profile?.allowlistTerms) ? profile.allowlistTerms : []),
    ...(Array.isArray(extraAllowlist) ? extraAllowlist : []),
  ]
  return [...new Set(raw.map(s => String(s || '').trim()).filter(Boolean))]
}

function maskAllowedTerms(text, allowlist) {
  let out = String(text || '')
  if (!allowlist.length) return out
  // Sort longest first so composite phrases mask cleanly before substrings
  const sorted = [...allowlist].sort((a, b) => b.length - a.length)
  for (const term of sorted) {
    out = out.split(term).join(' ')
  }
  return out
}

export function classifySkeleton(userText, botText, profile = {}, allowlistTerms = []) {
  const allowSet = new Set(normalizeAllowlist(profile, allowlistTerms))
  const t = maskAllowedTerms(botText, [...allowSet])
  const ruleSettings = profile?.ruleSettings || {}
  const slots = []
  const firstSent = String(botText || '').split(/[。！？!?\n]/)[0] || ''
  if (userText && firstSent.length >= 8 && jaccardOverlap(userText, firstSent) >= 0.45) {
    slots.push('recap')
  }
  if (!ruleSettings.preserveArchiveSlot && ARCHIVE_SLOT_RE.test(t)) slots.push('archive')
  const hasBracket = !ruleSettings.preserveActionBrackets && ACTION_BRACKET_RE.test(t)
  const hasCute = !ruleSettings.preserveCuteParticles && CUTE_OR_TSUNDERE_RE.test(t)
  if (hasBracket || hasCute) {
    slots.push('persona_tail')
  }
  const overSelf = (profile.overRepresentedSelfRefs || [])
    .filter(item => item?.term && !allowSet.has(item.term))
    .some(item => t.includes(item.term))
  if (overSelf) slots.push('self_ref')
  return slots.length ? slots.join('+') : 'plain'
}

export function scorePseudoStoic(userText, botText) {
  const clean = String(botText || '').replace(/\[表情:[^\]]+\]/g, '').trim()
  const sents = clean.split(/[。！？!?\n]+/).map(s => s.trim()).filter(Boolean)
  if (sents.length < 2) return 0

  const shortSents = sents.filter(s => s.length <= 8)
  const shortBurstFactor = sents.length >= 3 && shortSents.length === sents.length ? 1.5
    : sents.length >= 2 && shortSents.length === sents.length ? 1.0
    : 0
  if (!shortBurstFactor) return 0

  let stanceHits = 0
  for (const s of sents) {
    if (STOIC_STANCE_RE.test(s) || GENERIC_STOIC_VERB_RE.test(s)) stanceHits++
  }
  if (stanceHits === 0) return 0

  const stanceDensity = stanceHits / sents.length
  const overlap = userText ? jaccardOverlap(userText, clean) : 0
  const inputLen = String(userText || '').trim().length
  const inputInfoMult = inputLen >= 40 && clean.length <= 18 ? 1.5 : 1.0

  // score = stanceDensity * (1 - contentOverlap) * shortBurstFactor * inputInfoMult * scale
  return Number((stanceDensity * (1 - overlap) * shortBurstFactor * inputInfoMult * 4.0).toFixed(2))
}

export function scoreReply({
  userText = '',
  botText = '',
  profile = {},
  recentWindow = [],
  strippedFlags = [],
  allowlistTerms = [],
}) {
  const rawT = String(botText || '').trim()
  const allowlist = normalizeAllowlist(profile, allowlistTerms)
  const allowSet = new Set(allowlist)
  const t = maskAllowedTerms(rawT, allowlist).trim()
  // Strip quoted mentions (e.g. “本喵” / 「…」) so quoting a term in discussion is not penalized as a tic
  const unquotedT = t.replace(QUOTED_SPAN_RE, ' ')
  const ruleSettings = profile?.ruleSettings || {}
  let score = 0
  const reasons = []
  const breakdown = { linguistic: 0, conversational: 0, dynamic: 0, window: 0 }
  let personaElements = 0
  let comboHits = 0

  const add = (bucket, weight, reason, countCombo = false) => {
    score += weight
    breakdown[bucket] += weight
    reasons.push(reason)
    if (countCombo) comboHits++
  }

  // 1. Dynamic over-represented terms mined from this character's own inventory (skipping user allowlist & quoted mentions)
  for (const item of profile.overRepresentedSelfRefs || []) {
    if (!item?.term || allowSet.has(item.term)) continue
    if (unquotedT.includes(item.term)) {
      const w = Number(item.weight ?? 1.8)
      personaElements++
      add('dynamic', w, `dynamic_self_ref:${item.term}(+${w})`)
      break
    }
  }

  for (const item of profile.overRepresentedPhrases || []) {
    if (!item?.term || allowSet.has(item.term)) continue
    if (unquotedT.includes(item.term)) {
      const w = Number(item.weight ?? 1.5)
      personaElements++
      add('dynamic', w, `dynamic_phrase:${item.term}(+${w})`)
      break
    }
  }

  for (const item of profile.overRepresentedTails || []) {
    if (!item?.term || allowSet.has(item.term)) continue
    if (unquotedT.endsWith(item.term) || unquotedT.includes(item.term)) {
      const w = Number(item.weight ?? 1.0)
      personaElements++
      add('dynamic', w, `dynamic_tail:${item.term}(+${w})`)
      break
    }
  }

  // 2A. Universal AI & DeepSeek written boilerplate (linguistic / structural)
  if (CUSTOMER_SERVICE_RE.test(t)) {
    add('linguistic', 2.2, 'customer_service_cliche(+2.2)', true)
  }

  if (MECHANICAL_OPENER_RE.test(t)) {
    add('linguistic', 1.6, 'mechanical_opener(+1.6)', true)
  }

  const hasFirstSecond = FIRST_SECOND_STRUCT_RE.test(t)
  const connectorMatches = t.match(AI_CONNECTOR_ITEM_RE) || []
  const connectorHits = (hasFirstSecond ? 1 : 0) + connectorMatches.length
  if (connectorHits >= 3) {
    add('linguistic', 3.2, `ai_template_connector_x${connectorHits}(+3.2)`, true)
  } else if (connectorHits === 2) {
    add('linguistic', 2.4, 'ai_template_connector_x2(+2.4)', true)
  } else if (connectorHits === 1) {
    add('linguistic', 1.6, 'ai_template_connector(+1.6)', true)
  }

  const hedgeMatches = t.match(VAGUE_HEDGE_RE) || []
  if (hedgeMatches.length >= 2) {
    add('linguistic', 2.4, `vague_hedge_x${hedgeMatches.length}(+2.4)`, true)
  } else if (hedgeMatches.length === 1) {
    add('linguistic', 1.4, 'vague_hedge(+1.4)', true)
  }

  const certainMatches = t.match(CERTAIN_DEGREE_RE) || []
  if (certainMatches.length >= 2) {
    add('linguistic', 1.8, `certain_degree_x${certainMatches.length}(+1.8)`, true)
  } else if (certainMatches.length === 1) {
    add('linguistic', 0.5, 'certain_degree(+0.5)')
  }

  const profoundMatches = t.match(PSEUDO_PROFOUND_RE) || []
  if (profoundMatches.length >= 2) {
    add('linguistic', 2.4, `pseudo_profound_x${profoundMatches.length}(+2.4)`, true)
  } else if (profoundMatches.length === 1) {
    add('linguistic', 1.4, 'pseudo_profound(+1.4)', true)
  }

  const buzzMatches = t.match(BUZZWORD_RE) || []
  if (buzzMatches.length >= 4) {
    add('linguistic', 2.5, `buzzword_stack_x${buzzMatches.length}(+2.5)`, true)
  } else if (buzzMatches.length >= 2) {
    add('linguistic', 1.5, `buzzword_stack_x${buzzMatches.length}(+1.5)`, true)
  }

  if (ENDING_UPSELL_RE.test(t)) {
    add('linguistic', 1.6, 'ending_upsell(+1.6)', true)
  }

  if (OVER_AGREE_OPENER_RE.test(t)) {
    add('linguistic', 1.4, 'over_agree_opener(+1.4)', true)
  }

  if (FORCED_ELEVATION_RE.test(t)) {
    add('linguistic', 1.6, 'forced_elevation(+1.6)', true)
  }

  if (!ruleSettings.preserveArchiveSlot && ARCHIVE_SLOT_RE.test(unquotedT)) {
    personaElements++
    add('conversational', 1.6, 'archive_slot(+1.6)', true)
  }

  if (!ruleSettings.preserveActionBrackets && ACTION_BRACKET_RE.test(t)) {
    personaElements++
    add('conversational', 1.5, 'action_bracket(+1.5)')
  }

  if (!ruleSettings.preserveCuteParticles && CUTE_OR_TSUNDERE_RE.test(t)) {
    personaElements++
    add('conversational', 1.5, 'tsundere_or_cute_tic(+1.5)')
  }

  if (BINARY_CONTRAST_RE.test(t)) {
    add('linguistic', 1.2, 'binary_contrast(+1.2)', true)
  }

  if (CHAT_MARKDOWN_RE.test(rawT) && !/```/.test(rawT)) {
    add('linguistic', 1.5, 'chat_markdown_leak(+1.5)')
  } else if (Array.isArray(strippedFlags) && strippedFlags.includes('chat_markdown_bold')) {
    add('linguistic', 0.5, 'stripped_markdown_bold(+0.5)')
  }

  const fillerMatches = t.match(FILLER_CRUTCH_RE) || []
  if (fillerMatches.length >= 2) {
    add('linguistic', 1.0, `filler_crutch_x${fillerMatches.length}(+1.0)`)
  } else if (fillerMatches.length === 1 && rawT.length <= 60) {
    add('linguistic', 0.6, 'filler_crutch(+0.6)')
  }

  // 2B. Conversational padding & Fish-style dialogue boilerplate (unrestricted by sentence length; ignores quoted spans)
  const addEscalatedConvo = (matches, name, baseW, countPersona = true) => {
    const n = matches.length
    if (!n) return
    if (countPersona) personaElements += Math.min(n, 2)
    if (n >= 3) add('conversational', 3.6, `${name}_x${n}(+3.6)`, true)
    else if (n === 2) add('conversational', 2.6, `${name}_x2(+2.6)`, true)
    else add('conversational', baseW, `${name}(+${baseW})`, true)
  }

  addEscalatedConvo(unquotedT.match(CONVO_CLAIM_CATCH_RE) || [], 'convo_claim_catch', 1.6)
  addEscalatedConvo(unquotedT.match(CONVO_WEIGHT_COMPARE_RE) || [], 'convo_weight_compare', 1.6)
  addEscalatedConvo(unquotedT.match(CONVO_GUARDIAN_RE) || [], 'convo_guardian_comfort', 1.5)
  addEscalatedConvo(unquotedT.match(CONVO_MINDREAD_RE) || [], 'convo_mindread_rhetorical', 1.5)
  addEscalatedConvo(unquotedT.match(CONVO_CEREMONY_RE) || [], 'convo_ceremony_padding', 1.3, false)

  // Combo escalation: single borderline patterns stay mild, stacked boilerplate escalates clearly
  if (comboHits >= 3) {
    add('linguistic', 1.2, `slop_combo_stack_x${comboHits}(+1.2)`)
  }

  // 3. Persona checklist overload (too many persona elements crammed into one short reply)
  if (personaElements >= 3 && rawT.length <= 160) {
    add('conversational', 2.0, `persona_overload_${personaElements}(+2.0)`)
  }

  // 4. Pseudo-stoic short-sentence formula
  const stoicScore = scorePseudoStoic(userText, rawT)
  if (stoicScore > 0) {
    add('conversational', stoicScore, `pseudo_stoic(+${stoicScore})`)
  }

  // 5. Recap skeleton & sliding-window repetition penalty
  const skeleton = classifySkeleton(userText, rawT, profile, allowlist)
  if (skeleton.split('+').includes('recap')) {
    add('window', 1.5, 'recap_skeleton(+1.5)')
  }
  const open8 = extractOpening8(rawT)
  const tailTag = extractTailTag(rawT)
  if (Array.isArray(recentWindow) && recentWindow.length > 0) {
    const openDup = recentWindow.some(r => r.opening8 && open8 && jaccardOverlap(r.opening8, open8) >= 0.6)
    if (openDup) {
      add('window', 1.8, 'window_opening_repeat(+1.8)')
    }
    const tailDup = recentWindow.some(r => r.tailTag && tailTag && r.tailTag === tailTag && tailTag.length >= 3 && !allowSet.has(tailTag))
    if (tailDup) {
      add('window', 1.2, `window_tail_repeat:${tailTag}(+1.2)`)
    }
    if (skeleton !== 'plain') {
      const skelCount = recentWindow.filter(r => r.skeleton === skeleton).length
      if (skelCount >= 2) {
        add('window', 1.5, `window_skeleton_repeat:${skeleton}(+1.5)`)
      }
    }
    // L3/L4: consecutive interview-style question endings across >=3 turns
    const cleanNow = rawT.replace(/\[表情:[^\]]+\]/g, '').trim()
    if (/[?？]\s*$/.test(cleanNow) && recentWindow.length >= 2) {
      const lastTwo = recentWindow.slice(-2)
      if (lastTwo.every(r => r.endsWithQuestion === true)) {
        add('window', 1.5, 'window_question_streak(+1.5)')
      }
    }
  }

  // Dynamic mined openers check
  for (const item of profile.overRepresentedOpeners || []) {
    if (!item?.term || allowSet.has(item.term)) continue
    if (open8.startsWith(item.term)) {
      const w = Number(item.weight ?? 1.0)
      add('dynamic', w, `dynamic_opener:${item.term}(+${w})`)
      break
    }
  }

  return {
    score: Number(score.toFixed(2)),
    skeleton,
    reasons,
    personaElements,
    breakdown: {
      linguistic: Number(breakdown.linguistic.toFixed(2)),
      conversational: Number(breakdown.conversational.toFixed(2)),
      dynamic: Number(breakdown.dynamic.toFixed(2)),
      window: Number(breakdown.window.toFixed(2)),
    },
  }
}

export function compileProfileRegex(terms) {
  if (!terms?.length) return null
  return new RegExp(terms.map(escapeRe).join('|'))
}
