// 本地打分：通用的模板腔正则 + slop-profile.json 里离线挖出来的角色口癖。
// 分数越高越像八股；阈值在 config.json 的 slopThreshold 里调。

import { extractOpening8, extractTailTag } from './action-window.mjs'
import { stripEmotes } from './text.mjs'

const ARCHIVE_SLOT_RE = /(?:记下了|记住了|记进|小本本|放安全区|先记着|记着呢|记下来|收好了|记账|放进备忘|存好了)/
// 只认括号里的动作描写；*xx* 是 markdown 加粗，单独处理
const ACTION_BRACKET_RE = /[（(][^）)\n]{0,16}(?:眨眼|眨了眨|晃了晃|晃尾巴|蹭了蹭|歪头|低头|叹气|撇嘴|鼓嘴|呆毛|耳朵|尾巴|偷笑|窃笑|捂嘴|耸肩|托腮|摆手|挥手|挠头|跺脚|缩了缩|趴下|抱住|瞪了|眨巴)[^）)\n]{0,12}[）)]/
const CUTE_OR_TSUNDERE_RE = /(?:才、才不|呜[～~]|嘿嘿|哼哼|嘻嘻|呀[～~]|嘛[～~]|^哼[，,！!])/
const CUSTOMER_SERVICE_RE = /(?:请问(?:您|你)?|有什么(?:可以|能)?(?:帮|需要)|随时(?:告诉我|问我|联系|找我)|希望能帮到|很高兴(?:为您|能为您)|为您服务|用中文(?:和|与)(?:您|你)交流|我将用中文|如果还有其他问题|如有任何需要|^(?:我还在|我在的|好的，我将|会！我可以用中文))/

// --- 书面腔（DeepSeek 写报告那一套） ---
const MECHANICAL_OPENER_RE = /(?:这是一个非常好的问题|你提出了一个很有意思的?问题|你这个观察非常敏锐|你抓住了(?:问题的)?核心|这个问题问到了点子上|你提到的这一点非常关键|我很高兴你提出这个问题|你已经触及了问题的本质|你已经比大多数人想得更深入|你能够意识到这一点[，,]?本身就很难得|你已经超越了大多数人的认知)/
const FIRST_SECOND_STRUCT_RE = /首先[\s\S]{1,220}?(?:其次|最后)|第一[，,、.．：:][\s\S]{1,260}?第二[，,、.．：:]|一方面[\s\S]{1,180}?另一方面/
const THREE_STEP_STRUCT_RE = /首先[\s\S]{1,220}?其次[\s\S]{1,220}?(?:再次|最后)|第一[，,、.．：:][\s\S]{1,260}?第二[，,、.．：:][\s\S]{1,260}?第三[，,、.．：:]/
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

// --- 对话腔（"这条我认""接住了""我守着"这类），长短句都查 ---
const CONVO_CLAIM_CATCH_RE = /(?:(?:这条|这个|这点|这一点|这次)我认(?:[，,]?认得实|下来|了)?|我认[，,]?认得实|认下来|(?:这话|这个账|这条)我(?:收下|留着)|(?:这句话?|这句|这个(?:观点|想法|情绪|问题|点)?|你的意思|你说的这个)?(?:我接住了|接住了|接得漂亮|接的漂亮|我先接住|我接住(?:了|你)|我接得住|我不接|没接你那句))/g
const CONVO_WEIGHT_COMPARE_RE = /(?:(?:这句话?|这句)(?:很|够|挺|真)?(?:稳|沉|重)|比(?:之前|刚才|上次|以前)(?:的)?(?:都)?(?:重|轻|强|稳|沉|平)|[\u4e00-\u9fa5]{1,5}比[\u4e00-\u9fa5]{1,5}(?:更|都)?(?:沉|稳)(?:[，,。！？!\s]|$))/g
const CONVO_GUARDIAN_RE = /(?:(?:快)?回去睡(?:吧)?|睡吧[，,]?我守着|我守着(?:呢|你)?|你去[，,]?我跟|我不拦(?:你|着)?|我不催你|我陪你慢慢(?:捋|来|分析)|不着急[，,]?我们慢慢(?:来|分析)|(?:^|[，,。！？!\s])我一直在[，,。！!])/g
const CONVO_MINDREAD_RE = /(?:问别人还是问自己|这话是.{1,8}告诉你的[，,]?还是你自己(?:想明白|说)的|什么心思都写在.{1,8}上|我(?:完全)?懂你的意思(?:了)?|我明白你(?:的潜台词|真正(?:关心|想表达|想讨论)的是什么)|我知道你不是在问这个|你这个(?:点|观察|判断|角度|切入点)(?:很关键|很敏锐|很有意思|抓得很准|值得展开|说得特别好))/g
const CONVO_CEREMONY_RE = /(?:这次是我没有抓住重点|你指出的问题(?:完全成立|我完全接受)|这次我不找理由|我会调整自己的回答方式|我们顺着这个思路往下(?:聊|走)|这个问题可以再往深处挖|不绕弯子了[，,]?先说结论)/g

