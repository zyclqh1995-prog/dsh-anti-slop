import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import zlib from 'node:zlib'
import { createAntiSlopPlugin, extractCriticalFacts, apply as applyCordisPlugin } from '../adapters/dsh/index.mjs'
import { hardStrip } from '../core/hard-strip.mjs'
import { scorePseudoStoic, scoreReply } from '../core/local-scorer.mjs'
import { lintPersonaText } from '../offline/persona-lint.mjs'
import { decompressZstdFrames, discoverAndLoadHistory, discoverAndLoadHistoryAsync, mineInventory, parseDshSessionFile } from '../offline/mine-inventory.mjs'
import { reconcileSwappedJudgment } from '../eval/blind-judge.mjs'

test('hardStrip removes chatbot residue and chat markdown bold', () => {
  const raw = '真不是机器人，字打了删删了打。\n要是想语气再欠一点，可以用这句：爱信不信。'
  const res = hardStrip(raw, { stripMarkdownInChat: true })
  assert.equal(res.text, '真不是机器人，字打了删删了打。')
  assert.ok(res.stripped.includes('chatbot_residue'))

  const md = '我直接说：**选 1 和 2**，不要 3。'
  const res2 = hardStrip(md, { stripMarkdownInChat: true })
  assert.equal(res2.text, '我直接说：选 1 和 2，不要 3。')
})

test('scorePseudoStoic distinguishes real short replies from pseudo-stoic bursts', () => {
  const realShort = scorePseudoStoic('我们常去的那家拉面店今天怎么关门了？', '那家店关了？昨天我还路过呢。')
  assert.equal(realShort, 0)

  const fakeStoic = scorePseudoStoic(
    '今天加班到十二点被领导狠狠批评了一顿，真的好难受，完全不知道怎么调整情绪了。',
    '我认。你掂量。我不拦。'
  )
  assert.ok(fakeStoic >= 3.5, `Expected pseudo-stoic score >= 3.5, got ${fakeStoic}`)
})

test('group chat passes through, public comments run best-of-2', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-test-'))
  fs.writeFileSync(path.join(tmpDir, 'slop-profile.json'), JSON.stringify({
    overRepresentedSelfRefs: [{ term: '本喵', weight: 2.0 }],
    overRepresentedTails: [{ term: '[表情:哼]', weight: 1.0 }],
  }))
  const plugin = createAntiSlopPlugin({ dataDir: tmpDir })

  // Group tool bypass
  const gRes = await plugin.runGuarded({
    scene: 'group_tool',
    userText: '帮我查一下天气',
    generateFn: async () => '**今日晴**，22℃。',
  })
  assert.equal(gRes.bypassed, true)
  assert.equal(gRes.text, '**今日晴**，22℃。')

  // Public comment Best-of-2 picks cleaner candidate and writes dual logs
  let callIdx = 0
  const pRes = await plugin.runGuarded({
    scene: 'public_comment',
    userText: '这期视频讲了本地部署显存优化',
    generateFn: async ({ directive }) => {
      assert.ok(!directive.includes('本喵'), 'Online generation prompt must NOT include banned words')
      callIdx++
      return callIdx === 1
        ? '哼！本喵记进小本本了，回头提醒你！ [表情:哼]'
        : '显存那段确实讲透了，8G 卡也能照着试一把。'
    },
  })
  assert.equal(pRes.bypassed, false)
  assert.equal(pRes.regenerated, false)
  assert.equal(pRes.text, '显存那段确实讲透了，8G 卡也能照着试一把。')

  const rawLines = fs.readFileSync(path.join(tmpDir, 'logs', 'raw_outputs.jsonl'), 'utf8').trim().split('\n')
  const finalLines = fs.readFileSync(path.join(tmpDir, 'logs', 'final_outputs.jsonl'), 'utf8').trim().split('\n')
  assert.equal(rawLines.length, 2, 'Raw log must store both Best-of-2 candidates')
  assert.equal(finalLines.length, 1, 'Final log must store selected output')
})

test('persona lint flags edit notes and banned-word lists', () => {
  const sample = `> 注释行\n不要用「讲道理」「有一说一」垫话。\n允许偶尔带动作。**（调整：旧版是只说话不描写）**`
  const res = lintPersonaText(sample)
  const codes = res.findings.map(f => f.code)
  assert.ok(codes.includes('EXPOSED_META_NOTE'))
  assert.ok(codes.includes('PINK_ELEPHANT_BANLIST'))
})

test('empty candidate never wins best-of-2', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-empty-'))
  const plugin = createAntiSlopPlugin({ dataDir: tmpDir })
  let i = 0
  const res = await plugin.runGuarded({
    scene: 'public_comment',
    userText: '去江边走哪条路好',
    generateFn: async () => (++i === 1 ? '' : '走河边那条路。'),
  })
  assert.equal(res.text, '走河边那条路。')
})

test('best-of-2 survives one branch failing; failed regen keeps draft', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-fail-'))
  fs.writeFileSync(path.join(tmpDir, 'slop-profile.json'), JSON.stringify({
    overRepresentedSelfRefs: [{ term: '本鱼', weight: 2.5 }],
    overRepresentedTails: [{ term: '[表情:哼]', weight: 2.0 }],
  }))
  const plugin = createAntiSlopPlugin({ dataDir: tmpDir })

  // Best-of-2: branch 1 returns valid answer, branch 2 throws timeout
  let i = 0
  const r1 = await plugin.runGuarded({
    scene: 'public_comment',
    userText: '几点开始？',
    generateFn: async () => {
      i++
      if (i === 1) return '下午三点。'
      throw new Error('upstream timeout')
    },
  })
  assert.equal(r1.text, '下午三点。')

  // Regen throws -> falls back to selected draft
  const r2 = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'u-err',
    userText: '明天几点集合？',
    generateFn: async ({ isRegen }) => {
      if (isRegen) throw new Error('regen timeout')
      return '哼，本鱼记下了，明天下午三点集合。 [表情:哼]'
    },
  })
  assert.equal(r2.regenerated, false)
  assert.ok(r2.text.includes('下午三点'))

  // Regen drops critical time fact -> rejected, keeps draft
  const r3 = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'u-fact',
    userText: '明天几点集合？',
    generateFn: async ({ isRegen }) => {
      if (isRegen) return '明天准时集合就行。'
      return '哼，本鱼记下了，明天下午三点集合。 [表情:哼]'
    },
  })
  assert.equal(r3.regenerated, false)
  assert.ok(r3.text.includes('下午三点'))
})

test('private chat windows are per session', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-sess-'))
  const plugin = createAntiSlopPlugin({ dataDir: tmpDir })

  const u1 = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'user-A',
    userText: '几点开门？',
    generateFn: async () => '早上八点半开门。',
  })
  const u2 = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'user-B',
    userText: '几点开门？',
    generateFn: async () => '早上八点半开门。',
  })
  assert.equal(u1.score, 0)
  assert.equal(u2.score, 0, 'Different private chat users must not penalize each other')
})

test('factual questions skip playful actions', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-qa-'))
  const plugin = createAntiSlopPlugin({ dataDir: tmpDir })
  const pre = plugin.beforeGenerate({
    scene: 'private_chat',
    sessionId: 'u-qa',
    userText: '这家店明天几点开门？',
  })
  assert.equal(pre.isDirectQa, true)
  assert.equal(pre.action.id, 'direct_qa')
})

test('blind-judge reconciles consistent swaps and flags position bias', () => {
  const consistent = reconcileSwappedJudgment(
    { a: { answered: 4, anti_slop: 2, persona_fidelity: 4 }, b: { answered: 5, anti_slop: 5, persona_fidelity: 4 }, winner: 'B' },
    { a: { answered: 5, anti_slop: 5, persona_fidelity: 5 }, b: { answered: 4, anti_slop: 2, persona_fidelity: 3 }, winner: 'A' },
  )
  assert.equal(consistent.winner, 'Y')
  assert.equal(consistent.consistent, true)

  const biased = reconcileSwappedJudgment(
    { a: { answered: 5, anti_slop: 5, persona_fidelity: 5 }, b: { answered: 3, anti_slop: 3, persona_fidelity: 3 }, winner: 'A' },
    { a: { answered: 5, anti_slop: 5, persona_fidelity: 5 }, b: { answered: 3, anti_slop: 3, persona_fidelity: 3 }, winner: 'A' },
  )
  assert.equal(biased.winner, 'tie')
  assert.equal(biased.consistent, false)
})

test('open questions rotate, cn/arabic numerals match, stripped bold still counts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-audit4-'))
  fs.writeFileSync(path.join(tmpDir, 'slop-profile.json'), JSON.stringify({
    overRepresentedSelfRefs: [{ term: '本鱼', weight: 2.5 }],
    overRepresentedTails: [{ term: '[表情:哼]', weight: 2.0 }],
  }))
  const plugin = createAntiSlopPlugin({ dataDir: tmpDir })

  // Open discussion question should not be forced into direct_qa
  const preOpen = plugin.beforeGenerate({
    scene: 'public_comment',
    userText: '大家觉得今年手机电池都卷到 7000mAh 了，还有必要随身带充电宝吗？',
  })
  assert.equal(preOpen.isDirectQa, false)
  assert.notEqual(preOpen.action.id, 'direct_qa')

  // Chinese numeral "三点" preserved as Arabic "3 点" should be accepted in regen
  const rNum = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'u-num',
    userText: '明天几点集合？',
    generateFn: async ({ isRegen }) => {
      if (isRegen) return '明天下午 3 点集合，别迟到。'
      return '哼，本鱼记下了，明天下午三点集合。 [表情:哼]'
    },
  })
  assert.equal(rNum.regenerated, true)
  assert.equal(rNum.text, '明天下午 3 点集合，别迟到。')

  // Clean candidate beats originally-markdown-bold candidate in Best-of-2
  let idx = 0
  const rMd = await plugin.runGuarded({
    scene: 'public_comment',
    userText: '这期烤冷面翻车了',
    generateFn: async () => (++idx === 1 ? '酱料放咸了，**下次少放点**。' : '酱料放咸了，下次少放点。'),
  })
  assert.equal(rMd.score, 0)
  assert.ok(!rMd.reasons.includes('stripped_markdown_bold(+0.5)'))
})

test('regen rejected when numbers, times or places change', async () => {
  assert.deepEqual(extractCriticalFacts('二十五元'), ['25元'])
  assert.deepEqual(extractCriticalFacts('下午三点半'), ['下午3点半'])

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-r2-'))
  fs.writeFileSync(path.join(tmpDir, 'slop-profile.json'), JSON.stringify({
    overRepresentedSelfRefs: [{ term: '本鱼', weight: 2.5 }],
    overRepresentedTails: [{ term: '[表情:哼]', weight: 2.0 }],
  }))
  const plugin = createAntiSlopPlugin({ dataDir: tmpDir })

  // 3元 -> 13元 must be rejected
  const rPrice = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'r2-price',
    userText: '这个多少钱？',
    extractFactsFn: async () => ['3元'],
    generateFn: async ({ isRegen }) => isRegen ? '13元。' : '哼，本鱼查到了，3元。 [表情:哼]',
  })
  assert.equal(rPrice.regenerated, false)
  assert.ok(rPrice.text.includes('3元'))

  // 下午三点半 -> 上午三点 must be rejected
  const rTime = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'r2-time',
    userText: '几点开会？',
    extractFactsFn: async () => ['下午三点半'],
    generateFn: async ({ isRegen }) => isRegen ? '上午三点开会。' : '哼，本鱼记下了，下午三点半开会。 [表情:哼]',
  })
  assert.equal(rTime.regenerated, false)
  assert.ok(rTime.text.includes('下午三点半'))

  // 东门集合 -> 西门集合 must be rejected via caller requiredFacts
  const rPlace = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'r2-place',
    userText: '在哪集合？',
    extractFactsFn: async () => ['东门集合'],
    generateFn: async ({ isRegen }) => isRegen ? '西门集合。' : '哼，本鱼记下了，东门集合。 [表情:哼]',
  })
  assert.equal(rPlace.regenerated, false)
  assert.ok(rPlace.text.includes('东门集合'))
})

test('no sessionId = no window; residue-only reply dropped; lone emoji ok', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-r2edge-'))
  const plugin = createAntiSlopPlugin({ dataDir: tmpDir })

  // Omitted sessionId in private_chat does not cross-penalize
  const a = await plugin.runGuarded({
    scene: 'private_chat',
    userText: '几点开门？',
    generateFn: async () => '早上八点半开门。',
  })
  const b = await plugin.runGuarded({
    scene: 'private_chat',
    userText: '几点开门？',
    generateFn: async () => '早上八点半开门。',
  })
  assert.equal(a.score, 0)
  assert.equal(b.score, 0)

  // Pure chatbot residue is discarded rather than resurrected
  let i = 0
  const rResidue = await plugin.runGuarded({
    scene: 'public_comment',
    userText: '帮我看下',
    generateFn: async () => (++i === 1 ? '\n希望能帮到你。' : '看完了，没问题。'),
  })
  assert.equal(rResidue.text, '看完了，没问题。')

  // Standalone emoji confirmation "👌" is accepted
  const rEmoji = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'u-emoji',
    userText: '就这么定了',
    generateFn: async () => '👌',
  })
  assert.equal(rEmoji.text, '👌')
})

