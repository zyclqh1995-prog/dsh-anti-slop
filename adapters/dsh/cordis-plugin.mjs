// DSH Cordis Host Adapter (`adapters/dsh/cordis-plugin.mjs`)
// Follows DSH Cordis plugin conventions (`name`, `inject`, `apply(ctx, config)`).
// Default `shadowMode: true`: observes real host `scene` + `sessionId`, scores assistant replies,
// writes dual-track logs (`raw_outputs.jsonl` + `shadow_audit.jsonl`) WITHOUT mutating replies.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hardStrip } from '../../core/hard-strip.mjs'
import { scoreReply } from '../../core/local-scorer.mjs'
import { isCodeOrDocumentReply } from '../../core/scene-router.mjs'
import { discoverAndLoadHistory, discoverAndLoadHistoryAsync, isAbortedTurnReason, mineInventory, parseDshSessionEvents, writeMinedArtifacts } from '../../offline/mine-inventory.mjs'
import { runLlmSlopReview } from '../../offline/llm-reviewer.mjs'
import { lintPersonaText } from '../../offline/persona-lint.mjs'
import { appendBoundedJsonl, createAntiSlopPlugin } from './index.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const PLUGIN_RPC_RE = /^(?:wake|say|boot|report|letter|sleep|nudge|probe|turn|sys)[-_]/i
const PLUGIN_VERSION = (() => {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8')).version || '0.5.4')
  } catch {
    return '0.5.4'
  }
})()

export const BRIDGE_STATUS_PATH = '/api/dsh-anti-slop/status'
export const BRIDGE_MUTATE_PATH = '/api/dsh-anti-slop/mutate'
export const TRUSTED_UI_HEADER = 'x-dsh-anti-slop-client'

export const name = 'anti-slop'
export const inject = ['systemPrompt', 'agents', 'sessions']

function isLoopbackRequest(req) {
  const ip = String(req?.socket?.remoteAddress || req?.ip || '').trim()
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1'
}

function hasJsonContentType(req) {
  const ct = String(req?.headers?.['content-type'] || '').toLowerCase()
  return ct.includes('application/json')
}

function hasTrustedUiHeader(req) {
  return String(req?.headers?.[TRUSTED_UI_HEADER] || '').trim() === '1'
}

function isSameOriginRequest(req) {
  const fetchSite = String(req?.headers?.['sec-fetch-site'] || '').trim().toLowerCase()
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') return false

  const origin = String(req?.headers?.origin || '').trim()
  const host = String(req?.headers?.host || '').trim()
  if (origin) {
    if (!host) return false
    try {
      return new URL(origin).host === host
    } catch {
      return false
    }
  }
  const referer = String(req?.headers?.referer || '').trim()
  if (referer && host) {
    try {
      return new URL(referer).host === host
    } catch {
      return false
    }
  }
  return true
}

function writeJson(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(body)
}

async function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve) => {
    const chunks = []
    let total = 0
    req.on('data', chunk => {
      total += chunk.length
      if (total <= maxBytes) chunks.push(chunk)
    })
    req.on('end', () => {
      if (total > maxBytes) return resolve(undefined)
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch {
        resolve(undefined)
      }
    })
    req.on('error', () => resolve(undefined))
  })
}

function writeAtomicJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8')
  fs.renameSync(tmp, filePath)
}

function readTailJsonl(filePath, limit = 20) {
  if (!fs.existsSync(filePath)) return []
  try {
    return fs.readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-limit)
      .reverse()
      .map(l => { try { return JSON.parse(l) } catch { return null } })
      .filter(Boolean)
  } catch {
    return []
  }
}

function normDir(p) {
  if (!p) return ''
  let s = String(p).trim().replace(/[\\/]+$/, '')
  if (!s) return ''
  try { s = path.resolve(s) } catch {}
  return process.platform === 'win32' ? s.toLowerCase() : s
}

export function isSubagent(agent) {
  if (!agent || typeof agent !== 'object') return false
  const header = agent?.session?.header
  const headerDepth = Number(header?.delegationDepth ?? 0)
  const runtimeDepth = Number(agent?.options?.subagentDepth ?? 0)
  if (headerDepth > 0 || runtimeDepth > 0) return true
  if (header?.parentSession || agent?.parentSession) return true
  if (String(header?.origin || '').toLowerCase() === 'subagent') return true
  if (header?.parentSessionId || agent?.parentSessionId || agent?.session?.isSubagent === true) return true
  return false
}

export function resolveAgentPreset(agent) {
  if (!agent || typeof agent !== 'object') return ''
  if (typeof agent.preset === 'string' && agent.preset.trim()) return agent.preset.trim()
  if (typeof agent.options?.agentPreset === 'string' && agent.options.agentPreset.trim()) return agent.options.agentPreset.trim()
  if (typeof agent.session?.projections?.agentPreset === 'string' && agent.session.projections.agentPreset.trim()) {
    return agent.session.projections.agentPreset.trim()
  }
  const history = getSessionHistory(agent.session)
  for (let i = history.length - 1; i >= 0; i--) {
    const ev = history[i]
    if (ev?.type === 'agent-preset/selected' && typeof ev.data?.agentPreset === 'string') {
      return ev.data.agentPreset.trim()
    }
  }
  if (typeof agent.session?.header?.agentPreset === 'string' && agent.session.header.agentPreset.trim()) {
    return agent.session.header.agentPreset.trim()
  }
  return ''
}

export function resolveAgentCwd(agent) {
  return String(
    agent?.session?.header?.cwd ??
    agent?.header?.cwd ??
    agent?.session?.cwd ??
    ''
  ).trim()
}

function isHumanUserMessage(msg) {
  if (!msg) return false
  if (typeof msg === 'string') return !msg.trim().startsWith('<system-reminder>')
  const role = String(msg.role || msg.type || '').toLowerCase().trim()
  if (role && role !== 'user' && role !== 'human') return false
  const src = msg.source
  if (src && typeof src === 'object') {
    if (src.kind && src.kind !== 'user') return false
    if (src.rpcId && PLUGIN_RPC_RE.test(String(src.rpcId))) return false
  }
  const text = extractTextFromMessage(msg)
  if (!text || text.startsWith('<system-reminder>')) return false
  return true
}

