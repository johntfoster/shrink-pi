# AGENTS.md

Repository-specific playbook for coding agents working on `shrink-pi`.

## Project purpose

`shrink-pi` is a pi extension package for local, privacy-conscious pi productivity observability and analysis.

## Two-layer workflow model

This repo uses a lightweight version of the issue-first workflow adapted from TeamSpace:

1. **Generic workflow spec**: `docs/agent-extension-workflow-spec.md` is the canonical, tool-agnostic reference for issue pickup, branch/PR policy, verification, and release.
2. **Repo-specific adapter**: this `AGENTS.md` file adds `shrink-pi`-specific guardrails, verification, and documentation expectations.

The generic spec is the source of truth for workflow sequence. This file is the source of truth for project-specific behavior.

## Read order before you change anything

Read these files in order every time you start a non-trivial task:

1. `STATUS.md`
2. `CONTRIBUTING.md`
3. `README.md`
4. `docs/agent-extension-workflow-spec.md`
5. `docs/agent-issue-workflow.md`
6. `docs/agent-runbook.md`
7. `AGENTS.md`
8. Adjacent docs for the feature you touch

If a workflow is not documented in those files or in `.github/workflows/*`, do not assume it exists.

## Core operating rules

- Start substantive work from a GitHub Issue whenever possible. If a human asks for work without an issue, first search existing open issues; create a new issue only when no suitable issue exists.
- Do not begin substantial edits until the issue is claimed with `scripts/agent-coordination/start-issue.sh` or `claim-issue.sh`.
- Use one issue, one branch, and one PR for each independently reviewable change.
- Use issue branches: `issue/<number>-<slug>`, `fix/<number>-<slug>`, or `feature/<number>-<slug>`.
- Read the full issue thread after claim and synthesize current issue truth before planning or editing.
- Open a draft PR early with exactly one short issue reference (`Refs #<issue>` while draft).
- Keep claims alive while work, CI, or PR review is active; release them when blocked, handed off, or completed.
- Keep changes tight to the claimed issue.
- Do not run destructive local commands or publish/release operations without explicit user approval.

## Repository layout

- `extensions/shrink-pi.ts`
- `docs/architecture.md`
- `~/.shrink-pi runtime data (not committed)`

## Project-specific guardrails

- Preserve privacy defaults: raw prompts, raw keys, raw tool args, and raw tool output stay off unless explicitly enabled.
- Keep runtime data under `~/.shrink-pi/` or `SHRINK_PI_HOME`; never commit telemetry, generated reports, or article data.
- Make analysis deterministic where possible and keep background jobs bounded and non-blocking.
- Update `README.md` and `docs/architecture.md` when data layout, commands, or privacy behavior changes.

## Verification

Run the smallest meaningful checks for the change. Expected checks for this repo:

- `npm ci`
- `npm run typecheck`

For docs/workflow-only changes, also run:

- `git diff --check`
- `bash -n scripts/agent-coordination/*.sh scripts/gh-* scripts/lib/*.sh` when scripts changed

If you cannot run an expected check, say why in the PR and handoff.

## Pull request expectations

- Target `main`.
- Link exactly one issue in the PR body.
- Keep PRs draft until implementation and verification are complete.
- Use `scripts/agent-coordination/draft-pr-body.sh --issue <n> --run-id "$RUN_ID"` for PR body generation.
- Run `scripts/agent-coordination/preflight-check.sh --pr-body /path/to/body.md --check-claim` before opening or promoting when possible.
- Use `scripts/agent-coordination/promote-pr.sh --ready --autofix-ok --run-id "$RUN_ID"` only after checks are green and the PR is ready for merge policy.

## Quick reference

```bash
# Claim + branch + isolated worktree
scripts/agent-coordination/start-issue.sh --issue <n> --agent-label <label>

# Refresh active lease
scripts/agent-coordination/heartbeat-claim.sh --issue <n> --run-id "$RUN_ID" --notes "status"

# Generate draft PR body
scripts/agent-coordination/draft-pr-body.sh --issue <n> --run-id "$RUN_ID" > /tmp/pr-body.md

# Preflight metadata
scripts/agent-coordination/preflight-check.sh --pr-body /tmp/pr-body.md --check-claim

# Promote when ready
scripts/agent-coordination/promote-pr.sh --ready --autofix-ok --run-id "$RUN_ID"

# Release claim
scripts/agent-coordination/release-claim.sh --issue <n> --run-id "$RUN_ID" --type completed --reason "merged"
```
