# shrink-pi architecture

## Storage

Default root: `~/.shrink-pi`, configurable with `SHRINK_PI_HOME`.

- `events/YYYY-MM-DD.jsonl` — append-only local event log.
- `reports/*.md` — deterministic/LLM analysis reports.
- `recommendations/latest.md` — current meta-programmer recommendation backlog.
- `article/main.tex` — living LaTeX article.
- `article/data/*.csv` — plot data consumed by the article.
- `config.json` — persisted settings toggled by `/shrink config` and `/shrink article`.

## Privacy model

The default event stream records metadata and aggregate interaction counts, not raw prompts, raw keys, raw tool arguments, or raw tool outputs. Raw capture is opt-in and local-only.

## Background work

The extension includes a small `BackgroundQueue` abstraction used for nonblocking reports, recommendations, retention pruning, and article updates. Event handlers only summarize and enqueue data; disk flushes and analyses run asynchronously.

## Analysis layers

1. Deterministic metrics: counts, latencies, failures, tests, prompts, commands, interaction aggregates, loaded command/tool inventory.
2. Recommendation mining: evidence-backed suggestions from repeated commands, slow/failing tools, failed tests, and editing friction.
3. Meta-programmer reports: `/shrink recommend` and `/shrink propose` call a low-context summarizer over metrics/report text to produce patch-plan style recommendations.

## Living article

The article is generated as LaTeX and intentionally depends on real CSV data. It is rebuilt on startup, on `/shrink article`, on `/shrink report`, and periodically while pi is running. It can be compiled from `~/.shrink-pi/article/main.tex` with `latexmk -pdf main.tex` when LaTeX/pgfplots is installed.
