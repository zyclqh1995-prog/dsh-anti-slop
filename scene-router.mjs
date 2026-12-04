// 判断这一轮属于哪个场景、要不要跳过。群聊默认直接放行。

const DEFAULT_SCENE_MAP = {
  group: 'group_tool',
  group_chat: 'group_tool',
  group_tool: 'group_tool',
  comment: 'public_comment',
  bilibili: 'public_comment',
  public_comment: 'public_comment',
  public: 'public_comment',
  private: 'private_chat',
  dm: 'private_chat',
  private_chat: 'private_chat',
}

// 问具体事情（几点、多少钱、帮我查）时别轮到"反问""吐槽"这类动作，老老实实回答。
// "大家觉得…""吃什么"这种闲聊式提问照常轮换。
const DIRECT_QA_RE = /(?:几点|几号|哪天|星期几|周几|多少钱|多贵|几张|几个小时|多久|地址|链接|在哪(?:里|儿)?|帮我|查一下|算一下|发我|告诉我|推荐一个|怎么(?:装|配|用|弄|改|写|修)|如何(?:装|配|用|弄|改|写|修)|是不是(?:真的|已经)|能不能(?:看|用|跑|发|改)|修一下|改一下|看一下插件|查插件)/
const OPEN_DISCUSSION_RE = /(?:大家觉得|你们觉得|吃什么|在干嘛|在干吗|好玩吗|好看吗|有必要吗)/

// 写代码、跑命令、排查问题的轮次，不往里塞闲聊指令
const TECHNICAL_TURN_RE = /```|(?:^|[\s"'`(])(?:npm|pnpm|yarn|node|git|dsh|python|pytest|cargo|docker)\s+[a-z0-9_-]+|(?:[\w./\\-]+)\.(?:m?js|cjs|tsx?|jsx|json|ya?ml|toml|py|sh|ps1|zstd)\b|[a-zA-Z]:\\[^\s]+|\b(?:ENOENT|EACCES|TypeError|SyntaxError|ReferenceError|SHA-256|CPU|OOM)\b|(?:内存(?:怎么|这么|太)?高|查完了|跑完了|排查|复现|热重载|卸载|重载|编译|打包|报错|日志里|卡死|死循环|端口占用|进程)/i

export function isTechnicalTurn(userText) {
  const s = String(userText || '').trim()
  return !!s && TECHNICAL_TURN_RE.test(s)
}

// 代码、表格、带标题的长文档不算闲聊，审计时跳过，不然 markdown 会被误判
export function isCodeOrDocumentReply(botText) {
  const s = String(botText || '').trim()
  if (!s) return false
  if (TECHNICAL_TURN_RE.test(s)) return true
  if ((s.match(/^#{1,6}\s+\S/gm) || []).length >= 2) return true
  if (/^\|.+\|\s*\n\|[\s:|-]+\|/m.test(s)) return true
  if (s.length >= 450 && (s.match(/^(?:[-*•]|\d+[.)])\s+\S/gm) || []).length >= 4) return true
  return false
}

export function isDirectQuestion(userText) {
  const s = String(userText || '').trim()
  if (!s || OPEN_DISCUSSION_RE.test(s)) return false
  return DIRECT_QA_RE.test(s) || TECHNICAL_TURN_RE.test(s)
}

export function resolveWindowKey({ scene, personaId = 'default', sessionId = '' }) {
  const pid = String(personaId || 'default').trim() || 'default'
  if (scene === 'private_chat') {
    // 私聊必须按会话隔离；老调用方没传 sessionId 就不记窗口，免得串到别人的对话
    const sid = String(sessionId || '').trim()
    return sid ? `${pid}:${scene}:${sid}` : null
  }
  // 公开评论按账号算，整个号都不该复读
  return `${pid}:${scene}`
}

export function resolveScene(sceneInput, config) {
  const key = DEFAULT_SCENE_MAP[String(sceneInput || '').toLowerCase().trim()] || 'private_chat'
  const sceneCfg = config?.scenes?.[key] || { enabled: false, mode: 'bypass' }
  return {
    scene: key,
    bypass: !sceneCfg.enabled || sceneCfg.mode === 'bypass',
    config: sceneCfg,
  }
}