function extractTextFromMessage(msg) {
  if (!msg) return ''
  if (typeof msg === 'string') return msg.trim()
  if (typeof msg.content === 'string') return msg.content.trim()
  if (typeof msg.text === 'string') return msg.text.trim()
  if (Array.isArray(msg.content)) {
    return msg.content
      .map(part => (typeof part === 'string' ? part : String(part?.text || '')))
      .join('')
      .trim()
  }
  return ''
}

// Infer scene from DSH session / message transport metadata (group_tool | public_comment | private_chat)
export function inferHostScene(agent, message = null) {
  const meta = {
    ...(agent?.session?.meta || {}),
    ...(agent?.session?.metadata || {}),
    ...(message?.meta || {}),
    ...(message?.metadata || {}),
  }
  const channel = String(meta.channel || meta.platform || meta.source || agent?.session?.channel || '').toLowerCase()
  const convType = String(meta.conversationType || meta.chatType || meta.scene || '').toLowerCase()

  if (convType.includes('group') || meta.isGroup === true) return 'group_tool'
  if (convType.includes('comment') || channel.includes('bilibili') || channel.includes('bili')) return 'public_comment'
  return 'private_chat'
}

function isUserRoleMessage(msg) {
  if (!msg) return false
  if (typeof msg === 'string') return true
  const role = String(msg.role || msg.type || '').toLowerCase().trim()
  if (!role) return true
  return role === 'user' || role === 'human'
}

function getSessionHistory(session) {
  if (!session) return []
  if (typeof session.deriveMessages === 'function') {
    try { return session.deriveMessages() || [] } catch {}
  }
  return session.messages || session.history || []
}

function extractAssistantTextFromContent(content) {
  if (!content) return ''
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    return content
      .filter(p => typeof p === 'string' || p?.type === 'text')
      .map(p => (typeof p === 'string' ? p : String(p?.text || '')))
      .join('')
      .trim()
  }
  return ''
}

function extractAssistantEventText(event) {
  const msg = event?.data?.message || event?.message
  if (msg) {
    const role = String(msg.role || '').toLowerCase()
    if (!role || role === 'assistant' || role === 'bot' || role === 'model') {
      const t = extractAssistantTextFromContent(msg.content ?? msg.text)
      if (t) return t
    }
  }
  if (event?.data?.text || event?.data?.content) {
    return extractAssistantTextFromContent(event.data.content ?? event.data.text)
  }
  if (event?.text || event?.content) {
    return extractAssistantTextFromContent(event.content ?? event.text)
  }
  return ''
}

function extractNewAssistantText(session, event, watermark = 0, pendingText = '') {
  // Priority 1: real DSH `assistant/message` buffered for this turn
  if (pendingText) return pendingText
  // Priority 2: direct payload on event (if any)
  const direct = extractAssistantEventText(event)
  if (direct) return direct
  // Priority 3: fallback to session.deriveMessages() / session.messages strictly AFTER watermark
  const history = getSessionHistory(session)
  for (let i = history.length - 1; i >= watermark; i--) {
    const m = history[i]
    const role = String(m?.role || '').toLowerCase()
    if (role === 'assistant' || role === 'bot' || role === 'model') {
      const t = extractAssistantTextFromContent(m?.content ?? m?.text)
      if (t) return t
    }
  }
  return ''
}

