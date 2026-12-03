#!/usr/bin/env node
// Calibrates `local-scorer.mjs` on bad_cases.jsonl (recall) & good_cases.jsonl (false-positive rate <= 5%)

import fs from 'node:fs'
import path from 'node:path'
import { scoreReply } from '../core/local-scorer.mjs'

function readJsonl(p) {
  return fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l))
}

const args = process.argv.slice(2)
const profilePath = args[0] || path.resolve('data/slop-profile.json')
const badPath = args[1] || path.resolve('eval/bad_cases.jsonl')
const goodPath = args[2] || path.resolve('eval/good_cases.jsonl')

const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'))
const badCases = readJsonl(badPath)
const goodCases = readJsonl(goodPath)

const badScores = badCases.map(c => ({ ...c, res: scoreReply({ userText: c.user, botText: c.bot, profile }) }))
const goodScores = goodCases.map(c => ({ ...c, res: scoreReply({ userText: c.user, botText: c.bot, profile }) }))

console.log(`Loaded profile (${profilePath}), bad=${badCases.length}, good=${goodCases.length}\n`)
console.log('Threshold | Bad Recall | Good FP Rate')
console.log('----------|------------|-------------')
for (const th of [2.0, 2.5, 3.0, 3.5, 4.0, 4.5]) {
  const recall = badScores.filter(x => x.res.score >= th).length / badScores.length
  const fp = goodScores.filter(x => x.res.score >= th).length / goodScores.length
  console.log(`   ${th.toFixed(1)}    |   ${(recall * 100).toFixed(1)}%   |    ${(fp * 100).toFixed(1)}%`)
}

const fpList = goodScores.filter(x => x.res.score >= 3.5)
if (fpList.length) {
  console.log('\nGood cases flagged at threshold 3.5:')
  for (const x of fpList) {
    console.log(`  score=${x.res.score} [${x.res.reasons.join(', ')}] -> ${x.bot.slice(0, 80)}`)
  }
}
console.log('\nNote: bundled eval/bad_cases.jsonl and good_cases.jsonl are synthetic sanity fixtures, not real-world benchmark evidence.')
