<p align="center">
  <strong>AGHAST Documentation</strong><br>
  <a href="trying-it-out.md">&larr; Trying It Out</a>&nbsp;&nbsp;&bull;&nbsp;&nbsp;<a href="README.md">&uarr; Documentation Index</a>&nbsp;&nbsp;&bull;&nbsp;&nbsp;<a href="cost-tracking.md">Cost Tracking &rarr;</a>
</p>

---

# Scanning

Run security checks against a target repository.

## Usage

```bash
aghast scan <repo-path> --config-dir <path> [options]
```

| Option | Description |
|--------|-------------|
| `--config-dir <path>` | **(Required)** Config directory containing `checks-config.json` and `checks/` folder |
| `--output <path>` | Output file path (default: `<repo-path>/security_checks_results.<ext>`) |
| `--output-format <fmt>` | Output format: `json`, `sarif`, `csv`, `html`, `markdown` (default: `json`) |
| `--fail-on-check-failure` | Exit with code 1 if any check FAILs or ERRORs |
| `--debug` | Shorthand for `--log-level debug` |
| `--log-level <level>` | Console log level: `error`, `warn`, `info`, `debug`, `trace` (default: `info`) |
| `--log-file <path>` | Write all log output to a file (captures at `trace` level by default) |
| `--log-type <type>` | Log file handler type (default: `file`). Pluggable; new types can be added |
| `--model <model>` | AI model override (e.g. `claude-sonnet-4-20250514`) |
| `--agent-provider <name>` | Agent provider name (default: `claude-code`) |
| `--generic-prompt <file>` | Generic prompt template filename |
| `--runtime-config <path>` | Path to runtime config file. Useful for setting persistent defaults instead of repeating CLI flags |
| `--diff-ref <ref>` | Git ref to diff against (e.g. `HEAD~1`, `main`, a commit SHA). Enables diff filtering on supporting discoveries |
| `--diff-file <path>` | Path to pre-generated unified diff file (alternative to `--diff-ref`) |
| `--budget-limit-cost <usd>` | Abort the scan when accumulated cost exceeds this USD value (warns at 80%) |
| `--budget-limit-tokens <n>` | Abort the scan when accumulated tokens exceed this count (warns at 80%) |
| `--pr <number>` | Pull request number to post findings to as inline review comments (Phase 1, Spec E.7) |
| `--repo <owner/repo>` | GitHub repository in `owner/repo` form (defaults to `$GITHUB_REPOSITORY`) |
| `--base-sha <sha>` | Optional base commit SHA (defaults to `$GITHUB_BASE_SHA`) |
| `--head-sha <sha>` | Optional head commit SHA (defaults to `$GITHUB_HEAD_SHA` then `$GITHUB_SHA`) |
| `--judge-model <model>` | Enable the LLM judge stage using this model. The judge re-evaluates all findings post-scan and annotates each issue with a verdict (`true_positive`, `false_positive`, or `uncertain`) |
| `--judge-provider <name>` | Agent provider for the judge stage (defaults to the scan provider) |
| `--judge-concurrency <n>` | Max parallel judge calls (default: 5) |
| `--judge-drop-false-positives` | Remove issues the judge confirms as false positives from the output |
| `--judge-min-confidence <0-1>` | Demote `true_positive` verdicts with confidence below this threshold to `uncertain` |
| `--retry-max-attempts <n>` | Retry transient provider failures up to `n` attempts per AI call. Default `1` (no retry); set `>1` to opt in |

Run `aghast scan --help` for the full list of options.

## Posting Findings to GitHub Pull Requests

Pass `--pr <number> --repo <owner/repo>` to post inline review comments for each
finding whose location intersects the PR diff. Findings outside the changed
lines are skipped (logged at `debug` level), and previously posted comments are
deduplicated using a hidden marker hash so re-running on the same PR is
idempotent.