const STOIC_STANCE_RE = /(?:我认|我记|我收|我守着|我不拦|你掂量|这话我记|比之前的都重|问别人还是问自己)/
const GENERIC_STOIC_VERB_RE = /(?:^|[，,。！？!\s])(?:我)?(?:认|记|收|稳|掂量|不拦|守着)(?:了|着|吧)?(?:$|[，,。！？!\s])/
const QUOTED_SPAN_RE = /「[^」\n]{1,30}」|“[^”\n]{1,30}”|《[^》\n]{1,30}》|`[^`\n]{1,30}`|"[^"\n]{1,30}"/g

// 出现一次就加分的
const FLAG_RULES = [
  ['customer_service_cliche', CUSTOMER_SERVICE_RE, 2.2],
  ['mechanical_opener', MECHANICAL_OPENER_RE, 1.6],
  ['ending_upsell', ENDING_UPSELL_RE, 1.6],
  ['over_agree_opener', OVER_AGREE_OPENER_RE, 1.4],
  ['forced_elevation', FORCED_ELEVATION_RE, 1.6],
  ['binary_contrast', BINARY_CONTRAST_RE, 1.2],
]

// 按命中次数分档。tiers 从高到低：[至少几次, 分值, 是否算进组合分]
// 单次的"具有一定的"太常见，只给 0.5 且不算组合
const COUNTED_RULES = [
  ['vague_hedge', VAGUE_HEDGE_RE, [[2, 2.4], [1, 1.4]]],
  ['certain_degree', CERTAIN_DEGREE_RE, [[2, 1.8], [1, 0.5, false]]],
  ['pseudo_profound', PSEUDO_PROFOUND_RE, [[2, 2.4], [1, 1.4]]],
  ['buzzword_stack', BUZZWORD_RE, [[4, 2.5], [2, 1.5]]],
]

// 对话腔：1 次给基础分，2 次 2.6，3 次以上 3.6
const CONVO_RULES = [
  ['convo_claim_catch', CONVO_CLAIM_CATCH_RE, 1.6],
  ['convo_weight_compare', CONVO_WEIGHT_COMPARE_RE, 1.6],
  ['convo_guardian_comfort', CONVO_GUARDIAN_RE, 1.5],
  ['convo_mindread_rhetorical', CONVO_MINDREAD_RE, 1.5],
  ['convo_ceremony_padding', CONVO_CEREMONY_RE, 1.3, { persona: false }],
]

// profile 里挖出来的口癖，每类最多扣一次
const DYNAMIC_RULES = [
  ['overRepresentedSelfRefs', 'dynamic_self_ref', 1.8],
  ['overRepresentedPhrases', 'dynamic_phrase', 1.5],
  ['overRepresentedTails', 'dynamic_tail', 1.0],
]

export function isCustomerServiceReply(text) {
  return CUSTOMER_SERVICE_RE.test(String(text || '').trim())
}

// 中文按字切 2-gram，粗略估重合度够用了
export function contentBigrams(text) {
  const clean = stripEmotes(text).replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '')
  const set = new Set()
  for (let i = 0; i < clean.length - 1; i++) {
    set.add(clean.slice(i, i + 2).toLowerCase())
  }
  return set
}

// 分母用较小的集合：短句被长句包含时也能算高重合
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
  // 长的先替换，免得短词把长词拆坏
  const sorted = [...allowlist].sort((a, b) => b.length - a.length)
  for (const term of sorted) out = out.split(term).join(' ')
  return out
}

export function classifySkeleton(userText, botText, profile = {}, allowlistTerms = []) {
  const allowSet = new Set(normalizeAllowlist(profile, allowlistTerms))
  const t = maskAllowedTerms(botText, [...allowSet])
  const rules = profile?.ruleSettings || {}
  const slots = []

  const firstSent = String(botText || '').split(/[。！？!?\n]/)[0] || ''
  if (userText && firstSent.length >= 8 && jaccardOverlap(userText, firstSent) >= 0.45) {
    slots.push('recap')
  }
  if (!rules.preserveArchiveSlot && ARCHIVE_SLOT_RE.test(t)) slots.push('archive')

  const hasBracket = !rules.preserveActionBrackets && ACTION_BRACKET_RE.test(t)
  const hasCute = !rules.preserveCuteParticles && CUTE_OR_TSUNDERE_RE.test(t)
  if (hasBracket || hasCute) slots.push('persona_tail')

  const overSelf = (profile.overRepresentedSelfRefs || [])
    .some(item => item?.term && !allowSet.has(item.term) && t.includes(item.term))
  if (overSelf) slots.push('self_ref')

  return slots.length ? slots.join('+') : 'plain'
}

// 专抓"我认。我记着。你掂量。"这种全是短句、表态多、信息少的回复
export function scorePseudoStoic(userText, botText) {
  const clean = stripEmotes(botText).trim()
  const sents = clean.split(/[。！？!?\n]+/).map(s => s.trim()).filter(Boolean)
  if (sents.length < 2) return 0

  const allShort = sents.every(s => s.length <= 8)
  if (!allShort) return 0
  const burst = sents.length >= 3 ? 1.5 : 1.0

  const stanceHits = sents.filter(s => STOIC_STANCE_RE.test(s) || GENERIC_STOIC_VERB_RE.test(s)).length
  if (!stanceHits) return 0

  const density = stanceHits / sents.length
  const overlap = userText ? jaccardOverlap(userText, clean) : 0
  // 对方说了一大段，这边只回十来个字，加重
  const longInputMult = String(userText || '').trim().length >= 40 && clean.length <= 18 ? 1.5 : 1.0

  return Number((density * (1 - overlap) * burst * longInputMult * 4.0).toFixed(2))
}

const round2 = n => Number(n.toFixed(2))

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
  // 引号里的词是在讨论它，不是在用它
  const unquotedT = t.replace(QUOTED_SPAN_RE, ' ')
  const rules = profile?.ruleSettings || {}

  let score = 0
  const reasons = []
  const breakdown = { linguistic: 0, conversational: 0, dynamic: 0, window: 0 }
  let personaElements = 0
  let comboHits = 0

  const add = (bucket, weight, reason, combo = false) => {
    score += weight
    breakdown[bucket] += weight
    reasons.push(reason)
    if (combo) comboHits++
  }

  for (const [key, name, defaultW] of DYNAMIC_RULES) {
    const hit = (profile[key] || []).find(item => item?.term && !allowSet.has(item.term) && unquotedT.includes(item.term))
    if (!hit) continue
    const w = Number(hit.weight ?? defaultW)
    personaElements++
    add('dynamic', w, `${name}:${hit.term}(+${w})`)
  }

  for (const [name, re, w] of FLAG_RULES) {
    if (re.test(t)) add('linguistic', w, `${name}(+${w})`, true)
  }

  // 单独一个"首先"不算，三段式结构算 2 次
  const hasThreeStep = THREE_STEP_STRUCT_RE.test(t)
  const hasFirstSecond = hasThreeStep || FIRST_SECOND_STRUCT_RE.test(t)
  const connectorHits = (hasThreeStep ? 2 : hasFirstSecond ? 1 : 0) + (t.match(AI_CONNECTOR_ITEM_RE) || []).length
  if (connectorHits >= 3) add('linguistic', 3.2, `ai_template_connector_x${connectorHits}(+3.2)`, true)
  else if (connectorHits === 2) add('linguistic', 2.4, 'ai_template_connector_x2(+2.4)', true)
  else if (connectorHits === 1) add('linguistic', 1.6, 'ai_template_connector(+1.6)', true)

  for (const [name, re, tiers] of COUNTED_RULES) {
    const n = (t.match(re) || []).length
    const tier = tiers.find(([min]) => n >= min)
    if (!tier) continue
    const [, w, combo = true] = tier
    add('linguistic', w, n > 1 ? `${name}_x${n}(+${w})` : `${name}(+${w})`, combo)
  }

  if (!rules.preserveArchiveSlot && ARCHIVE_SLOT_RE.test(unquotedT)) {
    personaElements++
    add('conversational', 1.6, 'archive_slot(+1.6)', true)
  }
  if (!rules.preserveActionBrackets && ACTION_BRACKET_RE.test(t)) {
    personaElements++
    add('conversational', 1.5, 'action_bracket(+1.5)')
  }
  if (!rules.preserveCuteParticles && CUTE_OR_TSUNDERE_RE.test(t)) {
    personaElements++
    add('conversational', 1.5, 'tsundere_or_cute_tic(+1.5)')
  }

  // 代码块里的 ** 和表格不算
  if (CHAT_MARKDOWN_RE.test(rawT) && !/```/.test(rawT)) {
    add('linguistic', 1.5, 'chat_markdown_leak(+1.5)')
  } else if (Array.isArray(strippedFlags) && strippedFlags.includes('chat_markdown_bold')) {
    add('linguistic', 0.5, 'stripped_markdown_bold(+0.5)')
  }

  const fillers = (t.match(FILLER_CRUTCH_RE) || []).length
  if (fillers >= 2) add('linguistic', 1.0, `filler_crutch_x${fillers}(+1.0)`)
  else if (fillers === 1 && rawT.length <= 60) add('linguistic', 0.6, 'filler_crutch(+0.6)')

  for (const [name, re, baseW, opts] of CONVO_RULES) {
    const n = (unquotedT.match(re) || []).length
    if (!n) continue
    if (opts?.persona !== false) personaElements += Math.min(n, 2)
    if (n >= 3) add('conversational', 3.6, `${name}_x${n}(+3.6)`, true)
    else if (n === 2) add('conversational', 2.6, `${name}_x2(+2.6)`, true)
    else add('conversational', baseW, `${name}(+${baseW})`, true)
  }

  // 单个边缘句式分不高，叠在一起再额外加
  if (comboHits >= 3) add('linguistic', 1.2, `slop_combo_stack_x${comboHits}(+1.2)`)

  // 一条短回复里塞了太多人设元素
  if (personaElements >= 3 && rawT.length <= 160) {
    add('conversational', 2.0, `persona_overload_${personaElements}(+2.0)`)
  }

  const stoic = scorePseudoStoic(userText, rawT)
  if (stoic > 0) add('conversational', stoic, `pseudo_stoic(+${stoic})`)

  const skeleton = classifySkeleton(userText, rawT, profile, allowlist)
  if (skeleton.split('+').includes('recap')) add('window', 1.5, 'recap_skeleton(+1.5)')

  const open8 = extractOpening8(rawT)
  const tailTag = extractTailTag(rawT)
  if (Array.isArray(recentWindow) && recentWindow.length > 0) {
    if (recentWindow.some(r => r.opening8 && open8 && jaccardOverlap(r.opening8, open8) >= 0.6)) {
      add('window', 1.8, 'window_opening_repeat(+1.8)')
    }
    if (tailTag.length >= 3 && !allowSet.has(tailTag) && recentWindow.some(r => r.tailTag === tailTag)) {
      add('window', 1.2, `window_tail_repeat:${tailTag}(+1.2)`)
    }
    if (skeleton !== 'plain' && recentWindow.filter(r => r.skeleton === skeleton).length >= 2) {
      add('window', 1.5, `window_skeleton_repeat:${skeleton}(+1.5)`)
    }
    // 连着三轮都用问句收尾，像在做采访
    const endsWithQ = /[?？]\s*$/.test(stripEmotes(rawT).trim())
    if (endsWithQ && recentWindow.length >= 2 && recentWindow.slice(-2).every(r => r.endsWithQuestion === true)) {
      add('window', 1.5, 'window_question_streak(+1.5)')
    }
  }

  const opener = (profile.overRepresentedOpeners || [])
    .find(item => item?.term && !allowSet.has(item.term) && open8.startsWith(item.term))
  if (opener) {
    const w = Number(opener.weight ?? 1.0)
    add('dynamic', w, `dynamic_opener:${opener.term}(+${w})`)
  }

  return {
    score: round2(score),
    skeleton,
    reasons,
    personaElements,
    breakdown: {
      linguistic: round2(breakdown.linguistic),
      conversational: round2(breakdown.conversational),
      dynamic: round2(breakdown.dynamic),
      window: round2(breakdown.window),
    },
  }
}

export function compileProfileRegex(terms) {
  if (!terms?.length) return null
  return new RegExp(terms.map(escapeRe).join('|'))
}
