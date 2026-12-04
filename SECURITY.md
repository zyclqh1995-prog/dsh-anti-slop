# Security

## What leaves your machine

By default, nothing. Scoring, action rotation, persona linting and history mining all run locally.

The optional AI review is off unless you turn it on in Settings. When enabled, it sends up to 32 recent casual turns (about 5,500 characters max, code/technical turns filtered out) through the model you configured in DSH (`ctx.llm`).

The settings endpoints (`/api/dsh-anti-slop/status`, `/api/dsh-anti-slop/mutate`) only accept loopback requests, reject cross-site requests, and leave out dialogue snippets unless the request comes from the settings page.

## Reporting

If you find a leak, a way around the origin checks, a ReDoS in one of the regexes, or anything similar, please open a private GitHub Security Advisory rather than a public issue. Steps to reproduce and the version you're on help a lot.