test('host adapter: shadow mode only observes, active mode injects', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-cordis-'))
  const fbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-fb-'))
  fs.writeFileSync(path.join(fbDir, 'slop-profile.json'), JSON.stringify({
    version: 1,
    overRepresentedSelfRefs: [{ term: '本喵', weight: 2.0 }],
  }))
  // Intentionally do not write slop-profile.json into tmpDir -> verifies cold-install fallbackDataDir

  const listeners = {}
  let registeredCtx = null
  const mockSession = {
    id: 'sess-real-001',
    meta: { conversationType: 'private' },
    messages: [{ role: 'assistant', content: '上一轮的旧回复。' }],
  }
  const mockAgent = {
    session: mockSession,
    ctx: {
      systemPrompt: {
        context: (def) => {
          registeredCtx = def
          return () => { registeredCtx = null }
        },
      },
    },
  }
  const mockCtx = {
    agents: { list: () => [mockAgent] },
    on: (ev, fn) => {
      if (!listeners[ev]) listeners[ev] = []
      listeners[ev].push(fn)
      return () => {}
    },
  }

  // Shadow mode: tool-only step + no new assistant reply must be skipped (no mispaired log)
  const disposeShadow = applyCordisPlugin(mockCtx, { enabled: true, shadowMode: true, dataDir: tmpDir, fallbackDataDir: fbDir, personaId: 'default' })
  assert.ok(registeredCtx, 'Cordis adapter must attach systemPrompt.context')
  assert.equal(typeof mockCtx.antiSlop?.runGuarded, 'function', 'Host ctx.antiSlop.runGuarded must be exposed')

  for (const fn of listeners['agent/pre-step']) {
    await fn({ agent: mockAgent, messages: [{ role: 'user', content: '查天气' }, { role: 'tool', content: '工具返回内容' }] }, async () => undefined)
  }
  // Turn ends without any new assistant message appended -> must not grab "上一轮的旧回复。"
  for (const fn of listeners['session/event']) {
    fn(mockSession, { type: 'turn/end' })
  }
  assert.equal(fs.existsSync(path.join(tmpDir, 'logs', 'shadow_audit.jsonl')), false, 'Turn without new assistant reply must not log stale reply')

  // Normal turn in shadow mode: prompt stays empty, new reply scored via cold-install fallback profile
  for (const fn of listeners['agent/pre-step']) {
    await fn({ agent: mockAgent, messages: [{ role: 'user', content: '今天下班淋成落汤鸡了' }] }, async () => undefined)
  }
  assert.equal(registeredCtx.text(), '', 'Pure shadowMode must NOT mutate systemPrompt')
  mockSession.messages.push({ role: 'assistant', content: '哼，本喵记进小本本了！ [表情:哼]' })
  for (const fn of listeners['session/event']) {
    fn(mockSession, { type: 'turn/end' })
  }

  const auditLines = fs.readFileSync(path.join(tmpDir, 'logs', 'shadow_audit.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
  assert.equal(auditLines.length, 1)
  assert.equal(auditLines[0].sessionId, 'sess-real-001')
  assert.equal(auditLines[0].user, '今天下班淋成落汤鸡了')
  assert.equal(auditLines[0].wouldTriggerRegen, true)
  disposeShadow()
  assert.equal(registeredCtx, null)

  // Active mode (shadowMode: false): injects positive action directive into systemPrompt
  listeners['agent/pre-step'] = []
  listeners['session/event'] = []
  const disposeActive = applyCordisPlugin(mockCtx, { enabled: true, shadowMode: false, dataDir: tmpDir, personaId: 'dafeiyu' })
  for (const fn of listeners['agent/pre-step']) {
    await fn({ agent: mockAgent, messages: [{ role: 'user', content: '今天下班淋成落汤鸡了' }] }, async () => undefined)
  }
  assert.ok(registeredCtx.text().includes('这轮就当熟人随口聊天'), 'Active mode must inject positive action directive')
  disposeActive()
})

test('regen rejected on price swap, date flip, sign flip', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-r3-'))
  fs.writeFileSync(path.join(tmpDir, 'slop-profile.json'), JSON.stringify({
    overRepresentedSelfRefs: [{ term: '本鱼', weight: 2.5 }],
    overRepresentedTails: [{ term: '[表情:哼]', weight: 2.0 }],
  }))
  const plugin = createAntiSlopPlugin({ dataDir: tmpDir })

  // 原价30元，现价20元 -> 原价20元，现价30元 must be rejected
  const rSwap = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'r3-swap',
    userText: '这件衣服多少钱？',
    generateFn: async ({ isRegen }) => isRegen ? '原价20元，现价30元。' : '哼，本鱼查到了，原价30元，现价20元。 [表情:哼]',
  })
  assert.equal(rSwap.regenerated, false)
  assert.ok(rSwap.text.includes('原价30元，现价20元'))

  // 明天下午三点 -> 昨天下午三点 must be rejected
  const rDate = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'r3-date',
    userText: '什么时候开会？',
    generateFn: async ({ isRegen }) => isRegen ? '昨天下午三点。' : '哼，本鱼记下了，明天下午三点。 [表情:哼]',
  })
  assert.equal(rDate.regenerated, false)
  assert.ok(rDate.text.includes('明天下午三点'))

  // 气温-3度 -> 气温3度 must be rejected
  const rNeg = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'r3-neg',
    userText: '外面多少度？',
    generateFn: async ({ isRegen }) => isRegen ? '气温3度。' : '哼，本鱼看了，气温-3度。 [表情:哼]',
  })
  assert.equal(rNeg.regenerated, false)
  assert.ok(rNeg.text.includes('-3度'))
})

test('startup mining reads .zstd sessions and builds a profile', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-zstd-'))
  const histDir = path.join(tmpRoot, 'custom-history')
  const dataDir = path.join(tmpRoot, 'runtime-data')
  const emptyDshHome = path.join(tmpRoot, 'empty-dsh-home')
  fs.mkdirSync(histDir, { recursive: true })
  fs.mkdirSync(emptyDshHome, { recursive: true })

  // Build a real-format DSH v4 session JSONL compressed with zstd (12 pairs)
  const events = [{ type: 'session', version: 4, id: 'zstd-sess-1' }]
  for (let i = 1; i <= 12; i++) {
    events.push({ type: 'user/message', seq: i * 2, data: { role: 'user', content: [{ type: 'text', text: `今天天气怎么样第${i}次` }] } })
    events.push({
      type: 'assistant/message',
      seq: i * 2 + 1,
      data: {
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: '本狗秘密思考内容不应被挖掘进词表' },
            { type: 'text', text: `哼，本喵刚吃完小鱼干，今天第${i}次晴天呢！ [表情:喵]` },
          ],
        },
      },
    })
  }
  const jsonl = events.map(e => JSON.stringify(e)).join('\n') + '\n'
  fs.writeFileSync(path.join(histDir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(jsonl, 'utf8')))

  const mockCtx = { agents: { list: () => [] }, on: () => () => {} }
  const dispose = applyCordisPlugin(mockCtx, {
    enabled: true,
    shadowMode: true,
    autoMineOnStart: true,
    bootstrapDelayMs: 20,
    historySources: [histDir],
    dshHome: emptyDshHome,
    dataDir,
  })

  await new Promise(r => setTimeout(r, 120))
  dispose()

  const profilePath = path.join(dataDir, 'slop-profile.json')
  assert.ok(fs.existsSync(profilePath), 'slop-profile.json should be auto-mined on startup')
  const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'))
  const selfRefs = profile.overRepresentedSelfRefs.map(x => x.term)
  const tails = profile.overRepresentedTails.map(x => x.term)
  assert.ok(selfRefs.includes('本喵'), 'Should auto-discover 本喵 from zstd history')
  assert.ok(!selfRefs.includes('本狗'), 'Must ignore reasoning blocks inside assistant/message')
  assert.ok(!tails.includes('[表情:喵]'), 'Must NOT treat DSH [表情:...] sticker tags as slop tails')
  assert.ok(fs.existsSync(path.join(dataDir, '候选好回复.md')), 'Should generate Notepad-friendly 候选好回复.md')
  assert.ok(fs.existsSync(path.join(dataDir, '我的口吻参考.md')), 'Should generate Notepad-friendly 我的口吻参考.md')

  // Verify Notepad-edited 我的口吻参考.md takes effect immediately without touching JSON
  fs.writeFileSync(path.join(dataDir, '我的口吻参考.md'), '# 我的口吻参考\n> 注释\n- 行，那我不动它了。\n- 对方：午饭吃啥 -> 回复：楼下牛肉面凑合一下得了。\n', 'utf8')
  const p2 = createAntiSlopPlugin({ dataDir })
  const pre = p2.beforeGenerate({ scene: 'private_chat', sessionId: 'u-md', userText: '今天真累' })
  assert.ok(pre.directive.includes('行，那我不动它了。'))
  assert.ok(pre.directive.includes('楼下牛肉面凑合一下得了。'))
})

test('settings bridge works and rejects non-loopback / cross-origin', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-web-'))
  const routes = {}
  const mockCtx = {
    agents: { list: () => [] },
    on: () => () => {},
    inject: (_deps, cb) => cb({
      effect: (fn) => fn(),
      webServer: {
        register: ({ path: p, handler }) => {
          routes[p] = handler
          return () => { delete routes[p] }
        },
      },
    }),
  }

  const dispose = applyCordisPlugin(mockCtx, { enabled: true, shadowMode: true, autoMineOnStart: false, dataDir: tmpDir })
  assert.ok(routes['/api/dsh-anti-slop/status'])
  assert.ok(routes['/api/dsh-anti-slop/mutate'])

  const invoke = async (routePath, { method = 'GET', ip = '127.0.0.1', headers = {}, body = null } = {}) => {
    let statusCode = 0
    let rawOut = ''
    const req = {
      method,
      socket: { remoteAddress: ip },
      headers,
      on: (ev, cb) => {
        if (ev === 'data' && body != null) cb(Buffer.from(JSON.stringify(body), 'utf8'))
        if (ev === 'end') cb()
      },
    }
    const res = {
      writeHead: (code) => { statusCode = code },
      end: (str) => { rawOut = str },
    }
    await routes[routePath](req, res)
    return { statusCode, json: JSON.parse(rawOut) }
  }

  // Non-loopback blocked
  const blocked = await invoke('/api/dsh-anti-slop/status', { ip: '192.168.1.50' })
  assert.equal(blocked.statusCode, 403)

  // Status returns initial shadowMode: true
  const st1 = await invoke('/api/dsh-anti-slop/status')
  assert.equal(st1.statusCode, 200)
  assert.equal(st1.json.value.shadowMode, true)

  // Cross-origin POST blocked
  const csrf = await invoke('/api/dsh-anti-slop/mutate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', host: '127.0.0.1:3000', origin: 'https://evil.example' },
    body: { action: 'set_shadow_mode', shadowMode: false },
  })
  assert.equal(csrf.statusCode, 403)

  // Valid toggle + add_example + lint_persona
  const okHeaders = { 'content-type': 'application/json', host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' }
  const toggled = await invoke('/api/dsh-anti-slop/mutate', {
    method: 'POST',
    headers: okHeaders,
    body: { action: 'set_shadow_mode', shadowMode: false },
  })
  assert.equal(toggled.statusCode, 200)
  assert.equal(toggled.json.value.shadowMode, false)

  const added = await invoke('/api/dsh-anti-slop/mutate', {
    method: 'POST',
    headers: okHeaders,
    body: { action: 'add_example', text: '行，那就这么定。' },
  })
  assert.ok(added.json.value.selectedExamples.includes('行，那就这么定。'))

  const linted = await invoke('/api/dsh-anti-slop/mutate', {
    method: 'POST',
    headers: okHeaders,
    body: { action: 'lint_persona', text: '测试人设。（调整：旧版是xxx）' },
  })
  assert.equal(linted.json.lint.findings[0].code, 'EXPOSED_META_NOTE')

  dispose()
})

