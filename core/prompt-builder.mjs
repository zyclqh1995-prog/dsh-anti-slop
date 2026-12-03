// Strict Positive/Negative Prompt Isolation:
// - Online generation prompt receives ONLY positive action directives + positive examples.
// - Negative cases & slop reasons are ONLY injected into the intent-regeneration prompt
//   (and the rejected draft is NEVER passed back, preventing anchoring inertia).

let exampleCursor = 0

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
    lines.push(`【本轮表达节奏】${action.label}：${action.instruction}`)
  }
  const picked = pickRotatedExamples(positiveExamples, 2)
  if (picked.length) {
    lines.push('【自然口吻参考（只学节奏，不抄内容）】')
    for (const ex of picked) {
      lines.push(`- 对方：${String(ex.user || '').slice(0, 60)} -> 回复：${String(ex.bot || '').slice(0, 120)}`)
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
