# Contributing

PRs welcome. A few things I care about:

- **No banlists in the online prompt.** Telling the model "never say X" tends to make it say X. Add a positive action to `actionPool` or a local detector instead.
- **Nothing character-specific in core or bundled `data/`.** No real chat logs, persona prompts, or character names.
- **New detectors come with test cases.** Put the bad examples in `eval/bad_cases.jsonl` and some natural / borderline ones in `eval/good_cases.jsonl`, so we can see it doesn't misfire.

Node 22.15+.

```bash
npm test
npm run calibrate
```

`npm run calibrate` should stay at 0% false positives on the good cases at threshold 3.5.