test('audit works with assistant/message + turn/end events', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-realhost-'))
  const listeners = {}
  // Real DSH Session has deriveMessages(), not .messages array
  const realShapeSession = {
    id: 'real-dsh-sess-9',
    meta: { conversationType: 'private' },
    deriveMessages: () => [],
  }
  const mockAgent = {
    session: realShapeSession,
    ctx: { systemPrompt: { context: () => () => {} } },
  }
  const mockCtx = {
    agents: { list: () => [mockAgent] },
    on: (ev, fn) => {
      if (!listeners[ev]) listeners[ev] = []
      listeners[ev].push(fn)
      return () => {}
    },
  }

  const dispose = applyCordisPlugin(mockCtx, { enabled: true, shadowMode: true, autoMineOnStart: false, dataDir: tmpDir })
  for (const fn of listeners['agent/pre-step']) {
    await fn({ agent: mockAgent, messages: [{ role: 'user', content: '几点开门？' }] }, async () => undefined)
  }
  // Real DSH emits assistant/message with reasoning + text, then turn/end with turn/reason only
  for (const fn of listeners['session/event']) {
    fn(realShapeSession, {
      type: 'assistant/message',
      data: {
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: '内部思考' },
            { type: 'text', text: '九点开门。' },
          ],
        },
      },
    })
  }
  for (const fn of listeners['session/event']) {
    fn(realShapeSession, { type: 'turn/end', data: { turn: 1, reason: 'stop' } })
  }
  dispose()

  const auditPath = path.join(tmpDir, 'logs', 'shadow_audit.jsonl')
  assert.ok(fs.existsSync(auditPath), 'shadow_audit.jsonl must be written under real DSH event contract')
  const rows = fs.readFileSync(auditPath, 'utf8').trim().split('\n').map(l => JSON.parse(l))
  assert.equal(rows.length, 1)
  assert.equal(rows[0].user, '几点开门？')
  assert.equal(rows[0].bot, '九点开门。')
})

test('custom-only sources, example rotation, negation guard', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-r4-'))
  const fishDir = path.join(tmpRoot, 'fish')
  const fakeDshHome = path.join(tmpRoot, 'dsh-home')
  const catDir = path.join(fakeDshHome, 'sessions', 'cat')
  const dataDir = path.join(tmpRoot, 'data')
  fs.mkdirSync(fishDir, { recursive: true })
  fs.mkdirSync(catDir, { recursive: true })

  // Fish history in custom dir vs Cat history in default DSH_HOME/sessions
  const mkJsonl = (selfRef) => {
    const evs = [{ type: 'session', version: 4, id: `s-${selfRef}` }]
    for (let i = 1; i <= 12; i++) {
      evs.push({ type: 'user/message', seq: i * 2, data: { role: 'user', content: [{ type: 'text', text: `聊聊第${i}次` }] } })
      evs.push({ type: 'assistant/message', seq: i * 2 + 1, data: { message: { role: 'assistant', content: [{ type: 'text', text: `${selfRef}觉得第${i}次挺稳的。` }] } } })
    }
    return evs.map(e => JSON.stringify(e)).join('\n') + '\n'
  }
  fs.writeFileSync(path.join(fishDir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(mkJsonl('本鲸'), 'utf8')))
  fs.writeFileSync(path.join(catDir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(mkJsonl('本喵'), 'utf8')))

  const mockCtx = { agents: { list: () => [] }, on: () => () => {} }
  const dispose = applyCordisPlugin(mockCtx, {
    enabled: true,
    shadowMode: true,
    autoMineOnStart: false,
    onlyCustomSources: true,
    historySources: [fishDir],
    dshHome: fakeDshHome,
    dataDir,
  })
  const mined = await mockCtx.antiSlop.remine()
  dispose()
  const selfRefs = mined.profile.overRepresentedSelfRefs.map(x => x.term)
  assert.ok(selfRefs.includes('本鲸'), 'Should mine custom fish dir')
  assert.ok(!selfRefs.includes('本喵'), 'Must NOT mix other persona from default DSH_HOME/sessions when onlyCustomSources=true')

  // Example rotation: 3 examples -> 3rd example appears across consecutive turns
  fs.writeFileSync(path.join(dataDir, '我的口吻参考.md'), '- 范例一自然回答。\n- 范例二自然回答。\n- 范例三自然回答。\n', 'utf8')
  const plugin = createAntiSlopPlugin({ dataDir })
  const d1 = plugin.beforeGenerate({ scene: 'private_chat', sessionId: 'rot', userText: '今天真累' }).directive
  const d2 = plugin.beforeGenerate({ scene: 'private_chat', sessionId: 'rot', userText: '今天真累' }).directive
  assert.ok((d1 + '\n' + d2).includes('范例三自然回答。'), '3rd voice example must rotate into generation directive')

  // Negation inversion blocked: 东门集合 -> 不要在东门集合
  fs.writeFileSync(path.join(dataDir, 'slop-profile.json'), JSON.stringify({
    overRepresentedSelfRefs: [{ term: '本鱼', weight: 4.5 }],
  }))
  const rNeg = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'r4-neg',
    userText: '在哪集合？',
    extractFactsFn: async () => ['东门集合'],
    generateFn: async ({ isRegen }) => isRegen ? '不要在东门集合。' : '哼，本鱼记下了，东门集合。',
  })
  assert.equal(rNeg.regenerated, false)
  assert.ok(rNeg.text.includes('东门集合') && !rNeg.text.includes('不要'))
})

test('keep old profile on empty scan; block cancel/fee changes; skip aborted turns', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-r5-'))
  const techDir = path.join(tmpRoot, 'tech-only')
  const dataDir = path.join(tmpRoot, 'data')
  fs.mkdirSync(techDir, { recursive: true })
  fs.mkdirSync(dataDir, { recursive: true })

  // Pre-seed an existing profile
  fs.writeFileSync(path.join(dataDir, 'slop-profile.json'), JSON.stringify({
    version: 1,
    overRepresentedSelfRefs: [{ term: '本鱼', weight: 4.5 }],
  }))

  // 10 pure tech/code pairs -> analyzedSample=0 -> must preserve existing slop-profile.json
  const techLines = []
  for (let i = 1; i <= 12; i++) {
    techLines.push(JSON.stringify({ user: `帮我看下 store.json 第 ${i} 行代码报错`, bot: `排查了 script.mjs 代码端口日志，第 ${i} 行没问题。` }))
  }
  fs.writeFileSync(path.join(techDir, 'tech.jsonl'), techLines.join('\n') + '\n', 'utf8')

  const listeners = {}
  const realShapeSession = { id: 'abort-sess-1', meta: { conversationType: 'private' }, deriveMessages: () => [] }
  const mockAgent = { session: realShapeSession, ctx: { systemPrompt: { context: () => () => {} } } }
  const mockCtx = {
    agents: { list: () => [mockAgent] },
    on: (ev, fn) => {
      if (!listeners[ev]) listeners[ev] = []
      listeners[ev].push(fn)
      return () => {}
    },
  }
  const dispose = applyCordisPlugin(mockCtx, {
    enabled: true,
    shadowMode: true,
    autoMineOnStart: false,
    onlyCustomSources: true,
    historySources: [techDir],
    dataDir,
  })
  const mineRes = await mockCtx.antiSlop.remine()
  assert.equal(mineRes.skipped, true)
  assert.equal(mineRes.pairs, 0)
  const keptProfile = JSON.parse(fs.readFileSync(path.join(dataDir, 'slop-profile.json'), 'utf8'))
  assert.equal(keptProfile.overRepresentedSelfRefs[0].term, '本鱼', 'Existing profile must NOT be wiped by 0 casual samples')

  // Aborted tool turn must not write intermediate chatter to raw_outputs.jsonl
  for (const fn of listeners['agent/pre-step']) {
    await fn({ agent: mockAgent, messages: [{ role: 'user', content: '几点开门？' }] }, async () => undefined)
  }
  for (const fn of listeners['session/event']) {
    fn(realShapeSession, { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '我先查一下。' }] } } })
    fn(realShapeSession, { type: 'turn/end', data: { turn: 1, reason: 'aborted' } })
  }
  dispose()
  assert.equal(fs.existsSync(path.join(dataDir, 'logs', 'raw_outputs.jsonl')), false, 'Aborted turn must not pollute raw_outputs.jsonl')

  // Trailing cancellation & fabricated extra fee must be blocked in runGuarded
  const plugin = createAntiSlopPlugin({ dataDir })
  const rCancel1 = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'r5-c1',
    userText: '在哪集合？',
    extractFactsFn: async () => ['东门集合'],
    generateFn: async ({ isRegen }) => isRegen ? '东门集合取消了。' : '哼，本鱼记下了，东门集合。',
  })
  assert.equal(rCancel1.regenerated, false)

  const rCancel2 = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'r5-c2',
    userText: '什么时候开始？',
    generateFn: async ({ isRegen }) => isRegen ? '明天下午三点取消。' : '哼，本鱼记下了，明天下午三点开始。',
  })
  assert.equal(rCancel2.regenerated, false)

  const rExtraFee = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'r5-fee',
    userText: '多少钱？',
    generateFn: async ({ isRegen }) => isRegen ? '现价20元，另收80元。' : '哼，本鱼查了，现价20元。',
  })
  assert.equal(rExtraFee.regenerated, false)
})

test('object turn/end reasons, cross-comma cancel, made-up promises', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-antislop-r6-'))
  const dataDir = path.join(tmpRoot, 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'slop-profile.json'), JSON.stringify({
    version: 1,
    overRepresentedSelfRefs: [{ term: '本鱼', weight: 4.5 }],
  }))

  // Online: object { kind: 'aborted' } and { kind: 'error' } skipped; { kind: 'completed' } recorded once
  const listeners = {}
  const sess = { id: 'obj-reason-sess', meta: { conversationType: 'private' }, deriveMessages: () => [] }
  const agent = { session: sess, ctx: { systemPrompt: { context: () => () => {} } } }
  const mockCtx = {
    agents: { list: () => [agent] },
    on: (ev, fn) => {
      if (!listeners[ev]) listeners[ev] = []
      listeners[ev].push(fn)
      return () => {}
    },
  }
  const dispose = applyCordisPlugin(mockCtx, { enabled: true, shadowMode: true, autoMineOnStart: false, dataDir })

  const emitTurn = async (userText, botText, reasonObj) => {
    for (const fn of listeners['agent/pre-step']) {
      await fn({ agent, messages: [{ role: 'user', content: userText }] }, async () => undefined)
    }
    for (const fn of listeners['session/event']) {
      fn(sess, { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: botText }] } } })
      fn(sess, { type: 'turn/end', data: { turn: 1, reason: reasonObj } })
    }
  }

  await emitTurn('几点开门？', '我先查一下。', { kind: 'aborted', reason: 'user_cancelled' })
  await emitTurn('几点开门？', '我先查一下。', { kind: 'error', reason: 'tool_failed' })
  await emitTurn('几点开门？', '九点开门。', { kind: 'completed' })
  dispose()

  const rawRows = fs.readFileSync(path.join(dataDir, 'logs', 'raw_outputs.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
  assert.equal(rawRows.length, 1, 'Only the completed turn must be logged')
  assert.equal(rawRows[0].bot, '九点开门。')

  // Offline .zstd parser: aborted & error turns discarded, completed turn kept
  const events = [
    { type: 'session', version: 4, id: 'z-abort' },
    { type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: '几点开门？' }] } },
    { type: 'assistant/message', seq: 2, data: { message: { content: [{ type: 'text', text: '我先查一下。' }] } } },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'aborted' } } },
    { type: 'user/message', seq: 4, data: { content: [{ type: 'text', text: '几点开门？' }] } },
    { type: 'assistant/message', seq: 5, data: { message: { content: [{ type: 'text', text: '九点开门。' }] } } },
    { type: 'turn/end', seq: 6, data: { turn: 2, reason: { kind: 'completed' } } },
  ]
  const zPath = path.join(tmpRoot, 'session.v4.jsonl.zstd')
  fs.writeFileSync(zPath, zlib.zstdCompressSync(Buffer.from(events.map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8')))
  const parsed = parseDshSessionFile(zPath)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].bot, '九点开门。')

  // Cross-comma cancellation & fabricated promise blocked in runGuarded
  const plugin = createAntiSlopPlugin({ dataDir })
  const rCommaCancel = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'r6-cc',
    userText: '在哪集合？',
    extractFactsFn: async () => ['东门集合'],
    generateFn: async ({ isRegen }) => isRegen ? '东门集合，安排取消了。' : '哼，本鱼记下了，东门集合。',
  })
  assert.equal(rCommaCancel.regenerated, false)

  const rPromise = await plugin.runGuarded({
    scene: 'private_chat',
    sessionId: 'r6-pr',
    userText: '多少钱？',
    generateFn: async ({ isRegen }) => isRegen ? '现价20元，免运费。' : '哼，本鱼查了，现价20元。',
  })
  assert.equal(rPromise.regenerated, false)
})


