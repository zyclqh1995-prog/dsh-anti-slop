// 拼给模型的提示。在线生成只放正向的动作和口吻参考；
// 反面例子和命中原因只在重写时给，而且不把被否掉的草稿传回去，免得模型照着改。

let exampleCursor = 0

// 用户还没填自己的口吻参考时用这几条兜底，都是随手说的大白话，不带任何角色设定
export const DEFAULT_NEUTRAL_EXAMPLES = [
  { bot: '听着就头大，要我早摆烂了。' },
  { bot: '不对吧，刚才好像不是这么说的。' },
  { bot: '没啥，就顺嘴一说。' },
  { bot: '我看着像排队排出来的名气，反正我懒得等。' },
  { bot: '不过说真的国际赛比赛是真的比国内的好看，竞技性很强，而且解说也比国内的解说好。' },
  { bot: '结案了，是我昨天晚上睡觉，然后谷歌相册把我照片都传到云空间里边了，我把这事给忘了。' },
]

// 每次轮着取几条，避免模型老盯着同两句学
function pickRotatedExamples(examples, maxCount = 2) {
  if (!Array.isArray(examples) || !examples.length) return []
  if (examples.length <= maxCount) return examples
  const out = []
  for (let i = 0; i < maxCount; i++) {
    out.push(examples[(exampleCursor + i) % examples.length])
  }
  exampleCursor = (exampleCursor + maxCount) % examples.length
  return out
}

export function buildGenerationDirective({ action, positiveExamples = [] }) {
  const lines = []
  if (action?.instruction) {
    lines.push(`这轮就当熟人随口聊天（${action.label}）：${action.instruction}`)
  }

  const hasUserExamples = Array.isArray(positiveExamples) && positiveExamples.length > 0
  const picked = pickRotatedExamples(hasUserExamples ? positiveExamples : DEFAULT_NEUTRAL_EXAMPLES, 2)
  if (picked.length) {
    lines.push(hasUserExamples
      ? '顺手参考这种松弛的说话节奏（只借感觉，别抄内容）：'
      : '顺手参考这种松弛的大白话节奏（只借感觉，别抄内容）：')
    for (const ex of picked) {
      const u = String(ex.user || '').trim().slice(0, 60)
      const b = String(ex.bot || '').trim().slice(0, 120)
      if (!b) continue
      lines.push(u ? `- 聊到「${u}」时，像这样自然接：${b}` : `- 平时随口说话可以像这样接：${b}`)
    }
  }
  return lines.join('\n')
}

export function buildIntentRegeneratePrompt({
  userText,
  factPoints = [],
  newAction,
  positiveExamples = [],
  negativeCases = [],
  hitReasons = [],
}) {
  const lines = [
    '请完全抛弃之前的草稿，仅根据下面的用户消息和核心事实，用自然熟人的口吻重新写一条回复。',
    '',
    `【用户消息】\n${userText}`,
  ]
  if (factPoints.length) {
    lines.push(`\n【必须保留的事实/要点（不可遗漏或篡改）】\n${factPoints.map(f => `- ${f}`).join('\n')}`)
  }
  if (newAction?.instruction) {
    lines.push(`\n【本次指定回应方式】${newAction.label}：${newAction.instruction}`)
  }
  if (hitReasons.length) {
    lines.push(`\n【需避开的模板痕迹】${hitReasons.join('、')}`)
  }
  if (positiveExamples.length) {
    lines.push('\n【自然正例】')
    for (const ex of pickRotatedExamples(positiveExamples, 2)) {
      lines.push(`- ${String(ex.bot || '').slice(0, 120)}`)
    }
  }
  if (negativeCases.length) {
    lines.push('\n【反面模板（严禁滑向这类骨架）】')
    for (const ex of negativeCases.slice(0, 2)) {
      lines.push(`- ${String(ex.bot || '').slice(0, 120)}`)
    }
  }
  lines.push('\n直接输出最终回复正文，不要任何解释或备选建议。')
  return lines.join('\n')
}