Authentication piggybacks on the [`gh` CLI](https://cli.github.com/) — either
log in with `gh auth login` or set `GH_TOKEN` / `GITHUB_TOKEN` (e.g. the
GitHub Actions `secrets.GITHUB_TOKEN`). The token is passed through `gh` via
the environment and is never written to argv or logs.

```bash
aghast scan ./repo --config-dir ./checks --pr 42 --repo octo/demo
```

In a GitHub Actions workflow, `--repo` and `--head-sha` can be omitted and the
defaults from `$GITHUB_REPOSITORY` / `$GITHUB_HEAD_SHA` / `$GITHUB_SHA` will be
used automatically.

If `gh` is not installed or not authenticated, posting fails with a `[E7201]`
error but the scan still completes and the JSON/SARIF report is still written —
the PR comment phase is non-fatal.

> **Concurrency caveat.** Dedup is per-run: two parallel CI shards posting to
> the same PR can each pass the marker check and produce duplicate comments.
> Confine `--pr` to a single matrix job (or run after the matrix completes).

At most 50 inline comments are posted per review. A noisy check against a large
diff would otherwise be unreviewable, and a request that large risks being
rejected outright — losing every comment rather than some. Any findings beyond
the cap are named in the review summary and remain in full in the scan report.

A complete, runnable workflow is in
[`docs/examples/github-actions-pr-comments.yml`](examples/github-actions-pr-comments.yml).
It covers the two settings most easily missed: the `pull-requests: write`
permission, without which posting fails with `[E7201]`, and `fetch-depth: 0`,
without which the base ref is unreachable and diff scoping silently does nothing.

> **Phase 1 only.** Issue tracker creation, AI-assisted remediation, IDE/LSP
> integration, and Slack/email notifications listed in Spec E.7 are deferred
> to future iterations.

## Environment Variables

| Variable | Description |
|----------|-------------|
| `ANTHROPIC_API_KEY` | API key for Claude. Used by the `claude-code` provider for AI-based checks; if unset, the provider falls back to a logged-in local Claude session |
| `AGHAST_CONFIG_DIR` | Default config directory (CLI `--config-dir` takes precedence) |
| `AGHAST_AI_MODEL` | AI model override (CLI `--model` takes precedence) |
| `AGHAST_GENERIC_PROMPT` | Generic prompt template filename (CLI `--generic-prompt` takes precedence) |
| `AGHAST_DEBUG` | Set to `true` to enable debug output (same as `--debug`) |
| `AGHAST_LOG_LEVEL` | Console log level (CLI `--log-level` takes precedence) |
| `AGHAST_LOG_FILE` | Log file path (CLI `--log-file` takes precedence) |
| `AGHAST_LOG_TYPE` | Log file handler type (CLI `--log-type` takes precedence) |
| `AGHAST_MOCK_SARIF` | Path to a SARIF file to use instead of running Opengrep or Semgrep (test/dev use only; also skips the install prerequisite check for whichever tool the check targets) |
| `AGHAST_OPENANT_DATASET` | Path to a pre-generated OpenAnt dataset JSON file. When set, aghast uses this dataset directly instead of invoking `openant parse`. Useful for caching the dataset across multiple scans, splitting OpenAnt and aghast into separate CI jobs, running aghast where Python 3.11+ isn't available, or stubbing OpenAnt output in tests |
| `AGHAST_DIFF_REF` | Git ref to diff against; enables diff filtering on supporting discoveries (CLI `--diff-ref` takes precedence) |
| `AGHAST_JUDGE_MODEL` | Enable the LLM judge stage using this model (CLI `--judge-model` takes precedence) |
| `AGHAST_JUDGE_PROVIDER` | Agent provider for the judge stage (CLI `--judge-provider` takes precedence) |
| `AGHAST_MOCK_JUDGE` | Set to `true` for a default `true_positive` mock response, or set to a file path for a custom judge response fixture (for testing without a real API key). Note: when `AGHAST_MOCK_AI` is set (without `AGHAST_MOCK_JUDGE`), the judge also uses a mock provider automatically — set `AGHAST_MOCK_JUDGE` explicitly if you need a specific judge response |
| `AGHAST_RETRY_MAX_ATTEMPTS` | Retry attempts per AI call; `>1` enables retry, which is off by default (CLI `--retry-max-attempts` takes precedence) |
| `NO_COLOR` | Set to `1` to disable colored CLI output ([standard](https://no-color.org/)) |

## Agent Providers

aghast supports multiple agent providers via the `--agent-provider` flag or `agentProvider.name` in runtime config.

| Provider | `--agent-provider` | `--model` format | Prerequisites |
|----------|--------------------|------------------|---------------|
| Claude Code (default) | `claude-code` | Model name (e.g. `haiku`, `sonnet`) | `ANTHROPIC_API_KEY` env var, or a logged-in local Claude session |
| OpenCode | `opencode` | `providerID/modelID` (e.g. `opencode/nemotron-3-super-free`, `cursor-acp/composer-2-fast`) | [OpenCode CLI](https://opencode.ai) installed and configured |

When an explicit Claude Code model is configured, aghast validates it before scanning and prints the models available to the active credentials if it is unsupported. Use `aghast build-config` interactively to select from the same list.

Claude scans expose read/search tools and structured output and disable ambient Claude settings, hooks and MCP servers. These restrictions do not provide operating-system isolation.

### Using a custom Claude endpoint

If your Claude user settings supplied a custom endpoint or bearer token, set
`ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` in the environment that launches
AGHAST. Inject the token through your shell's secret manager or your CI secret
store. Leave `ANTHROPIC_API_KEY` unset for bearer-token authentication.

For example, with `ANTHROPIC_AUTH_TOKEN` already exported by your secret manager:

```sh
ANTHROPIC_BASE_URL=https://claude-proxy.example.com \
aghast scan ./repo --config-dir ./checks-config --agent-provider claude-code
```

AGHAST uses this pair without checking for a local Claude login. The Claude SDK
reads both variables from the process environment. Claude user settings, hooks
and MCP servers stay disabled.

### Using OpenCode

[Click for a video introduction to OpenCode support.](https://youtu.be/NkOc6pLanmQ)

The OpenCode provider delegates to any of the 75+ LLM providers supported by [OpenCode](https://opencode.ai). To use it:

1. Install OpenCode: follow the instructions at https://opencode.ai
2. Configure a provider: run `opencode` and use `/connect` to set up credentials
3. Run a scan:
   ```bash
   aghast scan ./my-repo --config-dir ./checks --agent-provider opencode --model opencode/nemotron-3-super-free
   ```

The default model is `opencode/nemotron-3-super-free`. Use the `providerID/modelID` format to select any configured provider and model.

## Runtime Configuration

An optional `runtime-config.json` in the config directory (or specified via `--runtime-config`) sets defaults for scan options. See the [Configuration Reference](configuration.md#runtime-configuration) for the full schema.

**Precedence**: CLI flags > environment variables > runtime config > built-in defaults.

## Output Formats

Results are written to `security_checks_results.<ext>` in the target repo by default (override with `--output`).

Reports replace existing regular files atomically using private temporary files.
Symlink report destinations and linked descendant output directories are rejected;
individual issue directories follow the same policy. Existing filenames, formats
and repeated-scan overwrite behavior are preserved. Replacement creates a new file
with private permissions (0600 where supported), rather than retaining an existing
inode's mode/ACL. Choose a trusted output directory for sensitive reports. These
portable filesystem checks target hostile checkout entries; they are not a defense
against a separate local process concurrently renaming parent directories.

- **JSON** (default) - structured results with summary, per-check details, issues, and token usage
- **SARIF** - SARIF 2.1.0 output compatible with GitHub Code Scanning and other SARIF viewers
- **CSV** - one row per issue (plus one row per `ERROR` check) for spreadsheet analysis. UTF-8 encoded, no BOM, RFC 4180 quoting, CRLF line endings. Descriptions are flattened to a single line and truncated to 500 chars. The structured `dataFlow` taint trace is omitted; use SARIF or JSON for the full trace.
- **Markdown** - human-readable report for pasting into a PR, ticket or wiki. Sections: header, executive summary, per-check status table, detailed findings with fenced code snippets (language tag inferred from file extension), flagged items, errors, judge verdicts, statistics (including estimated cost), and CI metadata when the scan ran in CI. All user-controlled text is escaped so findings cannot break out of tables or inject markup.
- **HTML** - self-contained interactive report with inline CSS/JS and the full `ScanResults` embedded as a JSON island. Includes filterable issues table, severity/status badges, expandable per-check sections, code snippets, and stat tiles for estimated cost and judge verdicts when available. No external resources, so the file can be emailed or hosted as-is.

### One file per finding

Alongside the main report, aghast can write a separate file for each issue —
useful when findings are handed to different owners, tracked individually, or
fed into a system that expects one document per item.

Enable it in `runtime-config.json` (there is no CLI flag):

```jsonc
{
  "reporting": {
    "includeIndividualIssueFiles": true,
    "individualIssueFormat": "markdown"   // or "json" / "html"
  }
}
```

Files are written next to the main report, grouped by check:

```
security_issues_<project>/
  aghast-sql-injection/
    issue_001_users.ts.md
    issue_002_orders.ts.md
  aghast-xss/
    issue_001_render.tsx.md
```

Numbering restarts at `001` within each check. Each run first removes
`issue_<NNN>_*` files left by the previous run, so a scan with fewer findings
does not leave stale ones behind looking current — anything else you keep in
those directories is left alone.

The main report is unaffected: this is purely additional output, and the feature
is off unless you switch it on.

### Cost and judge verdicts in reports

Estimated scan cost appears in the JSON, Markdown and HTML reports (in Markdown
under **Statistics**, in HTML as a stat tile). It is **not** a CSV column: cost is
a single value for the whole run, so repeating it on every row would invite
summing it and getting cost × issue-count.

Judge verdicts, being per-issue, appear in every format:

| Format | Where |
|--------|-------|
| JSON / SARIF | `issue.judge` object / result `kind` and `properties.judge` |
| Markdown | a **Judge Verdicts** summary section, plus a verdict block per issue |
| HTML | stat tiles, and a **Verdict** column added to the issues table |
| CSV | `judgeVerdict`, `judgeConfidence`, `judgeRationale` columns |

> **CSV consumers:** the three judge columns were appended to the end of the row
> and are **always present**, empty when the judge did not run. Appending keeps
> existing column indices valid; keeping them unconditional means the header
> shape does not change with runtime configuration, which matters more for a
> parser than a few empty cells. A consumer that asserts an exact column count
> will need updating.

## CI/CD Metadata

When aghast detects it is running inside a supported CI/CD environment, scan results include a `metadata.ciMetadata` object so downstream tooling can correlate findings with the pipeline run that produced them. In SARIF output the same fields appear under the run's `invocations[0].properties` bag (keys prefixed `aghast.`). Detection is automatic and read-only — aghast never sets or modifies CI environment variables.

Supported platforms and the env vars consulted:

| Field | GitHub Actions | GitLab CI | CircleCI |
|-------|----------------|-----------|----------|
| `jobUrl` | `GITHUB_SERVER_URL` + `GITHUB_REPOSITORY` + `GITHUB_RUN_ID` | `CI_JOB_URL` | `CIRCLE_BUILD_URL` |
| `branch` | `GITHUB_REF_NAME` | `CI_COMMIT_REF_NAME` | `CIRCLE_BRANCH` |
| `pipelineSource` | `GITHUB_EVENT_NAME` | `CI_PIPELINE_SOURCE` | _(not set)_ |
| `jobStartedAt` | `GITHUB_RUN_STARTED_AT` | `CI_JOB_STARTED_AT` | _(not set)_ |

Detection looks for `CI=true` (or `CI=1`) plus a platform-specific signal (`GITHUB_ACTIONS`, `GITLAB_CI`, or `CIRCLECI`); each flag accepts the literal string `'true'` or `'1'`. When running locally, no `ciMetadata` is emitted.

A few caveats for downstream consumers:

- **`branch` may not be a branch name.** It comes from the platform's ref env var verbatim — that's a tag name on tag pushes, and on GitHub Actions `pull_request` events it's the PR merge ref (e.g. `123/merge`). Check `pipelineSource` to disambiguate.
- **`pipelineSource` vocabularies differ across platforms.** GitHub Actions emits values like `push`, `pull_request`, `schedule`, `workflow_dispatch`; GitLab CI emits `push`, `merge_request_event`, `schedule`, `web`, `api`, etc.; CircleCI does not set this field. Treat the value as an opaque, platform-specific string.

## Check Types

aghast supports three check types with pluggable discovery methods:

| Type | AI? | Description |
|------|-----|-------------|
| `repository` | Yes | AI analyzes the entire repository against markdown instructions |
| `targeted` | Yes | A discovery method finds specific code locations, AI analyzes each one independently |
| `static` | No | A discovery method finds code locations, findings are mapped directly to issues (no AI needed, no API key needed) |

Discovery methods for `targeted` and `static` checks:

| Discovery | Requires | Description | Supports `diffFilter` |
|-----------|----------|-------------|-----------------------|
| `opengrep` | Opengrep installed | Runs Opengrep rules to discover specific code locations | Yes |
| `semgrep` | Semgrep installed | Runs Semgrep rules with the same rule syntax and SARIF output shape | Yes |
| `sarif` | SARIF file in check definition | Reads findings from an external SARIF file | Yes |
| `openant` | OpenAnt + Python 3.11+ | Runs `openant parse` on the target repo to extract code units with call graph context | Yes |
| `glob` | Nothing | Walks the repository and selects whole-file targets matching a glob pattern | No |
| `script` | A `node` or `bash` script in the check folder | Runs a user-provided script and parses its stdout into targets | No |

`glob` and `script` produce targets that carry no SARIF findings to narrow, so
they do not support the diff filter: a check using either runs over its full
target set even during a `--diff-ref` scan. See
[Configuration Reference → Discovery Methods](configuration.md#discovery-methods)
for the full field reference for each.

Diff filtering narrows findings to code touched by a git diff (plus call-graph flow). It activates automatically on all supporting discoveries whenever you provide a diff source (`--diff-ref`, `--diff-file`, `AGHAST_DIFF_REF`, or a check-level `diffRef`). OpenAnt (used for the call graph) is optional: if it isn't installed and no `AGHAST_OPENANT_DATASET` is provided, the filter falls back to **depth-0 mode** — file and line overlap only, no call-graph flow. A warning is logged when the fallback triggers. Set `checkTarget.diffFilter: false` on a specific check to exempt it. See [How It Works](how-it-works.md#diff-filtering-narrowing-a-discovery-to-changed-code) for details.

Imported SARIF locations, messages and snippets are framed as untrusted evidence. A model can still misjudge a finding. Preventing command execution also requires the read-only tool restrictions in the Claude provider.

Analysis modes for `targeted` checks (`checkTarget.analysisMode`):

| Mode | Discovery | Description |
|------|-----------|-------------|
| `custom` (default) | All | AI analyzes each target using your custom instructions markdown file |
| `false-positive-validation` | `opengrep`, `semgrep`, `sarif` | AI validates each finding as a true or false positive |
| `general-vuln-discovery` | All | AI scans each target for a broad range of security vulnerabilities |

Built-in modes (`false-positive-validation`, `general-vuln-discovery`) provide their own prompt template and don't require an instructions file. See [How It Works](how-it-works.md#three-check-types) for details.

See the [Configuration Reference](configuration.md) for check definition schemas and result statuses.

## LLM Judge Stage

The judge stage re-evaluates all findings after the main scan completes. It runs a separate LLM call per issue and annotates each with a **verdict**, **confidence**, and **rationale**. The judge is independent of the per-check AI agents — it can use a different model or provider.

**Enable** the judge by providing a model via `--judge-model` (or `AGHAST_JUDGE_MODEL`, or `judge.model` in runtime config):

```bash
aghast scan ./my-repo --config-dir ./checks \
  --judge-model claude-opus-4-7 \
  --judge-drop-false-positives
```

### Verdicts and status effects

| Verdict | Issue `judge.verdict` | Status effect |
|---|---|---|
| `true_positive` | `"true_positive"` | Check stays FAIL as before |
| `false_positive` | `"false_positive"` | No status change; optionally dropped with `--judge-drop-false-positives` |
| `uncertain` | `"uncertain"` | Check escalates to FLAG (if not already FAIL); `flagSource: "judge"` |

When `--judge-drop-false-positives` is set, confirmed false-positive issues are removed. If a check loses all its issues this way, it becomes PASS.

### Per-check opt-out

Add `"judge": false` to a check's JSON definition to skip judge evaluation for that check's issues:

```json
{
  "id": "aghast-my-check",
  "name": "My Check",
  "instructionsFile": "aghast-my-check.md",
  "judge": false
}
```

### Judge summary

When the judge stage runs, the scan banner includes a summary line:

```
  Judged:        12 issues: 9 true / 2 false / 1 uncertain (judge: claude-opus-4-7)
```

The `ScanSummary` in the JSON output includes `judgedIssues`, `falsePositives`, `uncertainJudgements`, `flaggedByCheck`, and `flaggedByJudge` counts.

SARIF output carries the verdict on each result as `kind`, plus a `properties.judge` object:

| Verdict | SARIF `kind` | Notes |
|---------|--------------|-------|
| `true_positive` | `open` | |
| `false_positive` | `pass` | Also emits a `suppressions` entry carrying the judge's rationale. `level` is omitted, since it is meaningless alongside `kind: "pass"` |
| `uncertain` | `review` | |

`pass` rather than the more obvious `false`: SARIF 2.1.0 §3.27.9 defines a closed set of `kind` values, and `false` is not among them — emitting it makes a validating consumer reject the whole document.

## CI usage — diff-scoped scans on PRs

For PR/MR pipelines you typically want to scan only the code touched by the change. Set `AGHAST_DIFF_REF` (or pass `--diff-ref`) to the base branch of the PR/MR at scan time — diff filtering activates automatically on every check whose discovery supports it. The check configs require no changes. Any individual check that should stay full-repo even during PR scans can set `checkTarget.diffFilter: false` in its definition.

**Important:** the default CI checkout is usually shallow (depth 1), which stops `git diff` from seeing the base. Disable shallow cloning or fetch the base branch explicitly before running the scan. Settings: GitHub Actions `fetch-depth: 0` on the checkout action; GitLab CI `GIT_DEPTH: "0"` as a job variable (plus an explicit `git fetch origin "$CI_MERGE_REQUEST_TARGET_BRANCH_NAME"` since GitLab's shallow clone doesn't pull the target branch even at full depth).

Diff filtering treats `--diff-ref` and configured refs as revision expressions,
never Git options. External diff programs, textconv and color are disabled for the
machine-readable patch. Normal refs and revision ranges remain supported. When
invoking from a checkout, remember that dotenv loads its `.env`; prefer a trusted
working directory and explicit CI diff inputs for untrusted repositories.

### Diff-ref value per platform

| Platform | `AGHAST_DIFF_REF` value |
|---|---|
| GitHub Actions (`pull_request`) | `origin/${{ github.base_ref }}` |
| GitLab CI (merge request pipeline) | `origin/$CI_MERGE_REQUEST_TARGET_BRANCH_NAME` |

### When to use `--diff-file` instead

Use `--diff-file <path>` when your pipeline already produces a unified diff on disk (e.g. `gh pr diff --patch > pr.diff`) and you'd rather pass that than have aghast re-run `git diff` internally. For most CI workflows `AGHAST_DIFF_REF` is simpler and needs no intermediate step.

## Cost dashboards (`aghast stats`)

Each successful scan appends a record to the local history file (`~/.aghast/history.json` by default) with token usage, estimated cost, models, duration, and per-repository metadata. The `aghast stats` subcommand summarises that history:

```bash
aghast stats                          # full summary
aghast stats --repo my-org/repo       # filter by repository (substring)
aghast stats --model claude-sonnet    # filter by model substring
aghast stats --since 2026-01-01       # only include scans started on/after this timestamp
aghast stats --json                   # raw JSON for piping to jq / spreadsheets
```

Costs are estimates derived from `config/pricing.json` (Anthropic per-million-token rates for Haiku / Sonnet / Opus). Override or extend the pricing in your runtime config — see the [Configuration Reference](configuration.md#pricing).

Set the `AGHAST_HISTORY_FILE` env var (or pass `--history-file` to `aghast stats`) to use a different file — useful for shared CI dashboards.

## Budget controls

Use `--budget-limit-cost <usd>` and `--budget-limit-tokens <n>` to cap a single scan, or persist limits in `runtime-config.json`'s `budget` section (including per-day / week / month aggregation against historical scans). When usage hits 80% of any limit a warning is logged; at 100% the scan aborts and remaining checks are recorded as ERROR. See the [Configuration Reference](configuration.md#budget-controls) for the full schema.

---

<p align="center">
  <a href="trying-it-out.md">&larr; Trying It Out</a>&nbsp;&nbsp;&bull;&nbsp;&nbsp;<a href="README.md">Documentation Index</a>&nbsp;&nbsp;&bull;&nbsp;&nbsp;<a href="creating-checks.md">Creating Checks &rarr;</a>
</p>