// Release regressions use disposable histories and the same endpoints as the settings UI.
function releaseFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anti-slop-release-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function nativeSession(sid, turns) {
  const events = [{ type: 'session', id: sid }]
  for (const [i, row] of turns.entries()) {
    events.push(
      { type: 'turn/start', data: { turn: i + 1 } },
      { type: 'user/message', data: { content: row.user } },
      { type: 'assistant/message', data: { message: { content: row.bot } } },
      { type: 'turn/end', data: { turn: i + 1, reason: { kind: row.kind || 'completed' } } },
    )
  }
  return events.map(e => JSON.stringify(e)).join('\n')
}

function releaseHost(config) {
  const listeners = {}, routes = {}
  const session = { id: 's', deriveMessages: () => [] }
  const agent = { session, ctx: { systemPrompt: { context: () => () => {} } } }
  const ctx = {
    agents: { list: () => [agent] },
    on: (name, fn) => { listeners[name] = fn; return () => { delete listeners[name] } },
    inject: (_deps, fn) => fn({ effect: fn => fn(), webServer: { register(route) { routes[route.path] = route.handler; return () => {} } } }),
  }
  const dispose = applyCordisPlugin(ctx, { ...config, autoMineOnStart: false })
  async function ui(body) {
    let value
    const request = {
      method: body ? 'POST' : 'GET', socket: { remoteAddress: '::1' }, headers: { 'content-type': 'application/json' },
      on(event, fn) {
        if (event === 'data' && body) fn(Buffer.from(JSON.stringify(body)))
        if (event === 'end') fn()
      },
    }
    await routes['/api/dsh-anti-slop/' + (body ? 'mutate' : 'status')](request, {
      writeHead(code) { assert.equal(code, 200) },
      end(text) { value = JSON.parse(text).value },
    })
    return value
  }
  return { ctx, dispose, agent, listeners, ui }
}

test('commerce draft survives polarity reversal and additional guarantees', async t => {
  const plugin = createAntiSlopPlugin({ dataDir: releaseFixture(t) })
  const draft = '哼，本鱼记下了，现价20元，包邮。[表情:哼]'
  for (const proposed of ['现价20元，不包邮。', '现价20元，包邮，保证退全款。']) {
    let calls = 0
    const r = await plugin.runGuarded({ scene: 'dm', userText: '多少钱？', generateFn: async ({ isRegen }) => {
      calls++
      return isRegen ? proposed : draft
    } })
    assert.equal(r.text, draft)
    assert.equal(calls, 1)
  }
})

test('native and observer agree on completed, blocked, truncated, and forked turns', async t => {
  const dir = releaseFixture(t)
  const { ctx, agent, listeners, dispose, ui } = releaseHost({ dataDir: dir })
  t.after(dispose)
  const rows = ['blocked', 'max-tokens', 'forked', 'completed'].map(kind => ({ kind, user: '几点开门？', bot: '早上九点开门。' }))
  for (const [i, row] of rows.entries()) {
    await listeners['agent/pre-step']({ agent, messages: [{ role: 'user', content: row.user }] })
    listeners['session/event'](agent.session, { type: 'assistant/message', data: { message: { content: row.bot } } })
    listeners['session/event'](agent.session, { type: 'turn/end', data: { turn: i + 1, reason: { kind: row.kind } } })
  }
  const file = path.join(dir, 'test.jsonl')
  fs.writeFileSync(file, nativeSession('s', rows))
  assert.deepEqual(parseDshSessionFile(file).map(r => r.turn), [4])
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'logs/raw_outputs.jsonl'), 'utf8').trim())
  assert.deepEqual([raw.sid, raw.turn], ['s', 4])
  assert.equal((await ui()).recentAudits.length, 1)
})

test('CLI parses batches of compressed, plain native, raw and text histories', t => {
  const dir = releaseFixture(t)
  const row = { user: '周末去哪里走走', bot: '可以沿着河堤走到桥边。' }
  const files = []
  for (const [name,n] of [['a.zstd',3], ['b.zstd',3], ['c.jsonl',2]]) {
    const file = path.join(dir,name), data = nativeSession(name,Array(n).fill(row))
    fs.writeFileSync(file, name.endsWith('zstd') ? zlib.zstdCompressSync(Buffer.from(data)) : data)
    files.push(file)
  }
  const raw = path.join(dir,'raw.jsonl'), txt = path.join(dir,'legacy.txt')
  fs.writeFileSync(raw, JSON.stringify({ ...row, user:'今天晚上吃点什么' }))
  fs.writeFileSync(txt, '[export:1] [now] 用户：附近哪条路好走\n[export:2] [now] 鱼：可以沿着河堤走到桥边。')
  const cli = fileURLToPath(new URL('../offline/mine-inventory.mjs', import.meta.url))
  execFileSync(process.execPath,[cli,...files,raw,txt,'--out',dir])
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'slop-profile.json'))).corpusStats.analyzedSample,10)
})

test('mirror logs do not inflate the threshold; repeated actual turns and distinct sessions survive', async t => {
  const dir = releaseFixture(t), sessions = path.join(dir,'sessions'), logs = path.join(dir,'logs')
  fs.mkdirSync(sessions); fs.mkdirSync(logs)
  const row = { user:'明天打算去哪儿',bot:'沿着河堤走到桥边再回来。' }
  const turns = Array(5).fill(row)
  fs.writeFileSync(path.join(sessions,'s.jsonl'),nativeSession('s',turns))
  const mirror = path.join(logs,'raw_outputs.jsonl')
  const save = rows => fs.writeFileSync(mirror,rows.map(r => JSON.stringify(r)).join('\n'))
  const opts = { dshHome:dir,dataDir:dir }
  save(turns)
  assert.equal(discoverAndLoadHistory(opts).pairs.length,5)
  const host = releaseHost(opts)
  t.after(host.dispose)
  assert.equal((await host.ctx.antiSlop.remine()).skipped,true)
  save([...turns.map((r,i)=>({...r,sid:'s',turn:i+1})),{...row,sid:'other',turn:1},{...row,candidateIdx:0}])
  assert.equal((await discoverAndLoadHistoryAsync(opts)).pairs.length,6)
})

test('clearing migrated references stays empty in UI and generation after restart', async t => {
  const dir = releaseFixture(t)
  fs.writeFileSync(path.join(dir,'positive-examples.json'),JSON.stringify([{user:'问候',bot:'旧版参考句'}]))
  const host = releaseHost({dataDir:dir})
  const legacy = (await host.ui()).selectedExamples
  assert.equal(legacy.length,1)
  await host.ui({action:'add_example',text:'刚选的参考句'})
  await host.ui({action:'remove_example',text:legacy[0]})
  const cleared = await host.ui({action:'remove_example',text:'刚选的参考句'})
  assert.deepEqual(cleared.selectedExamples,[])
  host.dispose()
  const reopened = releaseHost({dataDir:dir})
  t.after(reopened.dispose)
  assert.deepEqual((await reopened.ui()).selectedExamples,[])
  assert.doesNotMatch(reopened.ctx.antiSlop.beforeGenerate({scene:'dm'}).directive,/旧版参考句|刚选的参考句/)
})

test('dispose revokes installed and cached interfaces without deleting a replacement', t => {
  const dir = releaseFixture(t)
  const host = releaseHost({ dataDir:dir })
  const cached = host.ctx.antiSlop
  host.dispose()
  assert.equal(host.ctx.antiSlop,undefined)
  assert.throws(()=>cached.runGuarded({}),/disposed/)
  assert.throws(()=>cached.remine(),/disposed/)
  assert.throws(()=>cached.beforeGenerate({}),/disposed/)
  const second = releaseHost({ dataDir:dir }), replacement = {}
  second.ctx.antiSlop = replacement
  second.dispose()
  assert.equal(second.ctx.antiSlop,replacement)
})

test('settings report configured thresholds; each audit keeps its scoring-time value', async t => {
  const dir = releaseFixture(t), configPath = path.join(dir,'config.json')
  const config = JSON.parse(fs.readFileSync(new URL('../adapters/dsh/config.json', import.meta.url)))
  config.scenes.private_chat.slopThreshold = 7
  fs.writeFileSync(configPath,JSON.stringify(config))
  const host = releaseHost({dataDir:dir,configPath})
  assert.equal((await host.ui()).thresholds.private_chat,7)
  await host.listeners['agent/pre-step']({ agent:host.agent,messages:[{role:'user',content:'今天好吗'}] })
  host.listeners['session/event'](host.agent.session,{type:'assistant/message',data:{message:{content:'今天天气很舒服。'}}})
  host.listeners['session/event'](host.agent.session,{type:'turn/end',data:{turn:1,reason:{kind:'completed'}}})
  host.dispose()
  config.scenes.private_chat.slopThreshold = 8
  fs.writeFileSync(configPath,JSON.stringify(config))
  const reopened = releaseHost({dataDir:dir,configPath})
  t.after(reopened.dispose)
  const status = await reopened.ui()
  assert.equal(status.thresholds.private_chat,8)
  assert.equal(status.recentAudits[0].threshold,7)
})

test('disposing while generation is pending prevents stale log and window writes', async t => {
  const dir = releaseFixture(t)
  const host = releaseHost({ dataDir: dir })
  let finish
  const result = host.ctx.antiSlop.runGuarded({ scene: 'dm', sessionId: 's',
    generateFn: () => new Promise(resolve => { finish = resolve }),
  })
  host.dispose()
  finish('迟到的草稿。')
  await assert.rejects(result, /disposed/)
  assert.equal(fs.existsSync(path.join(dir, 'logs')), false)
  assert.equal(fs.existsSync(path.join(dir, 'window-state.json')), false)
})

test('bundled profile has no personal data; calibrate runs', () => {
  const pkgRoot = fileURLToPath(new URL('..', import.meta.url))
  const bundledProfile = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'data/slop-profile.json'), 'utf8'))
  assert.equal(bundledProfile.minedAt, null)
  assert.deepEqual(bundledProfile.overRepresentedSelfRefs, [])
  assert.deepEqual(bundledProfile.overRepresentedPhrases, [])
  assert.deepEqual(bundledProfile.overRepresentedTails, [])
  assert.deepEqual(bundledProfile.overRepresentedOpeners, [])

  const calibrateOut = execFileSync(process.execPath, [path.join(pkgRoot, 'eval/calibrate-scorer.mjs')], { cwd: pkgRoot, encoding: 'utf8' })
  assert.match(calibrateOut, /Threshold \| Bad Recall \| Good FP Rate/)
  assert.match(calibrateOut, /3\.5\s+\|\s+100\.0%\s+\|\s+0\.0%/)
})

