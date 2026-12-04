# Changelog

## 0.6.0 - 2026-12-04

- Unified release layout under `adapters/dsh/` and `core/text.mjs`, verified with `pnpm pack` and clean-unzip tests.
- Updated the built-in clean persona template to the 6-section single-paragraph chat structure.

## 0.5.9 - 2026-12-04

- Cleaned up comments and docs across the codebase.
- `local-scorer`: count-based rules are now table-driven; scores unchanged.
- Shared emote-tag stripping moved to `core/text.mjs`.
- Fixed version fallback that was hardcoded to the current release.

## 0.5.8 - 2026-12-04

- Built-in neutral voice examples (6) are used until the user adds their own.
- Settings cards reordered to match the setup flow; added a clean persona template button to the linter.

## 0.5.7 - 2026-12-04

- Persona linter shows the offending sentence under each finding.
- No more empty `「」` when a manual example has no user line.

## 0.5.6 - 2026-12-03

- Softer wording in the generation directive (dropped the 【】 headers, the model was treating them like an exam rubric).
- New actions: `casual_hedge`, `pull_in`.

## 0.5.5 - 2026-12-03

- Guard against multiple plugin instances on the same agent (was writing duplicate audit lines).
- 第一/第二/第三 split across paragraphs is now caught.
- "那你说怎么办呀" no longer routed to `direct_qa`.

## 0.5.4 - 2026-12-03

- AI review is now opt-in (`llmReviewEnabled` defaults to `false`).
- Added LICENSE, CONTRIBUTING, SECURITY, CI.

## 0.5.3 - 2026-12-03

- Miner ignores topic nouns that recur across sessions (摄影师, 咖啡店...).
- Shadow audit skips code and structured-document replies.

## 0.5.2 - 2026-12-03

- Scorer reports a breakdown (`linguistic` / `conversational` / `dynamic` / `window`) and adds a bonus when several patterns stack.
- Detectors for written boilerplate (openers, connectors, hedges, buzzwords, upsells) and conversational tics (claim/catch, weight comparison, "I'll keep watch", mind-reading, ritual apologies).
- More eval cases.

## 0.5.1 - 2026-12-03

- LLM-suggested persona signatures are auto-allowlisted; removing one sticks.
- Per-persona data dirs; profile is re-mined after a plugin version change.

## 0.5.0 - 2026-12-03

- Optional LLM review that proposes replacement actions and picks good example replies.
- Over-agree opener, forced uplift, and question-streak detectors.

## 0.4.8 - 2026-12-02

- Register via `ctx.provide('antiSlop', ...)` for Cordis 4.1.
- Multi-frame `.zstd` session logs, `ctx.sessionPersistence` support.
- Markdown bold no longer counts as an action bracket; quoted terms are ignored.

## 0.4.7 - 2026-12-02

- Directive injected via `agent/inbox/spliced`; preset/cwd filters; signature allowlist; log rotation; loopback-only settings bridge.
