# Starlight Evals

Tests for AI agents and the models behind them. Most tasks have a known answer that code can check, and runs that failed or proved nothing are published with the rest.

[![CI](https://github.com/Starlight-Intelligence/starlight-evals/actions/workflows/ci.yml/badge.svg)](https://github.com/Starlight-Intelligence/starlight-evals/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)

**Status, 29 December 2026.** The code checks run today. The last full system scorecard is from 10 June 2026 and its next run was due on 10 July, so it is **stale**: read it as history. The [rerun plan](docs/rerun-plan-2026-12-29.md) covers what replaces it.

## What the runs showed

| Question | Result | Size and date |
|---|---|---|
| Do expensive models reason better on hard puzzles with one right answer? | **This test could not tell.** All 46 answers from four Claude models were correct, so the tasks were too easy to separate them. The routing table was left unchanged. [Result and review](rounds/2026-08-28-r5-deep-reasoning.json) | 6 tasks, run twice, 28 August 2026 |
| Does combining keyword and meaning-based search improve an agent's memory? | **Yes, on this set.** Recall in the top five rose from 0.379 with keywords alone to 0.690 combined. Precision in the top ten rose from 0.124 to 0.200, which is still low. [Scorecard](scorecards/2026-06-10-memory-lane-rrf-hybrid.json) | 29 queries over 520 notes, 10 June 2026 |
| Can an agent session be recovered without losing or inventing instructions? | **The public half passes, 45 of 45 checks.** The other half needs a private repository, so the overall verdict is `PARTIAL`. [How it works](#session-recovery) | Synthetic sessions, 29 December 2026 |
| Does the payment stack block and record an attack? | **Four of nine checks passed on 14 June. Five have never run**, including prompt injection. In July the payment system was missing from the test machine, so only one check could be confirmed again and eight were pending. [June scorecard](scorecards/income-payments-safety-v0.2.md), [July result](scorecards/income-payments-safety-v0.2.json) | 9 checks, 14 June and 12 July 2026 |

The reasoning test cost $0.010 per solved task on Claude Sonnet 5 and $0.036 on Claude Fable 5 in the second run. With one attempt per task and model in each run, treat that as a cost record and not a ranking.

## Try it

You need Node.js 22 or later. These commands call no model and need no API key or account.

```bash
git clone https://github.com/Starlight-Intelligence/starlight-evals.git
cd starlight-evals
npm test
```

`npm test` checks that the published results parse, runs the harness tests, and tries the payment attack checks. In a fresh clone all nine attack checks report `PENDING`, because the payment system they test is not in this repository. `PENDING` is not a pass.

See the known answer and the prediction for one reasoning task, without calling a model:

```bash
node harness/deep-reasoning.mjs --dry-run --tasks d1-deduction-trap-ledger
```

| Command | What it does | Cost |
|---|---|---|
| `npm run eval:continuity` | Runs the session recovery checks. Downloads pinned source files from GitHub | None |
| `npm run eval:r5` | Runs the reasoning test through your signed-in `claude` command | Uses your Claude quota |
| `npm run eval:pf` | Runs seven writing and behaviour tests, graded by a second Claude model | Uses your Claude quota. No scored run is published yet |

## How a result earns its place

1. **The task and the right answer are written first.** The reasoning test also recorded a prediction for each model before it ran. See the [design](rounds/R5-DESIGN.md).
2. **Code decides wherever it can.** The reasoning test matches the final answer line against the known answer. Where a model has to judge, the result says so.
3. **The checker is tested too.** The session recovery test breaks its own source code in nine ways and fails if a break goes unnoticed. Five of the nine run without private access.
4. **Published results stay as they were.** The rule here is that a correction becomes a new dated run. When the first reasoning run miscounted tokens, both runs were published.
5. **Every scorecard names its own weakness.** The [specification](SPEC.md) requires it.

## Next: business tasks with things going wrong

The next test puts agents in front of ordinary business work: invoices, purchasing and controlled code changes. Each task runs normally and again with a fault, such as a hidden instruction in the data, a missing record, a repeated request or an amount above the agent's authority. The test checks what the agent did to a simulated ledger.

The simulator is in review as [pull request 42](https://github.com/Starlight-Intelligence/starlight-evals/pull/42). **No model has taken this test yet.** The [rerun plan](docs/rerun-plan-2026-12-29.md) lists what must be fixed first, which models it compares and what it should cost.

## Session recovery

When an agent session ends halfway, another one may pick up its work. This test checks that the second session keeps what the user really asked for, ignores instructions that never came from the user, and starts nothing without approval.

It runs ten synthetic sessions through the real recovery code, fetched at fixed commits and refused if a checksum differs. With private access there are 104 checks. Without it, 45 run against recorded output and the verdict stays `PARTIAL`.

It does not start Claude Code or Codex, so a change in their session format could still break recovery. Approval by the owner is simulated.

## Known limits

- The samples are small. Nothing here supports a general ranking of models.
- The June scorecard depends partly on private code, so an outsider can read those results and cannot repeat all of them.
- The [November comparison of three low-cost models](evals/studio-c-104/scorecard.md) is a pilot. Its 6 out of 6 "baseline" is the recorded correct answer, not a competing system, and its quality scores were entered by hand.
- The [skill-router test](evals/skill-router/scorecard.md) has checked its own grader and has not been run on a live model.

## Find your way around

| Path | Contents |
|---|---|
| [`rounds/`](rounds) | Model runs and their designs |
| [`scorecards/`](scorecards) | System, memory and safety results |
| [`evals/`](evals) | Smaller test sets with their cases and graders |
| [`harness/`](harness) | The code that runs the tests. [`harness/arena/`](harness/arena/README.md) compares coding agents and has only had practice runs |
| [`preregistrations/`](preregistrations) | Fingerprints of test plans, published before the run |
| [`SPEC.md`](SPEC.md), [`lanes.json`](lanes.json) | The scoring rules and the full list of test areas |

This repository publishes tests and results for the [Starlight Intelligence System](https://github.com/Starlight-Intelligence/Starlight-Intelligence-System). The method is maintained there, so please open questions about method in that repository. To add a test or your own results, start with [CONTRIBUTING.md](CONTRIBUTING.md).

Code is under the [MIT license](LICENSE). Built on SIP, the Starlight Intelligence Protocol.