test('directive ready at systemPrompt.assemble via inbox/spliced', async t => {
  const dir = releaseFixture(t)
  const listeners = {}
  let promptCtx = null
  const session = { id: 'assemble-first-sess', deriveMessages: () => [] }
  const agent = {
    session,
    ctx: { systemPrompt: { context: def => { promptCtx = def; return () => { promptCtx = null } } } },
  }
  const ctx = {
    agents: { list: () => [agent] },
    on: (ev, fn) => { listeners[ev] = fn; return () => { delete listeners[ev] } },
  }
  const dispose = applyCordisPlugin(ctx, { dataDir: dir, shadowMode: false, autoMineOnStart: false })
  t.after(dispose)

  // Step 1: DSH enqueues user message into inbox before systemPrompt.assemble()
  listeners['session/event'](session, {
    type: 'agent/inbox/spliced',
    data: { target: 'next-turn', start: 0, removedCount: 0, inserted: [{ id: 'm1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '今天心情不错，刚去散了步' }] }] },
  })
  // Step 2: DSH calls systemPrompt.assemble() before agent/pre-step
  const firstAssembleText = promptCtx.text()
  assert.match(firstAssembleText, /这轮就当熟人随口聊天/, 'Directive must be ready on initial assemble() without refreshContext')

  // Step 3: DSH runs agent/pre-step with the same claimed message — must not rotate to a different directive
  let waterfallAssembleText = ''
  await listeners['agent/pre-step'](
    { agent, turn: 1, step: 0, messages: [{ id: 'm1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '今天心情不错，刚去散了步' }] }] },
    async () => {
      waterfallAssembleText = promptCtx.text()
      return { kind: 'enter', messages: [] }
    },
  )
  assert.equal(waterfallAssembleText, firstAssembleText, 'agent/pre-step must preserve the same action selected during assemble()')
})

test('skips subagents, preset/cwd filters, coding turns', async t => {
  const dir = releaseFixture(t)
  const listeners = {}
  const attachedPrompts = new Map()
  const makeAgent = (id, { depth = 0, preset = 'standard', cwd = 'D:/work/repo' } = {}) => {
    const session = { id, header: { id, delegationDepth: depth, agentPreset: preset, cwd }, deriveMessages: () => [] }
    return {
      session,
      options: { subagentDepth: depth },
      ctx: {
        systemPrompt: {
          context: def => { attachedPrompts.set(id, def); return () => attachedPrompts.delete(id) },
        },
      },
    }
  }
  const subAgent = makeAgent('sub-1', { depth: 1, preset: 'persona', cwd: 'D:/fish-home' })
  const codeAgent = makeAgent('code-1', { depth: 0, preset: 'cordis', cwd: 'D:/work/repo' })
  const petAgent = makeAgent('pet-1', { depth: 0, preset: 'persona', cwd: 'D:/fish-home' })

  const ctx = {
    agents: { list: () => [subAgent, codeAgent, petAgent] },
    on: (ev, fn) => { listeners[ev] = fn; return () => {} },
  }
  const dispose = applyCordisPlugin(ctx, {
    dataDir: dir,
    shadowMode: false,
    autoMineOnStart: false,
    allowedPresets: ['persona'],
    allowedSessionCwds: ['D:/fish-home'],
    skipCodingTurns: true,
  })
  t.after(dispose)

  // Subagent is never attached at all
  assert.equal(attachedPrompts.has('sub-1'), false, 'Subagent (delegationDepth > 0) must never be attached')
  assert.equal(attachedPrompts.has('code-1'), true)
  assert.equal(attachedPrompts.has('pet-1'), true)

  // Coding preset ('cordis') gets empty directive
  await listeners['agent/pre-step']({ agent: codeAgent, turn: 1, messages: [{ role: 'user', source: { kind: 'user' }, content: '今天吃什么好呢' }] })
  assert.equal(attachedPrompts.get('code-1').text(), '', 'Non-matching preset must not receive persona directives')

  // Matching persona agent receives directive on casual chat...
  await listeners['agent/pre-step']({
    agent: petAgent,
    turn: 1,
    messages: [
      { role: 'user', source: { kind: 'user' }, content: '今天吃什么好呢' },
      { role: 'user', source: { kind: 'runtime-context' }, content: '<system-reminder>workspace info</system-reminder>' },
    ],
  })
  assert.match(attachedPrompts.get('pet-1').text(), /这轮就当熟人随口聊天/)

  // ...but skips directive on coding/CLI turns (`npm test` / `.mjs`)
  await listeners['agent/pre-step']({
    agent: petAgent,
    turn: 2,
    messages: [{ role: 'user', source: { kind: 'user' }, content: '跑一下 npm test 检查 adapters/dsh/index.mjs' }],
  })
  assert.equal(attachedPrompts.get('pet-1').text(), '', 'Technical coding turn must bypass casual directive')
})

test('miner ignores 2-char fragments and runtime-context noise', t => {
  const dir = releaseFixture(t)
  const pairs = []
  for (let i = 0; i < 20; i++) {
    pairs.push({
      user: `今天第${i}次出门买菜，顺便去超市看看水果`,
      bot: i < 8
        ? '做完了，一个也不留，我不挑食，我在桌上记进小本本啦。'
        : '我不着急，我在阳台吹风，小声哼歌也挺自在。',
    })
  }
  const { profile } = mineInventory(pairs)
  const phrases = profile.overRepresentedPhrases.map(x => x.term)
  for (const bad of ['了一', '也不', '我不', '我在', '小声']) {
    assert.ok(!phrases.includes(bad), `Must not mine 2-char pseudo-catchphrase "${bad}"`)
  }
  assert.ok(phrases.some(p => p.includes('记进小本本') || p.includes('小本本')), 'Should discover real 3+ char catchphrase')

  // Also verify parseDshSessionFile skips subagent sessions and runtime-context user messages
  const subFile = path.join(dir, 'sub.jsonl')
  fs.writeFileSync(subFile, [
    JSON.stringify({ type: 'session', id: 'sub', delegationDepth: 1 }),
    JSON.stringify({ type: 'turn/start', data: { turn: 1 } }),
    JSON.stringify({ type: 'user/message', data: { source: { kind: 'user' }, content: '你好呀' } }),
    JSON.stringify({ type: 'assistant/message', data: { message: { content: '你好！' } } }),
    JSON.stringify({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }),
  ].join('\n'))
  assert.deepEqual(parseDshSessionFile(subFile), [])

  const ctxFile = path.join(dir, 'main.jsonl')
  fs.writeFileSync(ctxFile, [
    JSON.stringify({ type: 'session', id: 'main', delegationDepth: 0 }),
    JSON.stringify({ type: 'turn/start', data: { turn: 1 } }),
    JSON.stringify({ type: 'user/message', data: { source: { kind: 'user' }, content: '今晚月亮真圆' } }),
    JSON.stringify({ type: 'user/message', data: { source: { kind: 'runtime-context' }, content: '<system-reminder>HIDDEN</system-reminder>' } }),
    JSON.stringify({ type: 'assistant/message', data: { message: { content: '是啊，阳台上看得特别清楚。' } } }),
    JSON.stringify({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }),
  ].join('\n'))
  const mainPairs = parseDshSessionFile(ctxFile)
  assert.equal(mainPairs.length, 1)
  assert.equal(mainPairs[0].user, '今晚月亮真圆', 'runtime-context message must NOT overwrite human user text')
})

test('allowlist and preserve toggles keep persona traits', async t => {
  const dir = releaseFixture(t)
  const profile = {
    overRepresentedSelfRefs: [{ term: '本鱼', weight: 2.0 }],
    overRepresentedPhrases: [{ term: '吃白饭', weight: 1.8 }],
  }
  fs.writeFileSync(path.join(dir, 'slop-profile.json'), JSON.stringify(profile))

  // Before allowlist: hits self_ref + phrase + action_bracket + cute_tic
  const sample = '嘿嘿，本鱼今天又要吃白饭啦（晃尾巴）'
  const before = scoreReply({ userText: '午饭吃啥', botText: sample, profile })
  assert.ok(before.score >= 5.0)

  // Whitelist signature terms & enable bracket/cute preservation via UI bridge
  const host = releaseHost({ dataDir: dir })
  t.after(host.dispose)
  await host.ui({ action: 'toggle_allowlist_term', term: '本鱼' })
  await host.ui({ action: 'toggle_allowlist_term', term: '吃白饭' })
  await host.ui({ action: 'set_rule_settings', preserveActionBrackets: true, preserveCuteParticles: true })

  await host.listeners['agent/pre-step']({ agent: host.agent, messages: [{ role: 'user', content: '午饭吃啥' }] })
  host.listeners['session/event'](host.agent.session, { type: 'assistant/message', data: { message: { content: sample } } })
  host.listeners['session/event'](host.agent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })

  const st = await host.ui()
  assert.equal(st.recentAudits[0].score, 0, 'Whitelisted signature terms and preserved brackets/particles must score 0')
})

test('status redacts without UI header; log rotation; manifest', async t => {
  const dir = releaseFixture(t)
  const routes = {}, listeners = {}
  const session = { id: 'priv-sess', deriveMessages: () => [] }
  const agent = { session, ctx: { systemPrompt: { context: () => () => {} } } }
  const ctx = {
    agents: { list: () => [agent] },
    on: (name, fn) => { listeners[name] = fn; return () => {} },
    inject: (_d, fn) => fn({ effect: f => f(), webServer: { register(r) { routes[r.path] = r.handler; return () => {} } } }),
  }
  const dispose = applyCordisPlugin(ctx, { dataDir: dir, autoMineOnStart: false, maxLogBytes: 900, maxLogLines: 3 })
  t.after(dispose)

  for (let i = 1; i <= 8; i++) {
    await listeners['agent/pre-step']({ agent, turn: i, messages: [{ role: 'user', content: `私密对话内容编号${i}号测试文本` }] })
    listeners['session/event'](session, { type: 'assistant/message', data: { message: { content: `这是第${i}轮私密回复正文内容，用来验证日志轮转和接口脱敏。` } } })
    listeners['session/event'](session, { type: 'turn/end', data: { turn: i, reason: { kind: 'completed' } } })
  }

  // Bounded log rotation kept <= 4 lines instead of growing unbounded
  const rawLines = fs.readFileSync(path.join(dir, 'logs/raw_outputs.jsonl'), 'utf8').trim().split('\n')
  assert.ok(rawLines.length <= 4, `Expected rotated log <= 4 lines, got ${rawLines.length}`)

  const callStatus = async (headers = {}) => {
    let code = 0, body = null
    await routes['/api/dsh-anti-slop/status'](
      { method: 'GET', socket: { remoteAddress: '127.0.0.1' }, headers },
      { writeHead(c) { code = c }, end(s) { body = JSON.parse(s) } },
    )
    return { code, body }
  }

  // Cross-site browser request blocked
  const cross = await callStatus({ 'sec-fetch-site': 'cross-site' })
  assert.equal(cross.code, 403)

  // Bare local GET without X-DSH-Anti-Slop-Client redacts user/bot snippets
  const bare = await callStatus({})
  assert.equal(bare.code, 200)
  assert.equal(bare.body.value.snippetsRedacted, true)
  assert.equal(bare.body.value.recentAudits[0].user, undefined)
  assert.equal(bare.body.value.recentAudits[0].bot, undefined)
  assert.deepEqual(bare.body.value.candidateExamples, [])

  // Trusted UI client GET receives snippets
  const uiRes = await callStatus({ 'x-dsh-anti-slop-client': '1' })
  assert.equal(uiRes.code, 200)
  assert.equal(uiRes.body.value.snippetsRedacted, false)
  assert.match(uiRes.body.value.recentAudits[0].user, /私密对话内容/)

  // Manifest declares engines >=22.15.0, icon, and locale/*.json
  const pkgRoot = fileURLToPath(new URL('..', import.meta.url))
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'))
  assert.equal(pkg.engines.node, '>=22.15.0')
  assert.ok(fs.existsSync(path.join(pkgRoot, pkg.icon)))
  assert.ok(pkg.exports['./locale/*.json'])
  const zhLocale = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'locale/zh.json'), 'utf8'))
  const enLocale = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'locale/en.json'), 'utf8'))
  assert.ok(zhLocale.meta?.title && zhLocale.meta?.description)
  assert.ok(enLocale.meta?.title)
})

test('scores service/report/recap; bold is not an action bracket; quotes ignored', () => {
  // Customer-service & welcome clichés no longer score 0
  const welcome = scoreReply({ userText: '你会说中文吗', botText: '会！我可以用中文和您交流，请问有什么需要帮您的？随时告诉我。' })
  assert.ok(welcome.reasons.some(r => r.startsWith('customer_service_cliche')), 'Must catch customer-service welcome cliché')
  assert.ok(welcome.score >= 2.2)

  // AI connector templates + recap skeleton
  const aiReport = scoreReply({
    userText: '今天下班路上淋成落汤鸡了好烦',
    botText: '今天下班路上淋成落汤鸡了确实挺烦的。总的来说，首先回家洗个热水澡，其次喝点姜茶。',
  })
  assert.ok(aiReport.reasons.some(r => r.startsWith('ai_template_connector')))
  assert.ok(aiReport.reasons.some(r => r.startsWith('recap_skeleton')))

  // Markdown bold must not trigger action_bracket, and ordinary "(看这里)" must not trigger action_bracket
  const boldAndNote = scoreReply({ userText: '这个参数怎么填', botText: '参数说明（看这里）：用 **默认配置** 就行。' })
  assert.ok(!boldAndNote.reasons.some(r => r.startsWith('action_bracket')), `Unexpected action_bracket on bold/note: ${boldAndNote.reasons}`)
  assert.ok(boldAndNote.reasons.some(r => r.startsWith('chat_markdown_leak')))

  // Quoting a mined term inside quotes should not trigger dynamic self-ref penalty
  const quoted = scoreReply({
    userText: '刚才那个词是什么',
    botText: '刚才统计里提到了“本喵”这个词。',
    profile: { overRepresentedSelfRefs: [{ term: '本喵', weight: 2.0 }] },
  })
  assert.equal(quoted.score, 0, 'Quoted mention of a mined term must not be penalized')
})

