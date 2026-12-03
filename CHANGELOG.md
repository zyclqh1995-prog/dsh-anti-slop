# Changelog

All notable changes to `dsh-anti-slop` are documented in this file.

## [0.5.4] - 2026-12-03
### Open-Source Release Preparation
- **Privacy by Default (Opt-in AI Review)**: Changed `llmReviewEnabled` default from `true` to `false`. By default the plugin runs 100% locally; AI deep review only sends sampled casual turns when explicitly enabled by the user in Settings.
- **Open-Source Repository Hygiene**: Added `LICENSE` (MIT, Allen Wilson), `.gitignore`, `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, and upgraded `README.md` with architecture, compatibility, privacy policy, and developer workflows.
- **Test Coverage**: Added opt-in privacy regression test (45/45 tests passing).

## [0.5.3] - 2026-12-03
- Filtered cross-session occupation/domain/place topic nouns (e.g., `摄影师`, `程序员`, `咖啡店`) in `offline/mine-inventory.mjs` (`isLikelyTopicNoun`) so recurring topic words are not misclassified as catchphrases.
- Added `isCodeOrDocumentReply` in `core/scene-router.mjs` and skipped code/structured Markdown document replies during online `turn/end` shadow audits in `adapters/dsh/cordis-plugin.mjs`.

## [0.5.2] - 2026-12-03
- Upgraded `core/local-scorer.mjs` to multi-dimensional scoring (`breakdown: { linguistic, conversational, dynamic, window }`) with combo escalation (`slop_combo_stack`).
- Added detection for written AI/DeepSeek boilerplate (mechanical openers, stacked connectors, vague hedges, `具有一定的` stacking, buzzword density, ending upsells) and full-paragraph conversational padding (claim/catch tics, abstract weight comparisons, cyber-guardian comfort, mind-reading rhetorical questions, ritualized apologies) while keeping single-use boundary cases false-positive-free.
- Updated `offline/llm-reviewer.mjs` prompt to cover written boilerplate, conversational padding, and behavioral/implicit slop.
- Expanded `eval/bad_cases.jsonl` (21 cases) and `eval/good_cases.jsonl` (19 cases, including boundary cases); calibrated at 100.0% Bad Recall / 0.0% Good FP Rate at threshold `3.5`.

## [0.5.1] - 2026-12-03
- Auto-whitelisted LLM-recommended `personaSignatures` with persistent opt-out memory.
- Added live "Active Remediation & Next-Turn Prompt Preview" card in Settings UI and `(AI)` badges for LLM-discovered phrases (`rate: null`).
- Added cross-session dispersion filter, bot-reply technical filtering, per-`personaId` isolated data storage, `pluginVersion`-aware profile invalidation, and automated `client.js` UI render/interaction tests.

## [0.5.0] - 2026-12-03
- Defined the 4-layer Chinese dialogue slop taxonomy (L1–L4) and added `offline/llm-reviewer.mjs` for sampled deep review that generates positive replacement actions and verified good-reply candidates.
- Added L2/L3/L4 local detectors (over-agree openers, forced elevation, 3-turn question streaks).

## [0.4.8] - 2026-12-02
- Migrated Cordis 4.1 service registration to `ctx.provide('antiSlop', service)` with proper disposer cleanup.
- Implemented RFC 8878 multi-frame `.zstd` decompression (`decompressZstdFrames`) and native `ctx.sessionPersistence` reading.
- Fixed `ACTION_BRACKET_RE` false hits on Markdown bold, ignored quoted mentions in dynamic tic scoring, and added subagent/tool-turn skipping.

## [0.4.7] - 2026-12-02
- Added `agent/inbox/spliced` pre-assembly directive hook, preset/cwd scope filters, signature allowlist, bounded JSONL log rotation, cross-origin bridge protection, and bundled `locale/*.json` + `assets/icon.svg`.
