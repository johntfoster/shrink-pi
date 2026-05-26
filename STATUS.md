# STATUS

Current status for `shrink-pi`. Update this file when implementation status or workflow expectations materially change.

## Package state

- Package type: pi extension package.
- Primary purpose: local, privacy-conscious pi productivity observability and analysis.
- Default branch: `main`.
- Distribution: GitHub/local pi package install.

## Active surfaces

- `extensions/shrink-pi.ts`
- `docs/architecture.md`
- `~/.shrink-pi runtime data (not committed)`

## Expected verification

- `npm ci`
- `npm run typecheck`

## Workflow state

- Issue-first agent workflow is documented in `AGENTS.md`, `CONTRIBUTING.md`, and `docs/`.
- Agent coordination helpers live in `scripts/agent-coordination/` and emit `AGENT_CLAIM_V1` issue comments.
- GitHub PR policy expects issue-scoped branches and a single matching issue link in PR bodies.

## Project-specific notes

- Preserve privacy defaults: raw prompts, raw keys, raw tool args, and raw tool output stay off unless explicitly enabled.
- Keep runtime data under `~/.shrink-pi/` or `SHRINK_PI_HOME`; never commit telemetry, generated reports, or article data.
- Make analysis deterministic where possible and keep background jobs bounded and non-blocking.
- Update `README.md` and `docs/architecture.md` when data layout, commands, or privacy behavior changes.