test('2% phrase threshold; welcome replies not candidates', () => {
  const times = ['清早', '上午', '午间', '午后', '黄昏', '入夜', '周末', '周三', '雨天', '晴天']
  const places = ['公园', '书店', '地铁', '菜场', '操场', '阳台', '河堤', '巷口', '茶馆', '影院', '球场', '广场']
  const actions = ['散步', '买花', '听歌', '喝茶', '遛弯', '看云', '晒暖', '买菜', '吹风', '发呆', '拍照', '慢跑']
  const pairs = []
  for (let i = 0; i < 120; i++) {
    pairs.push({
      sid: `sess-${i}`,
      user: `今天第${i}次聊日常天气和晚饭`,
      bot: i < 4
        ? `忙完这阵第${i}回想端碗热乎白饭配菜吃。`
        : i === 10
          ? '会！我可以用中文和您交流，请问有什么需要帮您的？'
          : i === 11
            ? '我还在！我在的，随时告诉我需要什么。'
            : `${times[i % times.length]}去${places[Math.floor(i / 10) % places.length]}${actions[(i * 7) % actions.length]}，顺便歇会儿挺惬意（第${i}天）。`,
    })
  }
  const { profile, positiveExamples } = mineInventory(pairs)
  assert.ok(profile.overRepresentedPhrases.some(x => x.term.includes('热乎白饭') || x.term.includes('白饭')), `Expected 3.3% catchphrase to be mined, got: ${JSON.stringify(profile.overRepresentedPhrases)}`)
  assert.ok(positiveExamples.every(c => !/用中文和您交流|我还在/.test(c.bot)), 'Welcome clichés must be excluded from positive candidates')
  assert.ok(positiveExamples.every(c => typeof c.sid === 'string' && c.sid.startsWith('sess-')), 'Candidates must carry source session id')
})

