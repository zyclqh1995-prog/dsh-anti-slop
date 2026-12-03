# Security & Privacy Policy

## Privacy Model
- **Local-First by Default**: All local scoring (`core/local-scorer.mjs`), sliding-window rotation (`core/action-window.mjs`), persona linting (`offline/persona-lint.mjs`), and historical frequency mining (`offline/mine-inventory.mjs`) run 100% locally on your machine with zero network calls.
- **Opt-In AI Deep Review**: The optional AI deep review feature (`offline/llm-reviewer.mjs`) is **disabled by default** (`llmReviewEnabled: false`). Only when you explicitly enable it in Settings will the plugin sample up to 32 recent casual turns (capped at ~5,500 characters, excluding technical/code turns) and send them through your configured DSH host model (`ctx.llm`).
- **Local Web Bridge Hardening**: The Settings API endpoints (`/api/dsh-anti-slop/status` and `/api/dsh-anti-slop/mutate`) reject non-loopback requests, enforce cross-site request checks, and redact dialogue snippets unless called with the trusted UI header.

## Reporting a Vulnerability
If you discover a security or privacy issue (such as unintended data leakage, cross-origin bypass, or ReDoS in scoring regexes):
1. Please avoid posting exploit details in public issues before a fix is available.
2. Open a private GitHub Security Advisory on the repository (or contact the maintainer directly via GitHub).
3. Include reproduction steps, affected version, and suggested impact/fix if known.
