#!/usr/bin/env node
// 人设卡检查：跳过 > 开头的注释行，标出没删的修改备注、prompt 里的禁用词清单、
// 工具说明混写、篇幅过长、写死模型名这几类问题

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export function lintPersonaText(rawText) {
  const lines = String(rawText || '').split(/\r?\n/)
  const activeLines = []
  lines.forEach((line, idx) => {
    if (!line.trimStart().startsWith('>')) {
      activeLines.push({ lineNo: idx + 1, text: line })
    }
  })

  const fullActive = activeLines.map(x => x.text).join('\n')
  const findings = []

  // （调整：…）这种备注没放进注释行的话，会原样喂给模型
  const metaNoteRe = /[（(]\s*(?:调整|新增|修改|注|注意|旧版|更新)[：:]/
  for (const { lineNo, text } of activeLines) {
    if (metaNoteRe.test(text)) {
      findings.push({
        severity: 'HIGH',
        code: 'EXPOSED_META_NOTE',
        line: lineNo,
        message: '裸露的人类修改备注会被直接喂给模型，建议删除或移至 `>` 注释行。',
        snippet: text.trim().slice(0, 90),
      })
    }
  }

  // 在 prompt 里点名禁用词，反而等于提醒模型去用
  const negCueRe = /(?:不用|不要用|别用|少拿|别拿|不许用|禁止用|不要说)[^。\n]{0,30}[「“"『][^」”"』]{1,12}[」”"』]/
  for (const { lineNo, text } of activeLines) {
    if (negCueRe.test(text)) {
      const quoted = text.match(/[「“"『][^」”"』]{1,12}[」”"』]/g) || []
      if (quoted.length >= 2) {
        findings.push({
          severity: 'MEDIUM',
          code: 'PINK_ELEPHANT_BANLIST',
          line: lineNo,
          message: `生成 Prompt 内直接列举了 ${quoted.length} 个禁用词/句，易触发粉红色大象效应；建议移至插件本地门控层。`,
          snippet: text.trim().slice(0, 90),
        })
      }
    }
  }

  const sopRe = /(?:fatfish_memory|action\s*填|recall|remember|retract|expand|json|tool|MCP|工具确实查到|最多能看\s*\d+\s*张)/i
  const sopLines = activeLines.filter(x => sopRe.test(x.text))
  if (sopLines.length >= 3) {
    findings.push({
      severity: 'MEDIUM',
      code: 'TOOL_SOP_MIXED',
      line: sopLines[0].lineNo,
      message: `检测到 ${sopLines.length} 行工具/记忆操作手册混写在核心人格卡中，建议拆出至独立工具指令层以减少闲聊时的汇报腔。`,
      snippet: sopLines[0].text.trim().slice(0, 90),
    })
  }

  const charCount = fullActive.replace(/\s+/g, '').length
  if (charCount > 2500) {
    findings.push({
      severity: 'LOW',
      code: 'PERSONA_BLOAT',
      line: 1,
      message: `有效人设正文字数偏长（${charCount} 字），容易导致规则注意力稀释或相互打架；建议精简核心人格至 1500 字以内。`,
      snippet: `total_chars=${charCount}`,
    })
  }

  const modelRe = /底层模型是\s*(DeepSeek|GPT|Claude|Gemini|Qwen|Llama)/i
  for (const { lineNo, text } of activeLines) {
    if (modelRe.test(text)) {
      findings.push({
        severity: 'LOW',
        code: 'HARDCODED_MODEL_IDENTITY',
        line: lineNo,
        message: '人格卡中写死了底层模型名称，切换 API/模型时可能引发设定冲突。',
        snippet: text.trim().slice(0, 90),
      })
    }
  }

  return {
    charCount,
    activeLineCount: activeLines.length,
    findings,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const filePath = process.argv[2]
  if (!filePath) {
    console.error('Usage: node offline/persona-lint.mjs <path-to-persona.md>')
    process.exit(1)
  }
  const text = fs.readFileSync(filePath, 'utf8')
  const res = lintPersonaText(text)
  console.log(`[persona-lint] file=${path.basename(filePath)} activeChars=${res.charCount} findings=${res.findings.length}`)
  for (const f of res.findings) {
    console.log(`  [${f.severity}] L${f.line} ${f.code}: ${f.message}`)
    console.log(`     > ${f.snippet}`)
  }
}