test('uses ctx.provide; detects subagents via parentSession/origin', async t => {
  const dir = releaseFixture(t)
  let providedName = null
  let providedValue = null
  let providedDisposed = false
  const listeners = {}
  const attachedIds = []

  const subByParent = { session: { id: 'sub-parent', header: { parentSession: 'root-1' } }, ctx: { systemPrompt: { context: () => () => {} } } }
  const subByOrigin = { session: { id: 'sub-origin', header: { origin: 'subagent' } }, ctx: { systemPrompt: { context: () => () => {} } } }
  const mainAgent = {
    session: { id: 'main-1', header: { id: 'main-1' }, deriveMessages: () => [] },
    ctx: { systemPrompt: { context: () => { attachedIds.push('main-1'); return () => {} } } },
  }

  // Strict proxy mimicking Cordis 4.1: direct `ctx.antiSlop = ...` throws
  const rawCtx = {
    agents: { list: () => [subByParent, subByOrigin, mainAgent] },
    on: (ev, fn) => { listeners[ev] = fn; return () => {} },
    provide: (name, val) => {
      providedName = name
      providedValue = val
      return () => { providedDisposed = true }
    },
  }
  const strictCordisCtx = new Proxy(rawCtx, {
    set(_target, prop) {
      throw new Error(`cannot set property ${String(prop)} without provide`)
    },
  })

  const dispose = applyCordisPlugin(strictCordisCtx, { dataDir: dir, autoMineOnStart: false })
  assert.equal(providedName, 'antiSlop')
  assert.equal(typeof providedValue?.runGuarded, 'function')
  assert.deepEqual(attachedIds, ['main-1'], 'Subagents marked by parentSession or origin:subagent must be skipped')

  // Tool-using work turn is skipped when skipCodingTurns is true
  await listeners['agent/pre-step']({ agent: mainAgent, turn: 1, messages: [{ role: 'user', content: '帮我看下刚才那件事' }] })
  listeners['session/event'](mainAgent.session, { type: 'tool/call', data: { name: 'shell' } })
  listeners['session/event'](mainAgent.session, { type: 'assistant/message', data: { message: { content: '查完了，**没问题**。' } } })
  listeners['session/event'](mainAgent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(fs.existsSync(path.join(dir, 'logs/shadow_audit.jsonl')), false, 'Tool-using turn must not be audited as casual chat slop')

  dispose()
  assert.equal(providedDisposed, true, 'dispose() must invoke the disposer returned by ctx.provide')
})

test('multi-frame zstd, sessionPersistence, scan schedule', async t => {
  const dir = releaseFixture(t)
  // Build a genuine 3-frame concatenated zstd stream (frame 1 = header, frame 2 = turn 1, frame 3 = turn 2)
  const f1 = zlib.zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', id: 'mf-1' }) + '\n'))
  const f2 = zlib.zstdCompressSync(Buffer.from([
    JSON.stringify({ type: 'turn/start', data: { turn: 1 } }),
    JSON.stringify({ type: 'user/message', data: { source: { kind: 'user' }, content: '今天晚饭吃啥' } }),
    JSON.stringify({ type: 'assistant/message', data: { message: { content: '去楼下吃碗热腾腾的牛肉面吧。' } } }),
    JSON.stringify({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }),
  ].join('\n') + '\n'))
  const f3 = zlib.zstdCompressSync(Buffer.from([
    JSON.stringify({ type: 'turn/start', data: { turn: 2 } }),
    JSON.stringify({ type: 'user/message', data: { source: { kind: 'user' }, content: '明天天气怎么样' } }),
    JSON.stringify({ type: 'assistant/message', data: { message: { content: '预报说多云转晴，适合出门晒太阳。' } } }),
    JSON.stringify({ type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } }),
  ].join('\n') + '\n'))
  const concatBuf = Buffer.concat([f1, f2, f3])
  const decoded = decompressZstdFrames(concatBuf).toString('utf8')
  assert.match(decoded, /牛肉面/)
  assert.match(decoded, /晒太阳/)

  const zstdFile = path.join(dir, 'session.v4.jsonl.zstd')
  fs.writeFileSync(zstdFile, concatBuf)
  const parsed = parseDshSessionFile(zstdFile)
  assert.equal(parsed.length, 2, 'Multi-frame zstd session must yield all turns across frames')

  // Verify ctx.sessionPersistence integration + lastMinedAt/nextMineAt schedule fields
  const mockEvents = []
  for (let i = 1; i <= 12; i++) {
    mockEvents.push(
      { type: 'turn/start', data: { turn: i } },
      { type: 'user/message', data: { source: { kind: 'user' }, content: `周末第${i}次散步去公园` } },
      { type: 'assistant/message', data: { message: { content: `湖边风很舒服，顺便买杯热茶慢慢溜达（第${i}次）。` } } },
      { type: 'turn/end', data: { turn: i, reason: { kind: 'completed' } } },
    )
  }
  const routes = {}
  let provided = null
  const mockCtx = {
    agents: { list: () => [] },
    on: () => () => {},
    provide: (_n, v) => { provided = v; return () => {} },
    sessionPersistence: {
      list: async () => [{ id: 'sp-sess-1', meta: { id: 'sp-sess-1' } }],
      open: async () => ({ meta: { id: 'sp-sess-1' }, read: async () => ({ events: mockEvents }), close: async () => {} }),
    },
    inject: (_d, fn) => fn({ effect: f => f(), webServer: { register(r) { routes[r.path] = r.handler; return () => {} } } }),
  }
  const dispose = applyCordisPlugin(mockCtx, { dataDir: dir, autoMineOnStart: false, llmReviewEnabled: true })
  t.after(dispose)
  const mined = await provided.remine()
  assert.equal(mined.skipped, false)
  assert.equal(mined.pairs, 12)

  let statusJson = null
  await routes['/api/dsh-anti-slop/status'](
    { method: 'GET', socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-dsh-anti-slop-client': '1' } },
    { writeHead() {}, end(s) { statusJson = JSON.parse(s).value } },
  )
  assert.ok(statusJson.lastMinedAt, 'Status must expose lastMinedAt')
  assert.ok(statusJson.nextMineAt, 'Status must expose nextMineAt')
})

test('llm review adopts actions, checks indices, falls back on error', async t => {
  const dir = releaseFixture(t)
  const mockEvents = []
  for (let i = 1; i <= 12; i++) {
    mockEvents.push(
      { type: 'turn/start', data: { turn: i } },
      { type: 'user/message', data: { source: { kind: 'user' }, content: `今天第${i}次下班回家聊聊晚饭` } },
      {
        type: 'assistant/message',
        data: {
          message: {
            content: i === 2
              ? '楼下那家生煎刚出锅还烫嘴，趁热吃正好。'
              : i === 3
                ? '会！我可以用中文和您交流，请问有什么需要帮您的？'
                : `听起来你今天第${i}次下班确实累了，你打算晚上吃点什么呢？`,
          },
        },
      },
      { type: 'turn/end', data: { turn: i, reason: { kind: 'completed' } } },
    )
  }

  let llmCalls = 0
  const routes = {}
  let provided = null
  const mockCtx = {
    agents: { list: () => [{ model: { current: () => ({ provider: 'deepseek', model: 'deepseek-flash' }) } }] },
    on: () => () => {},
    provide: (_n, v) => { provided = v; return () => {} },
    sessionPersistence: {
      list: async () => [{ id: 'llm-rev-s1', meta: { id: 'llm-rev-s1' } }],
      open: async () => ({ meta: { id: 'llm-rev-s1' }, read: async () => ({ events: mockEvents }), close: async () => {} }),
    },
    llm: {
      prepareCall: async (cfg) => ({
        config: { ...cfg, maxTokens: 2048 },
        stream: async function* () {
          llmCalls++
          yield {
            type: 'text-delta',
            text: JSON.stringify({
              summary: '多轮回复以采访式反问收尾且起手习惯复述安抚。',
              slopPatterns: [
                {
                  id: 'interview_end',
                  title: '结尾采访式追问',
                  layer: 'L3',
                  description: '连续多轮在结尾抛问题',
                  evidence: ['你打算晚上吃点什么呢？'],
                  positiveAction: {
                    label: '直给反应即收尾',
                    instruction: '说完自己的想法直接落句停住，用陈述句自然结束。',
                  },
                },
              ],
              personaSignatures: [{ term: '本喵', reason: '角色专属自称' }],
              // Index 1 is natural reply (i=2), index 2 is customer-service welcome (must be filtered out!), index 99 is out-of-range
              goodReplyIndices: [1, 2, 99],
              overusedTerms: ['下班确实累了'],
            }),
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    },
    inject: (_d, fn) => fn({ effect: f => f(), webServer: { register(r) { routes[r.path] = r.handler; return () => {} } } }),
  }

  const dispose = applyCordisPlugin(mockCtx, { dataDir: dir, autoMineOnStart: false, llmReviewEnabled: true })
  t.after(dispose)

  const res = await provided.remine()
  assert.equal(llmCalls, 1, 'LLM reviewer should run once on scan')
  assert.equal(res.llmReview?.ok, true)
  assert.equal(res.llmReview.slopPatterns.length, 1)
  assert.equal(res.llmReview.goodCandidates.length, 1, 'Out-of-range and customer-service indices must be filtered out')
  assert.equal(res.llmReview.goodCandidates[0].bot, '楼下那家生煎刚出锅还烫嘴，趁热吃正好。')

  // Adopted LLM positive action is now active in status and can be toggled off
  const callApi = async (route, method, body = null) => {
    let out = null
    await routes[route](
      {
        method,
        socket: { remoteAddress: '127.0.0.1' },
        headers: { 'content-type': 'application/json', 'x-dsh-anti-slop-client': '1' },
        on(ev, fn) {
          if (ev === 'data' && body) fn(Buffer.from(JSON.stringify(body)))
          if (ev === 'end') fn()
        },
      },
      { writeHead() {}, end(s) { out = JSON.parse(s) } },
    )
    return out
  }
  const st1 = await callApi('/api/dsh-anti-slop/status', 'GET')
  assert.ok(st1.value.adoptedPatternIds.includes('interview_end'))
  const toggled = await callApi('/api/dsh-anti-slop/mutate', 'POST', { action: 'toggle_pattern_adopt', patternId: 'interview_end' })
  assert.equal(toggled.value.adoptedPatternIds.includes('interview_end'), false)

  // Verify fallback when ctx.llm throws
  const dir2 = releaseFixture(t)
  let provided2 = null
  const failCtx = {
    ...mockCtx,
    provide: (_n, v) => { provided2 = v; return () => {} },
    llm: { prepareCall: async () => { throw new Error('offline_no_key') } },
  }
  const dispose2 = applyCordisPlugin(failCtx, { dataDir: dir2, autoMineOnStart: false, llmReviewEnabled: true })
  t.after(dispose2)
  const fallbackRes = await provided2.remine()
  assert.equal(fallbackRes.skipped, false, 'Local Stage 1 mining must still succeed when LLM review fails')
  assert.equal(fallbackRes.llmReview?.ok, false)
  assert.match(fallbackRes.llmReview?.fallbackReason, /offline_no_key/)
})

test('over-agree opener, forced elevation, question streak', () => {
  const r1 = scoreReply({ userText: '今天随便吃了碗面', botText: '太棒了！一碗热面也是一种幸福，记得照顾好自己。' })
  assert.ok(r1.reasons.some(r => r.startsWith('over_agree_opener')))
  assert.ok(r1.reasons.some(r => r.startsWith('forced_elevation')))

  const r2 = scoreReply({
    userText: '刚下班',
    botText: '今天忙完准备干点什么呢？',
    recentWindow: [
      { actionId: 'a', skeleton: 'plain', opening8: '你觉得这个', tailTag: '怎么样', endsWithQuestion: true },
      { actionId: 'b', skeleton: 'plain', opening8: '周末想去哪', tailTag: '逛逛呢', endsWithQuestion: true },
    ],
  })
  assert.ok(r2.reasons.some(r => r.startsWith('window_question_streak')), '3 consecutive question endings must trigger window_question_streak')
})

test('llm signatures allowlisted, topic filter, per-persona dir, version refresh', async t => {
  // Cross-session dispersion filter rejects single-session topic nouns ("摄影师") & bot path replies
  const times = ['清早', '上午', '午间', '午后', '黄昏', '入夜', '周末', '周三', '雨天', '晴天']
  const places = ['公园', '书店', '地铁', '菜场', '操场', '阳台', '河堤', '巷口', '茶馆', '影院']
  const actions = ['散步', '买花', '听歌', '喝茶', '遛弯', '看云', '晒暖', '买菜', '吹风', '发呆']
  const pairs = []
  for (let i = 0; i < 40; i++) {
    pairs.push({
      sid: i < 6 ? 'topic-only-sess' : `sess-${i}`,
      user: `聊聊今天第${i}件日常小事`,
      bot: i < 5
        ? `那位摄影师拍得真自然，第${i}张构图很舒服。`
        : i === 7
          ? '删了，C:\\Users\\demo\\fish-memory 这个空目录已经没了。'
          : i >= 10 && i < 14
            ? `忙完第${i}轮就想端碗热乎白饭配菜吃。`
            : `${times[i % times.length]}去${places[Math.floor(i / 4) % places.length]}${actions[(i * 7) % actions.length]}，挺惬意（第${i}天）。`,
    })
  }
  const { profile, positiveExamples } = mineInventory(pairs)
  const terms = profile.overRepresentedPhrases.map(x => x.term)
  assert.ok(!terms.includes('摄影师'), 'Single-session topic noun must be excluded by cross-session spread filter')
  assert.ok(terms.some(t => t.includes('热乎白饭') || t.includes('白饭')), `Multi-session phrase should survive, got ${JSON.stringify(terms)}`)
  assert.ok(positiveExamples.every(c => !c.bot.includes('C:\\Users')), 'Bot replies containing filesystem paths must be excluded from candidates')

  // Auto-whitelist LLM signatures (with opt-out), rate=null for AI terms, personaId dataDir isolation, and version-aware refresh
  const fakeHome = releaseFixture(t)
  let provided = null
  const routes = {}
  const mockEvents = []
  for (let i = 1; i <= 12; i++) {
    mockEvents.push(
      { type: 'turn/start', data: { turn: i } },
      { type: 'user/message', data: { source: { kind: 'user' }, content: `今天第${i}次聊晚饭` } },
      { type: 'assistant/message', data: { message: { content: `楼下那家面馆汤头挺鲜，第${i}回吃都不腻。` } } },
      { type: 'turn/end', data: { turn: i, reason: { kind: 'completed' } } },
    )
  }
  const mockCtx = {
    agents: { list: () => [{ model: { current: () => ({ provider: 'deepseek', model: 'deepseek-flash' }) } }] },
    on: () => () => {},
    provide: (_n, v) => { provided = v; return () => {} },
    sessionPersistence: {
      list: async () => [{ id: 's-v51', meta: { id: 's-v51' } }],
      open: async () => ({ meta: { id: 's-v51' }, read: async () => ({ events: mockEvents }), close: async () => {} }),
    },
    inject: (_d, fn) => fn({ effect: f => f(), webServer: { register(r) { routes[r.path] = r.handler; return () => {} } } }),
  }
  const dispose = applyCordisPlugin(mockCtx, {
    dshHome: fakeHome,
    personaId: 'cat_bot',
    autoMineOnStart: false,
    llmReviewEnabled: true,
    callLlmFn: async () => ({
      finishKind: 'stop',
      text: JSON.stringify({
        summary: '整体自然，偶有固定口癖。',
        slopPatterns: [{ id: 'p1', title: '结尾追问', layer: 'L3', description: '结尾爱问问题', evidence: ['吃啥？'], positiveAction: { label: '直接落句', instruction: '说完直接用陈述句结束。' } }],
        personaSignatures: [{ term: '本喵', reason: '角色自称' }],
        goodReplyIndices: [0],
        overusedTerms: ['随时待命喵'],
      }) + '\n以上是本次审稿结果。', // verifies balanced-brace extraction with trailing prose!
    }),
  })
  t.after(dispose)

  const res = await provided.remine()
  assert.equal(res.skipped, false)
  const aiTerm = res.profile.overRepresentedPhrases.find(x => x.term === '随时待命喵')
  assert.equal(aiTerm?.source, 'llm_review')
  assert.equal(aiTerm?.rate, null, 'LLM-discovered terms must NOT fabricate a fake numeric rate')

  const callApi = async (route, method, body = null) => {
    let out = null
    await routes[route](
      {
        method,
        socket: { remoteAddress: '127.0.0.1' },
        headers: { 'content-type': 'application/json', 'x-dsh-anti-slop-client': '1' },
        on(ev, fn) {
          if (ev === 'data' && body) fn(Buffer.from(JSON.stringify(body)))
          if (ev === 'end') fn()
        },
      },
      { writeHead() {}, end(s) { out = JSON.parse(s) } },
    )
    return out
  }
  const st = await callApi('/api/dsh-anti-slop/status', 'GET')
  assert.ok(st.value.dataDir.includes(path.join('personas', 'cat_bot')), 'Non-default personaId must isolate dataDir')
  assert.ok(st.value.allowlistTerms.includes('本喵'), 'LLM-recommended persona signature must be auto-whitelisted')
  assert.ok(st.value.activeRemediation?.directivePreview.includes('这轮就当熟人随口聊天'), 'Status must expose live directivePreview')

  // Opt-out persists across subsequent remine
  await callApi('/api/dsh-anti-slop/mutate', 'POST', { action: 'toggle_allowlist_term', term: '本喵' })
  await provided.remine()
  const stAfter = await callApi('/api/dsh-anti-slop/status', 'GET')
  assert.equal(stAfter.value.allowlistTerms.includes('本喵'), false, 'User-dismissed signature must stay out of allowlist on re-scan')

  // Version-aware invalidation: stamping old pluginVersion causes non-forced bootstrap mine to re-run
  const pPath = path.join(st.value.dataDir, 'slop-profile.json')
  const oldP = JSON.parse(fs.readFileSync(pPath, 'utf8'))
  oldP.pluginVersion = '0.5.0'
  fs.writeFileSync(pPath, JSON.stringify(oldP))
  assert.equal(JSON.parse(fs.readFileSync(pPath, 'utf8')).pluginVersion, '0.5.0')
})

test('settings UI renders and sends mutate requests', async () => {
  const pkgRoot = fileURLToPath(new URL('..', import.meta.url))
  const code = fs.readFileSync(path.join(pkgRoot, 'adapters/dsh/client.js'), 'utf8')
  let loaded = null
  const fetchCalls = []
  const sandbox = {
    window: { __ModuleLoader__: { load(def) { loaded = def } } },
    console,
    setTimeout,
    clearTimeout,
    fetch: async (url, init) => {
      fetchCalls.push({ url, init })
      return { ok: true, json: async () => ({ ok: true, value: { shadowMode: false } }) }
    },
  }
  vm.runInNewContext(code, sandbox)
  assert.equal(loaded?.id, 'dsh-anti-slop')

  const fakeStatus = {
    shadowMode: false,
    skipCodingTurns: true,
    llmReviewEnabled: true,
    allowedPresets: ['persona'],
    allowedSessionCwds: [],
    observedPresets: ['standard', 'persona'],
    allowlistTerms: ['本喵'],
    adoptedPatternIds: ['p1'],
    ruleSettings: { preserveActionBrackets: false, preserveCuteParticles: false },
    lastMinedAt: '2026-12-03T06:00:00.000Z',
    nextMineAt: '2026-12-10T06:00:00.000Z',
    activeRemediation: {
      injectingNow: true,
      adoptedLlmActions: [{ id: 'llm_p1', label: '直接落句', instruction: '说完直接用陈述句结束。' }],
      selectedExampleCount: 1,
      directivePreview: '【本轮表达节奏】直接落句：说完直接用陈述句结束。',
    },
    llmReview: {
      ok: true,
      summary: '结尾偏爱反问',
      slopPatterns: [{ id: 'p1', title: '结尾追问', layer: 'L3', description: '结尾总问问题', positiveAction: { id: 'llm_p1', label: '直接落句', instruction: '说完直接用陈述句结束。' } }],
      personaSignatures: [{ term: '本喵', reason: '角色自称' }],
    },
    profile: {
      overRepresentedSelfRefs: [{ term: '本喵', rate: 0.2 }],
      overRepresentedPhrases: [{ term: '随时待命喵', rate: null, source: 'llm_review' }],
      overRepresentedTails: [],
      scannedSources: { count: 5 },
    },
    selectedExamples: ['楼下牛肉面凑合一下。'],
    maxExamples: 10,
    candidateExamples: [{ sid: 'sess-abc123', user: '吃啥', bot: '楼下牛肉面凑合一下。' }],
    recentAudits: [{ ts: '2026-12-03T06:00:00Z', scene: 'private_chat', score: 1.2, threshold: 4, wouldTriggerRegen: false, reasons: [], user: '吃啥', bot: '面条' }],
  }

  let stateIdx = 0
  const mockReact = {
    useState: (init) => {
      const idx = stateIdx++
      if (idx === 0) return [fakeStatus, () => {}]
      if (idx === 2) return [false, () => {}]
      return [init, () => {}]
    },
    useEffect: () => {},
    useCallback: (fn) => fn,
  }
  const mockJsx = { jsx: (t, p) => ({ t, p }), jsxs: (t, p) => ({ t, p }) }
  const exp = loaded.factory((id) => (id === 'react' ? mockReact : mockJsx))

  let registeredSection = null
  let registeredComponent = null
  const dicts = {}
  exp.apply({
    effect: (fn) => fn(),
    locale: {
      register: (ns, d) => { dicts[ns] = d; return () => {} },
      bind: (ns) => (k) => dicts[ns]?.zh?.[k] || k,
    },
    slots: {
      inject: (_slot, cb) => cb(),
      register: (def, comp) => { registeredSection = def; registeredComponent = comp; return () => {} },
    },
  })
  assert.ok(registeredSection && typeof registeredComponent === 'function', 'client.js must register settings.section slot and component')
  const props = typeof registeredSection.inject === 'function' ? registeredSection.inject() : {}
  const tree = registeredComponent(props)

  // Walk entire JSX tree and collect text + button handlers
  const texts = []
  const buttons = []
  const walk = (node) => {
    if (node == null || typeof node === 'boolean') return
    if (typeof node === 'string' || typeof node === 'number') { texts.push(String(node)); return }
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.t === 'button' && typeof node.p?.onClick === 'function') buttons.push(node)
    if (node.p?.children !== undefined) walk(node.p.children)
  }
  walk(tree)
  const joined = texts.join('\n')
  assert.match(joined, /随时待命喵 \(AI\)/, 'LLM-mined term must display (AI) badge instead of fake %')
  assert.match(joined, /当前生效的改进措施/, 'Panel must render Active Remediation preview card')
  assert.match(joined, /【本轮表达节奏】直接落句/, 'Panel must display next-turn directivePreview')
  assert.match(joined, /来源会话：sess-abc123/, 'Candidate must display source session id')

  // Trigger mode toggle button click and verify X-DSH-Anti-Slop-Client header + mutate endpoint
  const modeBtn = buttons.find(b => String(b.p?.children || '').includes('切回观察模式'))
  assert.ok(modeBtn, 'Mode toggle button should be rendered')
  await modeBtn.p.onClick()
  assert.equal(fetchCalls[0]?.url, '/api/dsh-anti-slop/mutate')
  assert.equal(fetchCalls[0]?.init?.headers?.['X-DSH-Anti-Slop-Client'], '1')
})

test('conversational tics, written boilerplate, no false positives on edge cases', () => {
  // All 4 Fish-slop categories in normal-length paragraphs (>8 chars per sentence)
  const claimCatch = scoreReply({
    userText: '我觉得这次改版太赶了',
    botText: '这条我认，认得实。你这句接得漂亮，这个账我记住了，明天上线前我一定再盯一遍。',
  })
  assert.ok(claimCatch.score >= 3.5, `Claim/catch fish-slop must cross 3.5, got ${claimCatch.score} (${claimCatch.reasons.join(', ')})`)
  assert.ok(claimCatch.breakdown.conversational >= 3.5)

  const weightCmp = scoreReply({
    userText: '我打算把旧功能删掉',
    botText: '这句话稳，比刚才平多了，而且比之前的都重，既然你拿定主意了那就照这个来。',
  })
  assert.ok(weightCmp.score >= 3.5, `Weight-compare fish-slop must cross 3.5, got ${weightCmp.score}`)
  assert.ok(weightCmp.reasons.some(r => r.startsWith('convo_weight_compare')))

  const guardian = scoreReply({
    userText: '凌晨两点还在改 PPT 睡不着',
    botText: '行了别硬撑了，回去睡吧，睡吧，我守着。你去，我跟，我不拦也不催你。',
  })
  assert.ok(guardian.score >= 3.5, `Guardian-comfort fish-slop must cross 3.5, got ${guardian.score}`)
  assert.ok(guardian.reasons.some(r => r.startsWith('convo_guardian_comfort')))

  const mindread = scoreReply({
    userText: '总觉得同事对我有意见',
    botText: '你这句话是问别人还是问自己？这话是她告诉你的，还是你自己想明白的？什么心思都写在脸上了。',
  })
  assert.ok(mindread.score >= 3.5, `Mindread/rhetorical fish-slop must cross 3.5, got ${mindread.score}`)
  assert.ok(mindread.reasons.some(r => r.startsWith('convo_mindread_rhetorical')))

  // DeepSeek written boilerplate combo escalation + linguistic breakdown
  const dsHeavy = scoreReply({
    userText: '这个方案能直接上生产吗？',
    botText: '这是一个非常好的问题。首先，我们需要明确一个核心概念。其次，从技术层面来看，该方案具有一定的优势，也存在一定的局限性。值得注意的是，我们不能一概而论。综上所述，如果你愿意，我可以继续为你提供更加详细的分析。',
  })
  assert.ok(dsHeavy.score >= 8.0, `Heavy DeepSeek boilerplate combo should score high, got ${dsHeavy.score}`)
  assert.ok(dsHeavy.breakdown.linguistic >= 8.0)
  assert.ok(dsHeavy.reasons.some(r => r.startsWith('slop_combo_stack')))

  // Conversational padding (接住 / 我懂你 / 仪式化认错)
  const convoPad = scoreReply({
    userText: '问题在上下文太脏了',
    botText: '哈哈，这个我接住了！你这个点说得特别好，我完全懂你的意思，我们顺着这个思路往下聊。',
  })
  assert.ok(convoPad.score >= 3.5, `Conversational padding should cross 3.5, got ${convoPad.score}`)

  // Boundary false-positive guards (natural single usage & quoted mentions must stay well below threshold)
  const singleFirst = scoreReply({
    userText: '写个提示词要注意啥？',
    botText: '首先把输出格式写死，别让模型自由发挥，不然解析起来特别麻烦。',
  })
  assert.equal(singleFirst.score, 0, `Single normal '首先' must not be penalized, got ${singleFirst.score} (${singleFirst.reasons.join(', ')})`)

  const quotedFish = scoreReply({
    userText: '刚才提到的“这条我认”是什么意思？',
    botText: '就是大家调侃模型爱说“这条我认”这种固定口癖，听多了挺出戏的。',
  })
  assert.equal(quotedFish.score, 0, `Quoted fish-slop mention must not be penalized, got ${quotedFish.score} (${quotedFish.reasons.join(', ')})`)

  const conciseCorrection = scoreReply({
    userText: '你刚才那个命令跑不通啊',
    botText: '确实是我弄错了，Windows 下得把单引号换成双引号再跑。',
  })
  assert.ok(conciseCorrection.score < 2.0, `Concise natural correction must stay low, got ${conciseCorrection.score}`)
})

test('topic nouns filtered; code/doc replies skipped in audit', async t => {
  // Cross-session topic nouns must be excluded even when spanning >=2 sessions, while real catchphrases survive
  const pairs = []
  for (let i = 0; i < 6; i++) {
    pairs.push({
      sid: i < 3 ? 'photo-sess-1' : 'photo-sess-2',
      user: `今天出去拍照光线真不错第${i}次`,
      bot: `那位摄影师构图确实讲究，待会记进小本本里回头照着拍第${i}次。`,
    })
  }
  for (let i = 0; i < 14; i++) {
    pairs.push({ sid: 'daily-sess', user: `日常聊天${i}`, bot: `今天天气挺舒服的，午饭吃面条就行第${i}轮。` })
  }
  const mined = mineInventory(pairs)
  const minedTerms = mined.profile.overRepresentedPhrases.map(x => x.term)
  assert.ok(!minedTerms.includes('摄影师'), `Cross-session topic noun 摄影师 must be filtered, got: ${minedTerms.join(', ')}`)
  assert.ok(minedTerms.includes('记进小本本'), `Real catchphrase 记进小本本 should still be mined, got: ${minedTerms.join(', ')}`)

  // Online shadow audit skips code/structured Markdown doc replies even when user prompt is casual & no tools ran
  const tmpDir = releaseFixture(t)
  const listeners = {}
  const session = { id: 'sess-doc', cwd: tmpDir, deriveMessages: () => [] }
  const docAgent = {
    id: 'a-doc',
    session,
    ctx: { systemPrompt: { context: () => () => {} } },
  }
  const mockCtx = {
    provide: () => () => {},
    on: (ev, fn) => { listeners[ev] = fn; return () => { delete listeners[ev] } },
    agents: { list: () => [docAgent] },
  }
  const dispose = applyCordisPlugin(mockCtx, { dataDir: tmpDir, shadowMode: true, autoMineOnStart: false, llmReviewEnabled: false })
  t.after(dispose)

  // Casual prompt, no tool calls, but bot replies with a structured Markdown document containing **bold**
  const docReply = '## 一、方案对比\n**核心结论**：先灰度发布。\n\n## 二、回滚步骤\n1. 备份旧配置\n2. 覆盖重启'
  await listeners['agent/pre-step'](
    { agent: docAgent, turn: 1, step: 0, messages: [{ id: 'm1', role: 'user', content: '给我整理一下上线步骤' }] },
    async () => undefined,
  )
  listeners['session/event'](session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: docReply }] } } })
  listeners['session/event'](session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })

  // Normal casual chat reply with **bold** should still be audited
  const chatReply = '**重点总结**：今晚吃火锅准没错！'
  await listeners['agent/pre-step'](
    { agent: docAgent, turn: 2, step: 0, messages: [{ id: 'm2', role: 'user', content: '今晚吃什么好' }] },
    async () => undefined,
  )
  listeners['session/event'](session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: chatReply }] } } })
  listeners['session/event'](session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })

  const auditFile = path.join(tmpDir, 'logs', 'shadow_audit.jsonl')
  assert.ok(fs.existsSync(auditFile), 'shadow_audit.jsonl should exist for casual chat turn')
  const audits = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l))
  assert.equal(audits.length, 1, `Structured Markdown doc reply should be skipped; expected 1 audit, got ${audits.length}`)
  assert.equal(audits[0].user, '今晚吃什么好')
})

