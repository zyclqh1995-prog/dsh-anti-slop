// 宿主会把表情渲染成 [表情:xxx]，打分和比对前先去掉
const EMOTE_TAG_RE = /\[表情:[^\]]+\]/g

export function stripEmotes(text) {
  return String(text || '').replace(EMOTE_TAG_RE, '')
}

export function isEmoteOnly(text) {
  return /^\[表情:[^\]]+\]$/.test(String(text || '').trim())
}
