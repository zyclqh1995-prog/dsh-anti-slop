# Contributing to `dsh-anti-slop`

Thank you for your interest in contributing! `dsh-anti-slop` is designed to be lightweight, zero-dependency, local-first, and free of hardcoded character names.

## Guiding Principles
1. **Positive Actions over Banlists**: Avoid adding "never say X" negative prompts to online system directives (pink-elephant effect). Prefer positive expression actions in `actionPool` and local scoring / opt-in review.
2. **No Hardcoded Persona Names**: Core scorers and miners must remain character-agnostic. Do not commit personal chat logs, private persona prompts, or character-specific terms into bundled `data/` files.
3. **Avoid False Positives**: Every new slop detector should pair explicit slop examples with natural and boundary examples in `eval/bad_cases.jsonl` and `eval/good_cases.jsonl`.

## Local Development & Verification

Requires **Node.js >= 22.15.0** (uses built-in `node:test` and `zlib.zstdDecompressSync`).

```bash
# Run the full automated test suite
npm test

# Calibrate local scorer recall & false-positive rate
npm run calibrate

# Lint a persona markdown prompt file
npm run lint-persona -- path/to/persona.md
```

## Submitting a Pull Request
1. Fork the repository and create a focused feature/fix branch.
2. Keep changes scoped and add unit tests in `tests/test_plugin.mjs`.
3. Ensure `npm test` passes completely and `npm run calibrate` maintains **0.0% Good FP Rate** at threshold `3.5`.
4. Open a PR describing the problem, design trade-offs, and test results.