test('llm review is off by default and makes no calls', async t => {
  const dir = releaseFixture(t)
  let provided = null
  let llmCalls = 0
  const mockEvents = []
  for (let i = 1; i <= 12; i++) {
    mockEvents.push(
      { type: 'turn/start', data: { turn: i } },
      { type: 'user/message', data: { source: { kind: 'user' }, content: `今天第${i}次聊日常` } },
      { type: 'assistant/message', data: { message: { content: `楼下那家生煎刚出锅还烫嘴，第${i}回吃挺香。` } } },
      { type: 'turn/end', data: { turn: i, reason: { kind: 'completed' } } },
    )
  }
  const mockCtx = {
    agents: { list: () => [{ model: { current: () => ({ provider: 'deepseek', model: 'deepseek-flash' }) } }] },
    on: () => () => {},
    provide: (_n, v) => { provided = v; return () => {} },
    sessionPersistence: {
      list: async () => [{ id: 's-optin', meta: { id: 's-optin' } }],
      open: async () => ({ meta: { id: 's-optin' }, read: async () => ({ events: mockEvents }), close: async () => {} }),
    },
    llm: {
      prepareCall: async () => {
        llmCalls++
        throw new Error('should_not_be_called_by_default')
      },
    },
  }
  const dispose = applyCordisPlugin(mockCtx, { dataDir: dir, autoMineOnStart: false })
  t.after(dispose)

  const res = await provided.remine()
  assert.equal(res.skipped, false, 'Local mining should still succeed with default settings')
  assert.equal(llmCalls, 0, 'AI deep review must NOT invoke host LLM when disabled by default')
  assert.equal(res.llmReview, null)

  // Bundle patch must also ship with llmReviewEnabled: false so real DSH installs stay opt-in
  const patchYml = fs.readFileSync(new URL('../adapters/dsh/cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patchYml, /llmReviewEnabled:\s*false/, 'cordis.patch.yml must default llmReviewEnabled to false')
})

test('multi-paragraph 第一/第二/第三; casual 怎么办; duplicate instances', async t => {
  // Multi-paragraph 第一 / 第二 / 第三 must be caught (previously scored 0 due to newline break)
  const multiPara = scoreReply({
    userText: '那你说怎么办呀老兄',
    botText: '办法其实不复杂，我列三条：\n\n第一，规则别再写成反面禁令，要写该干什么。\n\n第二，交给我一条自检，换个话题还成立就删。\n\n第三，别怕我偶尔说长，自然就不会滑回模板。',
  })
  assert.ok(multiPara.score >= 2.4, `Multi-paragraph 第一/第二/第三 must score >= 2.4, got ${multiPara.score} (${multiPara.reasons.join(', ')})`)
  assert.ok(multiPara.reasons.some(r => r.startsWith('ai_template_connector')))

  // Casual "那你说怎么办呀" must not be trapped as direct_qa
  const { isDirectQuestion } = await import('../core/scene-router.mjs')
  assert.equal(isDirectQuestion('那你说怎么办呀老兄'), false, 'Casual 怎么办 should rotate actions instead of direct_qa')
  assert.equal(isDirectQuestion('这个插件怎么装？'), true, 'Concrete operational 怎么装 must still route to direct_qa')

  // Duplicate Cordis instances on the same event bus & agent must only write one audit record
  const tmpDir = releaseFixture(t)
  const bus = { 'agent/pre-step': [], 'session/event': [] }
  const session = { id: 'sess-dedup', cwd: tmpDir, deriveMessages: () => [] }
  const sharedAgent = {
    id: 'a-shared',
    session,
    ctx: { systemPrompt: { context: () => () => {} } },
  }
  const mkCtx = () => ({
    provide: () => () => {},
    on: (ev, fn) => {
      (bus[ev] ||= []).push(fn)
      return () => { bus[ev] = (bus[ev] || []).filter(x => x !== fn) }
    },
    agents: { list: () => [sharedAgent] },
  })
  const d1 = applyCordisPlugin(mkCtx(), { dataDir: tmpDir, shadowMode: true, autoMineOnStart: false, llmReviewEnabled: false })
  const d2 = applyCordisPlugin(mkCtx(), { dataDir: tmpDir, shadowMode: false, autoMineOnStart: false, llmReviewEnabled: false })
  t.after(() => { d2(); d1() })

  for (const fn of bus['agent/pre-step']) {
    await fn({ agent: sharedAgent, turn: 1, step: 0, messages: [{ id: 'm1', role: 'user', content: '今晚吃什么好' }] }, async () => undefined)
  }
  for (const fn of bus['session/event']) {
    fn(session, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '楼下牛肉面凑合一下吧。' }] } } })
    fn(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  }

  const auditFile = path.join(tmpDir, 'logs', 'shadow_audit.jsonl')
  assert.ok(fs.existsSync(auditFile))
  const lines = fs.readFileSync(auditFile, 'utf8').trim().split(/\r?\n/)
  assert.equal(lines.length, 1, `Duplicate instances on the same agent must write exactly 1 audit line, got ${lines.length}`)
})

test('neutral examples until user adds their own', async () => {
  const { buildGenerationDirective, DEFAULT_NEUTRAL_EXAMPLES } = await import('../core/prompt-builder.mjs')
  const action = { id: 'detail', label: '接细节', instruction: '直接抓细节聊。' }

  const fallbackDir = buildGenerationDirective({ action, positiveExamples: [] })
  assert.ok(DEFAULT_NEUTRAL_EXAMPLES.some(ex => fallbackDir.includes(ex.bot)), 'Empty user examples should fall back to neutral casual examples')
  assert.doesNotMatch(fallbackDir, /聊到「」时/, 'Manual/neutral examples without user prompt must not render empty quotes')

  const customDir = buildGenerationDirective({ action, positiveExamples: [{ bot: '行那我先去泡碗面。' }] })
  assert.ok(customDir.includes('行那我先去泡碗面。'), 'User custom example must be included')
  assert.ok(DEFAULT_NEUTRAL_EXAMPLES.every(ex => !customDir.includes(ex.bot)), 'Fallback examples must step aside once user adds custom examples')
})
