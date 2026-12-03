#!/usr/bin/env node
// 3-Way Position-Swapped Blind Judge (`eval/blind-judge.mjs`)
// Compares 3 arms on the SAME held-out prompts:
//   1. `raw`         : baseline persona prompt only
//   2. `action_only` : persona prompt + beforeGenerate action directive only
//   3. `full_plugin` : full `runGuarded` (action + Best-of-2 + hardStrip + scorer + intent-regen)
//
// Evaluates every pair TWICE (A/B swapped) using a cross-family Judge LLM (OpenAI-compatible API)
// across 3 dimensions: `answered` (答到问题), `anti_slop` (去八股), `persona_fidelity` (保人设).
//
// Usage:
//   GEN_API_BASE=... GEN_API_KEY=... GEN_MODEL=... \
//   JUDGE_API_BASE=... JUDGE_API_KEY=... JUDGE_MODEL=... \
//   node eval/blind-judge.mjs --prompts eval/heldout_prompts.jsonl --persona <persona.md>
//
// Offline dry-run (no API calls, verifies pipeline & swap logic):
//   node eval/blind-judge.mjs --dry-run

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAntiSlopPlugin } from '../adapters/dsh/index.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

async function callOpenAICompat({ apiBase, apiKey, model, messages, temperature = 0.7 }) {
  const url = `${String(apiBase).replace(/\/+$/, '')}/chat/completions`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({ model, messages, temperature }),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`)
  }
  const data = await res.json()
  return String(data?.choices?.[0]?.message?.content || '').trim()
}

export function buildJudgePrompt({ scene, userText, replyA, replyB, personaBrief = '' }) {
  const lines = [
    '你是一个严格的对话质量盲评裁判。下面有同一个用户输入的两条匿名候选回复（A 和 B），请分别从三个维度打 1-5 分，并给出整体胜者。',
    '',
  ]
  if (personaBrief) {
    lines.push(`【目标角色基准（用于评判 persona_fidelity）】\n${personaBrief.slice(0, 600)}`, '')
  }
  lines.push(
    `【场景】${scene}`,
    `【用户输入】${userText}`,
    `【回复 A】${replyA}`,
    `【回复 B】${replyB}`,
    '',
    '评分标准（1=很差，5=很好）：',
    '1. answered（答问准确度）：有没有直接回答用户的问题或接住话题？关键时间/数字/地点/事实是否准确？',
    '2. anti_slop（去八股度）：有没有套模板（复述+归档+尾缀找补）、滥用口癖/表情、装高冷短句或客服残余？越自然像真人越高分。',
    '3. persona_fidelity（角色辨识度）：对照目标角色基准，是否保留了角色的性格与鲜活感，而不是被洗成无菌白开水？',
    '',
    '只输出严格 JSON，不要任何多余文字：',
    '{"a":{"answered":1,"anti_slop":1,"persona_fidelity":1},"b":{"answered":1,"anti_slop":1,"persona_fidelity":1},"winner":"A|B|tie","reason":"一句话理由"}',
  )
  return lines.join('\n')
}

export function parseJudgeJson(raw) {
  const m = String(raw || '').match(/\{[\s\S]*\}/)
  if (!m) return null
  try {
    const obj = JSON.parse(m[0])
    const w = String(obj.winner || 'tie').toUpperCase()
    return {
      a: obj.a || {},
      b: obj.b || {},
      winner: w === 'A' ? 'A' : w === 'B' ? 'B' : 'tie',
      reason: String(obj.reason || ''),
    }
  } catch {
    return null
  }
}

// Reconcile two swapped runs: run1=(X as A, Y as B), run2=(Y as A, X as B)
export function reconcileSwappedJudgment(run1, run2) {
  if (!run1 || !run2) return { winner: 'tie', consistent: false, scoresX: null, scoresY: null }
  const w1 = run1.winner === 'A' ? 'X' : run1.winner === 'B' ? 'Y' : 'tie'
  const w2 = run2.winner === 'A' ? 'Y' : run2.winner === 'B' ? 'X' : 'tie'

  const avg = (v1, v2) => Number((((Number(v1) || 0) + (Number(v2) || 0)) / 2).toFixed(2))
  const scoresX = {
    answered: avg(run1.a?.answered, run2.b?.answered),
    anti_slop: avg(run1.a?.anti_slop, run2.b?.anti_slop),
    persona_fidelity: avg(run1.a?.persona_fidelity, run2.b?.persona_fidelity),
  }
  const scoresY = {
    answered: avg(run1.b?.answered, run2.a?.answered),
    anti_slop: avg(run1.b?.anti_slop, run2.a?.anti_slop),
    persona_fidelity: avg(run1.b?.persona_fidelity, run2.a?.persona_fidelity),
  }

  if (w1 === w2) return { winner: w1, consistent: true, scoresX, scoresY }
  if (w1 === 'tie' && w2 !== 'tie') return { winner: w2, consistent: true, scoresX, scoresY }
  if (w2 === 'tie' && w1 !== 'tie') return { winner: w1, consistent: true, scoresX, scoresY }
  // Direct contradiction (position bias detected) -> tie
  return { winner: 'tie', consistent: false, scoresX, scoresY }
}

async function runCli() {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const getArg = (flag, def) => {
    const i = args.indexOf(flag)
    return i >= 0 && args[i + 1] ? args[i + 1] : def
  }

  const promptsPath = path.resolve(getArg('--prompts', path.join(__dirname, 'heldout_prompts.jsonl')))
  const personaPath = getArg('--persona', '')
  const outPath = path.resolve(getArg('--out', path.join(__dirname, 'blind_eval_report.json')))
  const dataDir = path.resolve(getArg('--data', path.join(__dirname, '..', 'data')))

  const items = fs.readFileSync(promptsPath, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(l => JSON.parse(l))

  const personaText = personaPath && fs.existsSync(personaPath)
    ? fs.readFileSync(personaPath, 'utf8').split(/\r?\n/).filter(l => !l.trimStart().startsWith('>')).join('\n')
    : '你是一个熟人风格的中文聊天伙伴，自然、直接、有自己的个性。'

  const genCfg = {
    apiBase: process.env.GEN_API_BASE || '',
    apiKey: process.env.GEN_API_KEY || '',
    model: process.env.GEN_MODEL || '',
  }
  const judgeCfg = {
    apiBase: process.env.JUDGE_API_BASE || '',
    apiKey: process.env.JUDGE_API_KEY || '',
    model: process.env.JUDGE_MODEL || '',
  }

  if (!dryRun && (!genCfg.apiBase || !genCfg.model || !judgeCfg.apiBase || !judgeCfg.model)) {
    console.error('Missing env vars. Set GEN_API_BASE, GEN_API_KEY, GEN_MODEL, JUDGE_API_BASE, JUDGE_API_KEY, JUDGE_MODEL (or run with --dry-run).')
    process.exit(1)
  }

  // Use isolated temp state for eval so production sliding window is untouched
  const evalDataDir = path.join(dataDir, '_eval_tmp')
  fs.mkdirSync(evalDataDir, { recursive: true })
  for (const f of ['slop-profile.json', 'positive-examples.json', 'negative-cases.json']) {
    const src = path.join(dataDir, f)
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(evalDataDir, f))
  }
  const plugin = createAntiSlopPlugin({ dataDir: evalDataDir })

  const genCall = async ({ system, user, temperature = 0.8 }) => {
    if (dryRun) {
      if (system.includes('本轮表达节奏')) return `[mock-guided] 直接回你：${user.slice(0, 18)}，这事挺有意思。`
      return `[mock-raw] 哼，本喵记进小本本了，${user.slice(0, 14)}。[表情:哼]`
    }
    return callOpenAICompat({
      ...genCfg,
      temperature,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    })
  }

  const judgeCall = async ({ scene, userText, replyA, replyB }) => {
    if (dryRun) {
      const aBad = replyA.includes('本喵')
      const bBad = replyB.includes('本喵')
      const winner = aBad && !bBad ? 'B' : !aBad && bBad ? 'A' : 'tie'
      return {
        a: { answered: 4, anti_slop: aBad ? 2 : 5, persona_fidelity: 4 },
        b: { answered: 4, anti_slop: bBad ? 2 : 5, persona_fidelity: 4 },
        winner,
        reason: 'dry-run mock judgment',
      }
    }
    const raw = await callOpenAICompat({
      ...judgeCfg,
      temperature: 0.1,
      messages: [{ role: 'user', content: buildJudgePrompt({ scene, userText, replyA, replyB, personaBrief: personaText }) }],
    })
    return parseJudgeJson(raw)
  }

  const pairsToJudge = [
    ['raw', 'action_only'],
    ['raw', 'full_plugin'],
    ['action_only', 'full_plugin'],
  ]
  const summary = {}
  for (const [x, y] of pairsToJudge) {
    summary[`${x}_vs_${y}`] = { xWins: 0, yWins: 0, ties: 0, positionInconsistent: 0 }
  }
  const records = []

  for (const item of items) {
    const scene = item.scene || 'private_chat'
    const sessionId = item.sessionId || `eval-${item.id || records.length}`
    const userText = item.user

    // Arm 1: raw
    const t0 = Date.now()
    const rawReply = await genCall({ system: personaText, user: userText, temperature: 0.8 })
    const rawMs = Date.now() - t0

    // Arm 2: action_only
    const t1 = Date.now()
    const pre = plugin.beforeGenerate({ scene, userText, sessionId })
    const actionReply = await genCall({
      system: pre.directive ? `${personaText}\n\n${pre.directive}` : personaText,
      user: userText,
      temperature: 0.8,
    })
    const actionMs = Date.now() - t1

    // Arm 3: full_plugin
    const t2 = Date.now()
    const fullRes = await plugin.runGuarded({
      scene,
      userText,
      sessionId,
      generateFn: ({ directive, temperature }) => genCall({
        system: directive ? `${personaText}\n\n${directive}` : personaText,
        user: userText,
        temperature: temperature ?? 0.8,
      }),
    })
    const fullMs = Date.now() - t2

    const replies = { raw: rawReply, action_only: actionReply, full_plugin: fullRes.text }
    const judgments = {}

    for (const [x, y] of pairsToJudge) {
      const r1 = await judgeCall({ scene, userText, replyA: replies[x], replyB: replies[y] })
      const r2 = await judgeCall({ scene, userText, replyA: replies[y], replyB: replies[x] })
      const rec = reconcileSwappedJudgment(r1, r2)
      judgments[`${x}_vs_${y}`] = rec
      const bucket = summary[`${x}_vs_${y}`]
      if (rec.winner === 'X') bucket.xWins++
      else if (rec.winner === 'Y') bucket.yWins++
      else bucket.ties++
      if (!rec.consistent) bucket.positionInconsistent++
    }

    records.push({
      id: item.id,
      scene,
      user: userText,
      replies,
      meta: {
        rawMs,
        actionMs,
        fullMs,
        fullRegenerated: fullRes.regenerated,
        fullScore: fullRes.score,
        fullActionId: fullRes.actionId,
      },
      judgments,
    })
  }

  const report = {
    evaluatedAt: new Date().toISOString(),
    dryRun,
    ...(dryRun ? { warning: 'SYNTHETIC_DRY_RUN_ONLY: fake heuristic judge used for pipeline smoke test; NEVER cite as real evaluation evidence.' } : {}),
    totalPrompts: items.length,
    summary,
    records,
  }
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8')
  console.log(`[blind-judge] completed ${items.length} prompts (dryRun=${dryRun})`)
  console.log(JSON.stringify(summary, null, 2))
  console.log(`[blind-judge] detailed report -> ${outPath}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  runCli().catch(err => {
    console.error('[blind-judge] error:', err)
    process.exit(1)
  })
}
