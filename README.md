# shrink-pi

`shrink-pi` is a local pi observability and productivity-analysis extension. It records privacy-conscious event telemetry, mines repeated workflows and friction, writes recommendations, and maintains an evolving LaTeX article about measured productivity improvements.

It is intentionally standalone: it observes pi and loaded extensions through public pi events and does not depend on pmux, mech-pi, or any other extension.

## Data location

By default all data goes under:

```text
~/.shrink-pi/
```

Set `SHRINK_PI_HOME=/path/to/dir` to move it.

Layout:

```text
~/.shrink-pi/
  config.json
  events/YYYY-MM-DD.jsonl
  reports/*.md
  recommendations/latest.md
  article/main.tex
  article/data/daily_counts.csv
  article/data/tool_latency.csv
```

## Defaults

- Recording is on by default.
- The evolving LaTeX article is on by default.
- Retention is 90 days by default.
- Raw prompts, raw keystrokes, raw tool args, and raw tool output are off by default.
- Terminal input is aggregated into counts, not raw key logs, unless `SHRINK_PI_RAW_KEYS=1` or `/shrink config raw-keys on` is used.

## Commands

```text
/shrink status
/shrink pause
/shrink resume
/shrink report [today|week|N]
/shrink recommend [goal]
/shrink propose [goal]
/shrink article [on|off]
/shrink config
/shrink config raw-prompts on|off
/shrink config raw-keys on|off
/shrink config retention N
/shrink purge
/shrink purge all
```

## Configuration

Environment variables and `~/.shrink-pi/config.json` control behavior:

- `SHRINK_PI_HOME` — storage root; defaults to `~/.shrink-pi`.
- `SHRINK_PI_ENABLED` — default recording mode; defaults to `true`.
- `SHRINK_PI_ARTICLE` — evolving LaTeX article; defaults to `true`.
- `SHRINK_PI_RETENTION_DAYS` — event/report retention; defaults to `90`.
- `SHRINK_PI_RAW_PROMPTS` — store prompt text; defaults to `false`.
- `SHRINK_PI_RAW_KEYS` — store raw terminal input samples; defaults to `false`.
- `SHRINK_PI_RAW_TOOL_ARGS` — store raw tool args/shell commands; defaults to `false`.
- `SHRINK_PI_RAW_TOOL_OUTPUT` — store raw tool output snippets; defaults to `false`.
- `SHRINK_PI_SUMMARY_MODEL=provider/model` — model for recommendations/article narrative; falls back to current pi model.
- `SHRINK_PI_SUMMARY_TIMEOUT_MS` — low-context background summarizer timeout; defaults to `10000`.
- `SHRINK_PI_ANALYSIS_INTERVAL_MS` — background report interval; defaults to 10 minutes.
- `SHRINK_PI_ARTICLE_INTERVAL_MS` — article update interval; defaults to 10 minutes.

## What v1/v2/v3 mean here

- **V1 observability:** local JSONL event log, command/tool/model/session/input/test telemetry, retention, status/pause/resume/report commands.
- **V2 analysis:** deterministic metrics, repeated workflow/friction detection, background recommendations, aggregate interaction telemetry, generated reports.
- **V3 meta-programmer groundwork:** `/shrink recommend` and `/shrink propose` generate evidence-backed improvement plans for pi and loaded extensions, while the article records an ongoing technical narrative with real data and plots. It does not auto-edit code without an explicit future command.

## Install locally

Add this package directory to `~/.pi/agent/settings.json`:

```json
{
  "packages": ["../../Documents/shrink-pi"]
}
```