export function apply(ctx, config = {}) {
  if (config.enabled === false) return () => {}

  const personaId = String(config.personaId || 'default').trim() || 'default'
  const dshHome = config.dshHome || DSH_HOME
  const safePersonaDir = personaId.replace(/[^a-zA-Z0-9_-]/g, '_') || 'default'
  const defaultDataDir = personaId === 'default'
    ? path.join(dshHome, 'anti-slop')
    : path.join(dshHome, 'anti-slop', 'personas', safePersonaDir)
  const dataDir = path.resolve(config.dataDir || defaultDataDir)
  const configPath = config.configPath || path.join(__dirname, 'config.json')
  const autoMineOnStart = config.autoMineOnStart !== false // auto-scan history on first boot / stale profile
  const autoRefreshDays = Number(config.autoRefreshDays) > 0 ? Number(config.autoRefreshDays) : 7
  const maxLogBytes = Number(config.maxLogBytes) > 0 ? Number(config.maxLogBytes) : 2 * 1024 * 1024
  const maxLogLines = Number(config.maxLogLines) > 0 ? Number(config.maxLogLines) : 500
  const logPath = path.join(dataDir, 'anti-slop-host.log')
  const shadowAuditPath = path.join(dataDir, 'logs', 'shadow_audit.jsonl')
  const rawLogPath = path.join(dataDir, 'logs', 'raw_outputs.jsonl')
  const runtimeSettingsPath = path.join(dataDir, 'runtime-settings.json')
  const llmReviewPath = path.join(dataDir, 'llm-review.json')

  const readLlmReview = () => {
    if (!fs.existsSync(llmReviewPath)) return null
    try { return JSON.parse(fs.readFileSync(llmReviewPath, 'utf8')) } catch { return null }
  }

  const normStringList = (arr, fallback = []) => {
    const src = Array.isArray(arr) ? arr : fallback
    return [...new Set((Array.isArray(src) ? src : []).map(s => String(s || '').trim()).filter(Boolean))]
  }

  // Runtime settings (editable live from DSH Settings UI, no restart required)
  const loadUiSettings = () => {
    let saved = {}
    if (fs.existsSync(runtimeSettingsPath)) {
      try { saved = JSON.parse(fs.readFileSync(runtimeSettingsPath, 'utf8')) || {} } catch {}
    }
    const savedRules = saved.ruleSettings && typeof saved.ruleSettings === 'object' ? saved.ruleSettings : {}
    const cfgRules = config.ruleSettings && typeof config.ruleSettings === 'object' ? config.ruleSettings : {}
    return {
      shadowMode: typeof saved.shadowMode === 'boolean' ? saved.shadowMode : (config.shadowMode !== false),
      injectActionInShadow: typeof saved.injectActionInShadow === 'boolean' ? saved.injectActionInShadow : (config.injectActionInShadow === true),
      historySources: normStringList(saved.historySources, config.historySources),
      onlyCustomSources: typeof saved.onlyCustomSources === 'boolean'
        ? saved.onlyCustomSources
        : (typeof config.onlyCustomSources === 'boolean' ? config.onlyCustomSources : true),
      allowlistTerms: normStringList(saved.allowlistTerms, config.allowlistTerms),
      dismissedAllowlistTerms: normStringList(saved.dismissedAllowlistTerms, []),
      ruleSettings: {
        preserveActionBrackets: typeof savedRules.preserveActionBrackets === 'boolean'
          ? savedRules.preserveActionBrackets
          : Boolean(cfgRules.preserveActionBrackets),
        preserveCuteParticles: typeof savedRules.preserveCuteParticles === 'boolean'
          ? savedRules.preserveCuteParticles
          : Boolean(cfgRules.preserveCuteParticles),
        preserveArchiveSlot: typeof savedRules.preserveArchiveSlot === 'boolean'
          ? savedRules.preserveArchiveSlot
          : Boolean(cfgRules.preserveArchiveSlot),
      },
      allowedPresets: normStringList(saved.allowedPresets, config.allowedPresets),
      blockedPresets: normStringList(saved.blockedPresets, config.blockedPresets),
      allowedSessionCwds: normStringList(saved.allowedSessionCwds, config.allowedSessionCwds),
      skipCodingTurns: typeof saved.skipCodingTurns === 'boolean'
        ? saved.skipCodingTurns
        : (config.skipCodingTurns !== false),
      llmReviewEnabled: typeof saved.llmReviewEnabled === 'boolean'
        ? saved.llmReviewEnabled
        : (config.llmReviewEnabled === true),
      reviewProvider: typeof saved.reviewProvider === 'string'
        ? saved.reviewProvider.trim()
        : String(config.reviewProvider || '').trim(),
      reviewModel: typeof saved.reviewModel === 'string'
        ? saved.reviewModel.trim()
        : String(config.reviewModel || '').trim(),
      adoptedPatternIds: normStringList(saved.adoptedPatternIds, []),
      dismissedPatternIds: normStringList(saved.dismissedPatternIds, []),
    }
  }
  let uiSettings = loadUiSettings()

  const saveUiSettings = (patch) => {
    uiSettings = { ...uiSettings, ...patch }
    writeAtomicJson(runtimeSettingsPath, uiSettings)
  }

  const observedPresets = new Set()
  function isAgentEligible(agent) {
    if (!agent || isSubagent(agent)) return false
    const preset = resolveAgentPreset(agent)
    if (preset && observedPresets.size < 16) observedPresets.add(preset)

    const allowedPresets = uiSettings.allowedPresets.map(s => s.toLowerCase())
    if (allowedPresets.length > 0) {
      if (!preset || !allowedPresets.includes(preset.toLowerCase())) return false
    }
    const blockedPresets = uiSettings.blockedPresets.map(s => s.toLowerCase())
    if (blockedPresets.length > 0 && preset && blockedPresets.includes(preset.toLowerCase())) {
      return false
    }
    const allowedCwds = uiSettings.allowedSessionCwds.map(normDir).filter(Boolean)
    if (allowedCwds.length > 0) {
      const gotCwd = normDir(resolveAgentCwd(agent))
      if (!gotCwd) return false
      const matched = allowedCwds.some(want => gotCwd === want || gotCwd.startsWith(want + path.sep))
      if (!matched) return false
    }
    return true
  }

  const readMyRefLines = () => {
    const p = path.join(dataDir, '我的口吻参考.md')
    if (!fs.existsSync(p)) return plugin.loadRuntimeData().positiveExamples.map(ex => ex.user ? `对方：${ex.user} -> 回复：${ex.bot}` : ex.bot)
    return fs.readFileSync(p, 'utf8')
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => /^[-*•]\s+/.test(l))
      .map(l => l.replace(/^[-*•]\s+/, '').trim())
      .filter(Boolean)
  }

  const writeMyRefLines = (items) => {
    const p = path.join(dataDir, '我的口吻参考.md')
    fs.mkdirSync(dataDir, { recursive: true })
    const content = [
      '# 我的口吻参考（由 DSH 设置页或记事本维护，保存立即生效）',
      '> 每条用 `- ` 开头，建议保留 2～4 条最像真人的回复。',
      '',
      ...items.map(x => `- ${x}`),
      '',
    ].join('\n')
    const tmp = `${p}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, p)
  }

  const diag = msg => {
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true })
      fs.appendFileSync(logPath, `${new Date().toISOString()} ${msg}\n`, 'utf8')
      const st = fs.statSync(logPath)
      if (st.size > 1024 * 1024) {
        const tail = fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean).slice(-400).join('\n') + '\n'
        const tmp = `${logPath}.${process.pid}.tmp`
        fs.writeFileSync(tmp, tail, 'utf8')
        fs.renameSync(tmp, logPath)
      }
    } catch {}
  }

  async function loadHostPersistencePairs() {
    const sp = (typeof ctx?.get === 'function' ? ctx.get('sessionPersistence') : null) || ctx?.sessionPersistence
    if (!sp || typeof sp.list !== 'function' || typeof sp.open !== 'function') return null
    try {
      const listed = await sp.list()
      if (!Array.isArray(listed) || !listed.length) return { pairs: [], sourcesCount: 0, sourceRoots: ['sessionPersistence'] }
      const pairs = []
      let sourcesCount = 0
      const recent = listed.slice(-150)
      for (const info of recent) {
        if (disposed) break
        const id = String(info?.id || info?.meta?.id || info?.header?.id || '')
        if (!id) continue
        let handle = null
        try {
          handle = await sp.open(id, 'read')
          const readRes = await handle.read()
          const events = Array.isArray(readRes) ? readRes : (readRes?.events || [])
          const header = handle.meta || handle.header || info?.meta || info?.header || null
          const p = parseDshSessionEvents(events, id, header)
          if (p.length) {
            pairs.push(...p)
            sourcesCount++
          }
        } catch {} finally {
          if (handle && typeof handle.close === 'function') {
            try { await handle.close() } catch {}
          }
        }
      }
      return { pairs, sourcesCount, sourceRoots: ['sessionPersistence'] }
    } catch {
      return null
    }
  }

  async function runBootstrapMineAsync(force = false) {
    try {
      const profilePath = path.join(dataDir, 'slop-profile.json')
      if (!force && fs.existsSync(profilePath)) {
        const existing = JSON.parse(fs.readFileSync(profilePath, 'utf8'))
        const ageMs = Date.now() - Date.parse(existing?.minedAt || 0)
        const sameVersion = existing?.pluginVersion === PLUGIN_VERSION
        if (sameVersion && Number.isFinite(ageMs) && ageMs < autoRefreshDays * 24 * 60 * 60 * 1000) {
          return { skipped: true, reason: 'fresh' }
        }
      }
      const useCustomOnly = uiSettings.historySources.length > 0 && uiSettings.onlyCustomSources !== false
      const spResult = !useCustomOnly ? await loadHostPersistencePairs() : null
      let { pairs, sourcesCount, sourceRoots } = spResult && spResult.pairs.length > 0
        ? spResult
        : await discoverAndLoadHistoryAsync({
            historySources: uiSettings.historySources,
            onlyCustomSources: uiSettings.onlyCustomSources,
            dshHome,
            dataDir,
          })
      // If custom sources exist AND onlyCustomSources is false, merge custom file pairs with sessionPersistence
      if (spResult && spResult.pairs.length > 0 && uiSettings.historySources.length > 0 && uiSettings.onlyCustomSources === false) {
        const extra = await discoverAndLoadHistoryAsync({
          historySources: uiSettings.historySources,
          onlyCustomSources: true,
          dshHome,
          dataDir,
        })
        pairs = [...pairs, ...extra.pairs]
        sourcesCount += extra.sourcesCount
        sourceRoots = [...sourceRoots, ...extra.sourceRoots]
      }
      const mined = mineInventory(pairs, {
        allowlistTerms: uiSettings.allowlistTerms,
        ruleSettings: uiSettings.ruleSettings,
      })
      const analyzedPairs = mined.profile.corpusStats.analyzedSample || 0
      // Check filtered casual sample count BEFORE overwriting existing profile!
      if (disposed) return { skipped: true, reason: 'disposed' }
      if (analyzedPairs < 10) {
        diag(`auto-mine skipped: totalPairs=${pairs.length} analyzedPairs=${analyzedPairs} (<10) across ${sourcesCount} sources; existing profile preserved`)
        return { skipped: true, reason: 'insufficient_history', totalPairs: pairs.length, pairs: analyzedPairs, sourcesCount, sourceRoots }
      }
      mined.profile.pluginVersion = PLUGIN_VERSION
      mined.profile.scannedSources = { count: sourcesCount, roots: sourceRoots }

      // Stage 2: First-install & periodic LLM semantic slop review (falls back gracefully to Stage 1 local stats)
      let llmReview = null
      if (uiSettings.llmReviewEnabled === true) {
        try {
          const rev = await runLlmSlopReview({
            pairs,
            localProfile: mined.profile,
            ctx,
            callLlmFn: config.callLlmFn,
            provider: uiSettings.reviewProvider,
            model: uiSettings.reviewModel,
            timeoutMs: Number(config.llmReviewTimeoutMs) > 0 ? Number(config.llmReviewTimeoutMs) : 45000,
          })
          if (disposed) return { skipped: true, reason: 'disposed' }
          if (rev.ok) {
            llmReview = { ...rev, pluginVersion: PLUGIN_VERSION }
            writeAtomicJson(llmReviewPath, llmReview)
            // Auto-adopt newly discovered LLM positive actions unless explicitly dismissed by user
            const dismissed = new Set(uiSettings.dismissedPatternIds)
            const adopted = new Set(uiSettings.adoptedPatternIds)
            for (const p of rev.slopPatterns || []) {
              if (!dismissed.has(p.id)) adopted.add(p.id)
            }
            // Auto-whitelist LLM-recommended persona signatures unless user previously removed them
            const dismissedAllow = new Set(uiSettings.dismissedAllowlistTerms)
            const nextAllow = new Set(uiSettings.allowlistTerms)
            for (const sig of rev.personaSignatures || []) {
              if (sig?.term && !dismissedAllow.has(sig.term)) nextAllow.add(sig.term)
            }
            saveUiSettings({
              adoptedPatternIds: [...adopted],
              allowlistTerms: [...nextAllow].slice(0, 50),
            })

            // Prepend LLM-verified natural good candidates ahead of heuristic candidates
            if (Array.isArray(rev.goodCandidates) && rev.goodCandidates.length) {
              const seenBots = new Set(rev.goodCandidates.map(c => c.bot))
              const mergedGood = [
                ...rev.goodCandidates,
                ...mined.positiveExamples.filter(c => !seenBots.has(c.bot)),
              ].slice(0, 15)
              mined.positiveExamples = mergedGood
            }

            // Merge LLM-confirmed overused terms (skipping signatures & user allowlist; rate=null so UI renders "(AI)")
            const sigSet = new Set([
              ...uiSettings.allowlistTerms,
              ...(rev.personaSignatures || []).map(s => s.term),
            ])
            const existingTerms = new Set((mined.profile.overRepresentedPhrases || []).map(x => x.term))
            for (const term of rev.overusedTerms || []) {
              if (!sigSet.has(term) && !existingTerms.has(term)) {
                mined.profile.overRepresentedPhrases.push({ term, rate: null, lift: null, weight: 1.4, source: 'llm_review' })
                existingTerms.add(term)
              }
            }
            diag(`llm-review complete: route=${rev.route?.provider}/${rev.route?.model} patterns=${rev.slopPatterns.length} sigs=${rev.personaSignatures.length} good=${rev.goodCandidates.length}`)
          }
        } catch (llmErr) {
          const reason = String(llmErr?.message || llmErr)
          llmReview = { ok: false, pluginVersion: PLUGIN_VERSION, fallbackReason: reason, reviewedAt: new Date().toISOString() }
          writeAtomicJson(llmReviewPath, llmReview)
          diag(`llm-review fallback to local stats: ${reason}`)
        }
      }

      if (disposed) return { skipped: true, reason: 'disposed' }
      writeMinedArtifacts(dataDir, mined)
      diag(`auto-mine complete: totalPairs=${pairs.length} analyzedPairs=${analyzedPairs} sources=${sourcesCount} selfRefs=${mined.profile.overRepresentedSelfRefs.length} phrases=${mined.profile.overRepresentedPhrases.length}`)
      return { skipped: false, totalPairs: pairs.length, pairs: analyzedPairs, sourcesCount, sourceRoots, profile: mined.profile, llmReview }
    } catch (err) {
      diag(`auto-mine error: ${String(err?.message || err)}`)
      return { skipped: true, reason: 'error', error: String(err?.message || err) }
    }
  }

  let disposed = false
  function assertActive() {
    if (disposed) throw new Error('anti-slop plugin disposed')
  }

  const getAdoptedLlmActions = () => {
    const rev = readLlmReview()
    if (!rev?.ok || !Array.isArray(rev.slopPatterns)) return []
    const adopted = new Set(uiSettings.adoptedPatternIds)
    return rev.slopPatterns
      .filter(p => adopted.has(p.id) && p.positiveAction?.instruction)
      .map(p => p.positiveAction)
  }

  const plugin = createAntiSlopPlugin({
    assertActive,
    dataDir,
    configPath,
    maxLogBytes,
    maxLogLines,
    getExtraActions: getAdoptedLlmActions,
    getProfileOverrides: () => ({
      allowlistTerms: uiSettings.allowlistTerms,
      ruleSettings: uiSettings.ruleSettings,
    }),
    ...(config.fallbackDataDir !== undefined ? { fallbackDataDir: config.fallbackDataDir } : {}),
  })
  const whileActive = fn => (...args) => {
    assertActive()
    return fn(...args)
  }
  const service = {
    runGuarded: whileActive(plugin.runGuarded),
    beforeGenerate: whileActive(plugin.beforeGenerate),
    remine: whileActive(() => runBootstrapMineAsync(true)),
    get shadowMode() { return uiSettings.shadowMode },
  }
  let disposeService = null
  if (typeof ctx?.provide === 'function') {
    disposeService = ctx.provide('antiSlop', service)
  } else if (ctx && typeof ctx === 'object') {
    ctx.antiSlop = service
  }

  const buildStatusSnapshot = ({ includeSnippets = false } = {}) => {
    const { profile } = plugin.loadRuntimeData()
    let candidates = []
    const candPath = path.join(dataDir, 'positive-candidates.json')
    if (fs.existsSync(candPath)) {
      try { candidates = JSON.parse(fs.readFileSync(candPath, 'utf8')) || [] } catch {}
    }
    const rawAudits = readTailJsonl(shadowAuditPath, 15)
    const recentAudits = includeSnippets
      ? rawAudits
      : rawAudits.map(({ user: _u, bot: _b, ...safe }) => safe)
    const lastMinedMs = Date.parse(profile?.minedAt || '')
    const lastMinedAt = Number.isFinite(lastMinedMs) ? new Date(lastMinedMs).toISOString() : null
    const nextMineAt = Number.isFinite(lastMinedMs)
      ? new Date(lastMinedMs + autoRefreshDays * 24 * 60 * 60 * 1000).toISOString()
      : null
    const adoptedActions = getAdoptedLlmActions()
    let directivePreview = ''
    try {
      directivePreview = plugin.beforeGenerate({
        scene: 'private_chat',
        userText: '今天随便聊聊日常',
        personaId,
        sessionId: '',
      }).directive || ''
    } catch {}
    return {
      pluginVersion: PLUGIN_VERSION,
      personaId,
      dataDir,
      shadowMode: uiSettings.shadowMode,
      injectActionInShadow: uiSettings.injectActionInShadow,
      activeRemediation: {
        injectingNow: !uiSettings.shadowMode || uiSettings.injectActionInShadow,
        adoptedLlmActions: adoptedActions,
        selectedExampleCount: readMyRefLines().length,
        directivePreview: includeSnippets ? directivePreview : '',
      },
      historySources: uiSettings.historySources,
      onlyCustomSources: uiSettings.onlyCustomSources,
      allowlistTerms: uiSettings.allowlistTerms,
      ruleSettings: uiSettings.ruleSettings,
      allowedPresets: uiSettings.allowedPresets,
      blockedPresets: uiSettings.blockedPresets,
      allowedSessionCwds: uiSettings.allowedSessionCwds,
      skipCodingTurns: uiSettings.skipCodingTurns,
      observedPresets: [...observedPresets],
      autoRefreshDays,
      lastMinedAt,
      nextMineAt,
      llmReviewEnabled: uiSettings.llmReviewEnabled,
      reviewProvider: uiSettings.reviewProvider,
      reviewModel: uiSettings.reviewModel,
      adoptedPatternIds: uiSettings.adoptedPatternIds,
      llmReview: includeSnippets
        ? readLlmReview()
        : (() => {
            const rev = readLlmReview()
            if (!rev) return null
            return { ok: Boolean(rev.ok), reviewedAt: rev.reviewedAt, patternCount: rev.slopPatterns?.length || 0, fallbackReason: rev.fallbackReason || null }
          })(),
      defaultSessionsDir: path.join(dshHome, 'sessions'),
      profile,
      selectedExamples: readMyRefLines(),
      maxExamples: 10,
      thresholds: { public_comment: plugin.getThreshold('public_comment'), private_chat: plugin.getThreshold('private_chat') },
      candidateExamples: includeSnippets ? candidates.slice(0, 12) : [],
      recentAudits,
      snippetsRedacted: !includeSnippets,
    }
  }

  // Register loopback-only HTTP bridge on DSH webServer for the native Settings UI (`client.js`)
  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['webServer'], (scope) => {
        scope.effect(
          () => scope.webServer.register({
            kind: 'exact',
            path: BRIDGE_STATUS_PATH,
            handler: (request, response) => {
              if (!isLoopbackRequest(request)) return writeJson(response, 403, { ok: false, error: 'loopback requests only' })
              if ((request.method || 'GET') !== 'GET') return writeJson(response, 405, { ok: false, error: 'method not allowed' })
              if (!isSameOriginRequest(request)) return writeJson(response, 403, { ok: false, error: 'cross-origin requests are not allowed' })
              writeJson(response, 200, { ok: true, value: buildStatusSnapshot({ includeSnippets: hasTrustedUiHeader(request) }) })
            },
          }),
          'dsh-anti-slop: status bridge',
        )
        scope.effect(
          () => scope.webServer.register({
            kind: 'exact',
            path: BRIDGE_MUTATE_PATH,
            handler: async (request, response) => {
              if (!isLoopbackRequest(request)) return writeJson(response, 403, { ok: false, error: 'loopback requests only' })
              if ((request.method || '') !== 'POST') return writeJson(response, 405, { ok: false, error: 'method not allowed' })
              if (!hasJsonContentType(request)) return writeJson(response, 415, { ok: false, error: 'content-type must be application/json' })
              if (!isSameOriginRequest(request)) return writeJson(response, 403, { ok: false, error: 'cross-origin requests are not allowed' })

              const body = await readJsonBody(request)
              if (!body || typeof body !== 'object') return writeJson(response, 400, { ok: false, error: 'invalid json body' })
              const includeSnippets = hasTrustedUiHeader(request)

              const action = String(body.action || '')
              if (action === 'set_shadow_mode') {
                saveUiSettings({ shadowMode: Boolean(body.shadowMode) })
                return writeJson(response, 200, { ok: true, value: buildStatusSnapshot({ includeSnippets }) })
              }
              if (action === 'set_history_sources') {
                const list = Array.isArray(body.historySources)
                  ? body.historySources.map(s => String(s || '').trim()).filter(Boolean)
                  : []
                saveUiSettings({ historySources: list })
                return writeJson(response, 200, { ok: true, value: buildStatusSnapshot({ includeSnippets }) })
              }
              if (action === 'toggle_allowlist_term') {
                const term = String(body.term || '').trim()
                if (!term) return writeJson(response, 400, { ok: false, error: 'term required' })
                const cur = new Set(uiSettings.allowlistTerms)
                const dismissedAllow = new Set(uiSettings.dismissedAllowlistTerms)
                if (cur.has(term)) {
                  cur.delete(term)
                  dismissedAllow.add(term)
                } else {
                  cur.add(term)
                  dismissedAllow.delete(term)
                }
                saveUiSettings({ allowlistTerms: [...cur].slice(0, 50), dismissedAllowlistTerms: [...dismissedAllow].slice(0, 50) })
                return writeJson(response, 200, { ok: true, value: buildStatusSnapshot({ includeSnippets }) })
              }
              if (action === 'set_rule_settings') {
                const nextRules = {
                  ...uiSettings.ruleSettings,
                  ...(typeof body.preserveActionBrackets === 'boolean' ? { preserveActionBrackets: body.preserveActionBrackets } : {}),
                  ...(typeof body.preserveCuteParticles === 'boolean' ? { preserveCuteParticles: body.preserveCuteParticles } : {}),
                  ...(typeof body.preserveArchiveSlot === 'boolean' ? { preserveArchiveSlot: body.preserveArchiveSlot } : {}),
                }
                saveUiSettings({ ruleSettings: nextRules })
                return writeJson(response, 200, { ok: true, value: buildStatusSnapshot({ includeSnippets }) })
              }
              if (action === 'set_scope_filters') {
                const patch = {}
                if (Array.isArray(body.allowedPresets)) patch.allowedPresets = normStringList(body.allowedPresets)
                if (Array.isArray(body.blockedPresets)) patch.blockedPresets = normStringList(body.blockedPresets)
                if (Array.isArray(body.allowedSessionCwds)) patch.allowedSessionCwds = normStringList(body.allowedSessionCwds)
                if (typeof body.skipCodingTurns === 'boolean') patch.skipCodingTurns = body.skipCodingTurns
                saveUiSettings(patch)
                return writeJson(response, 200, { ok: true, value: buildStatusSnapshot({ includeSnippets }) })
              }
              if (action === 'toggle_pattern_adopt') {
                const patternId = String(body.patternId || '').trim()
                if (!patternId) return writeJson(response, 400, { ok: false, error: 'patternId required' })
                const adopted = new Set(uiSettings.adoptedPatternIds)
                const dismissed = new Set(uiSettings.dismissedPatternIds)
                if (adopted.has(patternId)) {
                  adopted.delete(patternId)
                  dismissed.add(patternId)
                } else {
                  adopted.add(patternId)
                  dismissed.delete(patternId)
                }
                saveUiSettings({ adoptedPatternIds: [...adopted], dismissedPatternIds: [...dismissed] })
                return writeJson(response, 200, { ok: true, value: buildStatusSnapshot({ includeSnippets }) })
              }
              if (action === 'set_llm_review_config') {
                const patch = {}
                if (typeof body.llmReviewEnabled === 'boolean') patch.llmReviewEnabled = body.llmReviewEnabled
                if (typeof body.reviewProvider === 'string') patch.reviewProvider = body.reviewProvider.trim()
                if (typeof body.reviewModel === 'string') patch.reviewModel = body.reviewModel.trim()
                saveUiSettings(patch)
                return writeJson(response, 200, { ok: true, value: buildStatusSnapshot({ includeSnippets }) })
              }
              if (action === 'remine') {
                // Allow atomic save-and-scan in a single request when historySources / onlyCustomSources is provided
                const patch = {}
                if (Array.isArray(body.historySources)) {
                  patch.historySources = body.historySources.map(s => String(s || '').trim()).filter(Boolean)
                }
                if (typeof body.onlyCustomSources === 'boolean') {
                  patch.onlyCustomSources = body.onlyCustomSources
                }
                if (Object.keys(patch).length) saveUiSettings(patch)
                const res = await runBootstrapMineAsync(true)
                return writeJson(response, 200, { ok: true, mined: res, value: buildStatusSnapshot({ includeSnippets }) })
              }
              if (action === 'add_example') {
                const text = String(body.text || '').replace(/\r?\n/g, ' ').trim()
                if (text.length < 2) return writeJson(response, 400, { ok: false, error: 'example text too short' })
                const cur = readMyRefLines()
                if (!cur.includes(text)) {
                  cur.push(text)
                  writeMyRefLines(cur.slice(-10))
                }
                return writeJson(response, 200, { ok: true, value: buildStatusSnapshot({ includeSnippets }) })
              }
              if (action === 'remove_example') {
                const text = String(body.text || '').trim()
                const cur = readMyRefLines().filter(x => x !== text)
                writeMyRefLines(cur)
                return writeJson(response, 200, { ok: true, value: buildStatusSnapshot({ includeSnippets }) })
              }
              if (action === 'lint_persona') {
                const lint = lintPersonaText(String(body.text || ''))
                return writeJson(response, 200, { ok: true, lint })
              }
              return writeJson(response, 400, { ok: false, error: `unknown action: ${action}` })
            },
          }),
          'dsh-anti-slop: mutate bridge',
        )
      })
    }
  } catch (err) {
    diag(`webserver-bridge-error err=${String(err?.message || err)}`)
  }
  const attached = new Map() // sid -> { agent, off }
  const giveUp = new Set()
  const turnState = new WeakMap() // agent -> { signature, turn, scene, sessionId, userText, pre, historyWatermark, pendingAssistantText }
  const pendingInboxMsg = new Map() // sid -> latest human UserMessage from `agent/inbox/spliced` (arrives BEFORE systemPrompt.assemble!)

  function ensureTurnState(agent, userMsg, turnHint = null) {
    if (!agent || !userMsg) return null
    if (!isAgentEligible(agent)) {
      turnState.delete(agent)
      return null
    }
    const userText = extractTextFromMessage(userMsg)
    if (!userText) return null
    const existing = turnState.get(agent)
    const msgId = (typeof userMsg === 'object' && userMsg.id) ? String(userMsg.id) : ''
    if (existing && existing.userText === userText && (
      (msgId && existing.msgId === msgId) ||
      (turnHint == null || existing.turn == null || existing.turn === turnHint)
    )) {
      if (turnHint != null && existing.turn == null) existing.turn = turnHint
      return existing
    }
    const scene = inferHostScene(agent, userMsg)
    const sessionId = String(agent.session?.id ?? agent.session?.header?.id ?? '').trim()
    const pre = plugin.beforeGenerate({
      scene,
      userText,
      personaId,
      sessionId,
      skipCodingTurns: uiSettings.skipCodingTurns,
    })
    const historyWatermark = getSessionHistory(agent.session).length
    const nextState = {
      msgId,
      turn: turnHint,
      scene,
      sessionId,
      userText,
      pre,
      historyWatermark,
      pendingAssistantText: '',
    }
    turnState.set(agent, nextState)
    return nextState
  }

  function attachAgent(agent) {
    if (!agent?.ctx?.systemPrompt?.context) return
    if (isSubagent(agent)) return
    const sid = String(agent.session?.id ?? agent.session?.header?.id ?? '')
    if (!sid || attached.has(sid) || giveUp.has(sid)) return

    // Record observed preset early for UI visibility; live eligibility is re-checked on every turn
    const preset = resolveAgentPreset(agent)
    if (preset && observedPresets.size < 16) observedPresets.add(preset)

    try {
      if (typeof agent.__antiSlopOff === 'function') {
        try { agent.__antiSlopOff() } catch {}
        agent.__antiSlopOff = null
      }
      const off = agent.ctx.systemPrompt.context({
        name: 'anti-slop',
        order: 905,
        interpolate: false,
        text: () => {
          if (!isAgentEligible(agent)) return ''
          let st = turnState.get(agent)
          // Prepare directive directly at `systemPrompt.assemble()` time from `agent/inbox/spliced`
          // so injection works even without `refreshContext`!
          if (!st && pendingInboxMsg.has(sid)) {
            st = ensureTurnState(agent, pendingInboxMsg.get(sid), null)
          }
          if (!st || st.pre?.bypass) return ''
          // In pure shadow mode, never mutate system prompt unless explicitly opted in
          if (uiSettings.shadowMode && !uiSettings.injectActionInShadow) return ''
          return st.pre?.directive || ''
        },
      })
      agent.__antiSlopOff = off
      attached.set(sid, { agent, off })
      diag(`attached sid=${sid.slice(0, 12)} preset=${preset || '-'} shadowMode=${uiSettings.shadowMode}`)
    } catch (err) {
      const msg = String(err?.message || err)
      if (/already registered/i.test(msg)) giveUp.add(sid)
      diag(`attach-failed sid=${sid.slice(0, 12)} err=${msg}`)
    }
  }

  const disposers = []
  const eventBus = ctx.root?.on ? ctx.root : ctx

  try {
    disposers.push(eventBus.on('agent/pre-step', async (payload, next) => {
      const agent = payload?.agent
      const incoming = payload?.messages ?? []
      let latestUserMsg = null
      for (let i = incoming.length - 1; i >= 0; i--) {
        if (isHumanUserMessage(incoming[i])) {
          latestUserMsg = incoming[i]
          break
        }
      }
      // Prepare turnState BEFORE `await next()` so waterfall / refreshContext both see current turn
      if (agent && latestUserMsg) {
        ensureTurnState(agent, latestUserMsg, payload?.turn ?? null)
      }

      const decision = typeof next === 'function' ? await next() : undefined
      if (decision?.kind === 'reject') {
        if (agent) {
          turnState.delete(agent)
          const sid = String(agent.session?.id ?? agent.session?.header?.id ?? '')
          if (sid) pendingInboxMsg.delete(sid)
        }
        return decision
      }

      // Fallback if custom caller modified `decision.messages` without populating `payload.messages`
      if (agent && !latestUserMsg && Array.isArray(decision?.messages)) {
        for (let i = decision.messages.length - 1; i >= 0; i--) {
          if (isHumanUserMessage(decision.messages[i])) {
            ensureTurnState(agent, decision.messages[i], payload?.turn ?? null)
            break
          }
        }
      }
      return decision
    }))

    disposers.push(eventBus.on('session/event', (session, event) => {
      const sid = String(session?.id ?? session?.header?.id ?? '')
      if (!sid) return

      // Capture queued human message BEFORE `systemPrompt.assemble()` runs in DSH `agent-loop`!
      if (event?.type === 'agent/inbox/spliced' && Array.isArray(event?.data?.inserted)) {
        for (let i = event.data.inserted.length - 1; i >= 0; i--) {
          if (isHumanUserMessage(event.data.inserted[i])) {
            pendingInboxMsg.set(sid, event.data.inserted[i])
            break
          }
        }
        return
      }

      const entry = attached.get(sid)
      if (!entry?.agent) return
      if (!isAgentEligible(entry.agent)) {
        if (event?.type === 'turn/end') {
          turnState.delete(entry.agent)
          pendingInboxMsg.delete(sid)
        }
        return
      }
      const st = turnState.get(entry.agent)
      if (!st || st.pre?.bypass) {
        if (event?.type === 'turn/end') {
          turnState.delete(entry.agent)
          pendingInboxMsg.delete(sid)
        }
        return
      }

      // Mark turns that invoke tools (shell/read/search/etc.) so work turns aren't audited as casual chat slop
      if (event?.type === 'tool/call') {
        st.usedTools = true
        return
      }

      // Real DSH host emits assistant reply text on `assistant/message` (not on `turn/end`)
      if (event?.type === 'assistant/message') {
        const text = extractAssistantEventText(event)
        if (text) st.pendingAssistantText = text
        return
      }

      if (event?.type !== 'turn/end') return
      pendingInboxMsg.delete(sid)

      if (uiSettings.skipCodingTurns && st.usedTools) {
        turnState.delete(entry.agent)
        return
      }

      // Skip aborted / cancelled / errored turns (handles BOTH string and DSH `{ kind: 'aborted' | 'error' }` objects!)
      const endReason = event?.data?.reason ?? event?.reason
      if (isAbortedTurnReason(endReason)) {
        turnState.delete(entry.agent)
        return
      }

      const botText = extractNewAssistantText(session, event, st.historyWatermark ?? 0, st.pendingAssistantText || '')
      if (uiSettings.skipCodingTurns && isCodeOrDocumentReply(botText)) {
        turnState.delete(entry.agent)
        return
      }
      if (st.userText && botText) {
        const { profile } = plugin.loadRuntimeData()
        const recentWindow = st.pre.windowKey
          ? plugin.windowState.getRecent(st.pre.windowKey, st.pre.sceneConfig?.windowSize ?? 5)
          : []
        const stripped = hardStrip(botText, { stripMarkdownInChat: st.pre.sceneConfig?.stripMarkdownInChat })
        const evalRes = scoreReply({
          userText: st.userText,
          botText: stripped.text || botText,
          profile,
          recentWindow,
          strippedFlags: stripped.stripped,
        })

        // Dual-track raw log (bounded rotation)
        appendBoundedJsonl(rawLogPath, {
          ts: new Date().toISOString(),
          scene: st.scene,
          sid,
          turn: event.data?.turn ?? null,
          windowKey: st.pre.windowKey,
          actionId: st.pre.action?.id || 'none',
          shadowMode: uiSettings.shadowMode,
          user: st.userText,
          bot: botText,
        }, { maxBytes: maxLogBytes, keepLines: maxLogLines })

        // Shadow audit log (bounded rotation)
        appendBoundedJsonl(shadowAuditPath, {
          ts: new Date().toISOString(),
          scene: st.scene,
          sessionId: st.sessionId || null,
          windowKey: st.pre.windowKey,
          shadowMode: uiSettings.shadowMode,
          threshold: plugin.getThreshold(st.scene),
          wouldTriggerRegen: evalRes.score >= plugin.getThreshold(st.scene),
          score: evalRes.score,
          skeleton: evalRes.skeleton,
          reasons: evalRes.reasons,
          stripped: stripped.stripped,
          user: st.userText.slice(0, 120),
          bot: botText.slice(0, 200),
        }, { maxBytes: maxLogBytes, keepLines: maxLogLines })

        if (st.pre.windowKey) {
          plugin.windowState.record(st.pre.windowKey, {
            actionId: st.pre.action?.id || 'observed',
            skeleton: evalRes.skeleton,
            text: stripped.text || botText,
          })
        }
      }

      turnState.delete(entry.agent)
    }))

    disposers.push(eventBus.on('agent/disposed', payload => {
      const agent = payload?.agent
      if (!agent) return
      const sid = String(agent.session?.id ?? agent.session?.header?.id ?? '')
      const installed = attached.get(sid)
      if (installed?.agent === agent) {
        attached.delete(sid)
        try { installed.off() } catch {}
        if (agent.__antiSlopOff === installed.off) agent.__antiSlopOff = null
      }
      if (sid) pendingInboxMsg.delete(sid)
      giveUp.delete(sid)
      turnState.delete(agent)
    }))

    disposers.push(eventBus.on('agent/created', payload => {
      const agent = payload?.agent || payload
      if (agent?.ctx) attachAgent(agent)
    }))
  } catch (err) {
    diag(`hook-init-error err=${String(err?.message || err)}`)
  }

  try {
    for (const agent of ctx.agents?.list?.() || []) attachAgent(agent)
  } catch {}

  let intervalOff = null
  try {
    if (typeof ctx.setInterval === 'function') {
      intervalOff = ctx.setInterval(() => {
        try {
          for (const agent of ctx.agents?.list?.() || []) attachAgent(agent)
        } catch {}
      }, 5000)
    }
  } catch {}

  let bootstrapTimer = null
  let periodicMineTimer = null
  if (autoMineOnStart) {
    bootstrapTimer = setTimeout(() => {
      bootstrapTimer = null
      runBootstrapMineAsync(false)
    }, Number(config.bootstrapDelayMs ?? 1500))
    if (typeof bootstrapTimer.unref === 'function') bootstrapTimer.unref()

    // Check freshness every 12h so long-running DSH instances actually refresh after `autoRefreshDays`
    const checkEveryMs = Number(config.autoRefreshCheckMs) > 0 ? Number(config.autoRefreshCheckMs) : 12 * 60 * 60 * 1000
    periodicMineTimer = setInterval(() => {
      if (!disposed) runBootstrapMineAsync(false)
    }, checkEveryMs)
    if (typeof periodicMineTimer.unref === 'function') periodicMineTimer.unref()
  }

  diag(`started shadowMode=${uiSettings.shadowMode} injectActionInShadow=${uiSettings.injectActionInShadow} autoMineOnStart=${autoMineOnStart} dataDir=${dataDir}`)

  return () => {
    disposed = true
    if (typeof disposeService === 'function') { try { disposeService() } catch {} }
    if (ctx?.antiSlop === service) { try { delete ctx.antiSlop } catch {} }
    if (bootstrapTimer) { clearTimeout(bootstrapTimer); bootstrapTimer = null }
    if (periodicMineTimer) { clearInterval(periodicMineTimer); periodicMineTimer = null }
    if (typeof intervalOff === 'function') { try { intervalOff() } catch {} }
    for (const off of disposers) { if (typeof off === 'function') try { off() } catch {} }
    for (const { agent, off } of attached.values()) {
      try { off() } catch {}
      if (agent.__antiSlopOff === off) agent.__antiSlopOff = null
    }
    attached.clear()
    diag('disposed')
  }
}
