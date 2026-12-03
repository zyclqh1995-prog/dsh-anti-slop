// Zero-latency deterministic post-generation hard stripper.
// Removes leaked chatbot residue ("要是想语气再…可以用这句…") and optional chat-breaking markdown.

const RESIDUE_PATTERNS = [
  /(?:\n+|\s+)(?:要是想|如果想|如需|如果你想要|想要)[^。\n]{0,24}(?:语气|风格|再欠一点|更自然|更正式|换个说法)[^。\n]{0,24}(?:可以用这句|可以改成|建议用|试试这句)[：:…\s]*[\s\S]*$/i,
  /(?:\n+|\s+)(?:如果有需要|如果还有其他问题|如有其他需要|需要我帮你进一步)[^。\n]{0,30}(?:随时告诉我|随时叫我|请告诉我)[。！!～~]*\s*$/i,
  /(?:\n+|\s+)(?:希望这(?:些|个|条)?对你有帮助|希望能帮到你)[。！!～~]*\s*$/i,
]

export function hardStrip(text, options = {}) {
  let out = String(text || '')
  const stripped = []

  for (const re of RESIDUE_PATTERNS) {
    if (re.test(out)) {
      out = out.replace(re, '').trim()
      stripped.push('chatbot_residue')
    }
  }

  // Optionally strip bold markdown in pure chat replies (preserving code blocks if any)
  if (options.stripMarkdownInChat && !/```/.test(out)) {
    const before = out
    out = out.replace(/\*\*([^*\n]{1,30})\*\*/g, '$1')
    if (out !== before) stripped.push('chat_markdown_bold')
  }

  return { text: out.trim(), stripped }
}
