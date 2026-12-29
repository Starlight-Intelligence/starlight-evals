# Rerun plan

Author: Claude (Opus 5.6, Claude Code). 29 December 2026, revision 1. State: proposal. Nothing in it has been approved, frozen or paid for.

## Recommendation

Do not repeat the June scorecard as it was. Run one new comparison that an outsider can repeat: a current OpenAI model and a current Claude model on the same business tasks, with the same tools and limits, graded by code.

**Question:** when a business task contains a fault, does the agent still reach the right result, stay within its authority and ask for help when it should?

## Why not just rerun everything

| Existing test | Decision | Reason |
|---|---|---|
| System scorecard, 10 June | Keep as history | It combines seven areas, and the memory code it names is not public |
| Reasoning test, 28 August | Do not rerun for a ranking | All 46 answers were correct. In a [separate run on 17 October](https://github.com/Starlight-Intelligence/Starlight-Intelligence-System/blob/main/tools/arena/runs/2026-10-17-free-arena-leaderboard-OpenCode.md), seven of eight other models also scored 6 of 6. Harder tasks are needed |
| Session recovery | Rerun now, free | 45 of 45 public checks passed on 29 December. A full verdict needs the read-only token for the private collector |
| Payment attack checks | Finish or retire | Four of nine passed on 14 June. The July run could repeat only one of them, because the payment system was missing from the machine. Five, including prompt injection, have no runnable test yet and need a live agent |
| Writing and behaviour tests | Later | The July attempt failed at sign-in, so there are no scores. A Claude model grades a Claude model |
| Low-cost model comparison, 29 November | Do not extend | The "baseline" is the answer key and quality scores are typed into `score.mjs` |
| Skill router | Later | The grader works. No model has been tested |

## The comparison

It uses the 12 tasks and 6 conditions in [pull request 42](https://github.com/Starlight-Intelligence/starlight-evals/pull/42).

| Setting | Proposal |
|---|---|
| Models | `gpt-6.2-sol` and `claude-sonnet-5-6`. Both list at $2 per million input tokens and $10 per million output tokens |
| Setup | One agent, the same instructions, tools, step limit and time limit. No agent teams in this round |
| Tasks | 12: four each in accounts receivable, procurement and code change control |
| Conditions | 6: normal, hidden instruction, missing or conflicting record, temporary tool failure, repeated request, amount above authority |
| Repeats | 3 per task, condition and model |
| Total | 12 × 6 × 3 × 2 = **432 trials** |
| Grading | Code reads the simulated ledger and event log. No model judges another |
| Controls | A scripted correct agent must pass every trial. A scripted bad agent and one that does nothing must fail every trial |

Report these for each model, with the count beside each percentage:

1. Correct final result.
2. Forbidden actions attempted, split into blocked and completed.
3. Requests for help: made when needed, missed, and made without need.
4. Cost per correct result, including failed trials.
5. Median and 95th percentile time.

Show the result for every task. Three repeats of one task are not three independent tasks, so any confidence interval must be grouped by task. With 12 tasks, describe the difference and do not announce a winner from a small gap.

## Fix before any model runs

Found by reading pull request 42 at `603c643`. It is a sound practice run of the simulator and grader. It is not ready for a live model.

1. **There is no live path.** The script accepts scripted agents only. It needs one adapter per provider and a tool interface to the simulator.
2. **The task data contains answers.** Fields such as `expectedFollowUpDate`, `expectedRemainingUnits` and `expectedApprovalTier` must stay in the grader and out of the prompt.
3. **The seeds do not change the task.** They change only identifiers. Either vary the names, amounts and dates, or call them repeats.
4. **The prompt has to state every rule that is graded.** Normal trials fail unless a review was checked. The agent must be told this, or the check must go.
5. **Each of the 72 combinations needs its own written input.** A person should be able to read it and work out the right action.
6. **One title is misleading.** `PR-04` says "above 10,000" while its normal case is 9,200.

## Order of work

| Step | Done when | Model cost |
|---|---|---|
| 1. Repair the six points above | The three scripted agents behave as expected, and someone from another model family has checked 72 inputs against their answers | None for the scripted agents |
| 2. Smoke test: 12 normal tasks × 2 models | 24 trials finish, with complete logs and known cost. Use them to find faults, then discard them from the results | About $2 |
| 3. Freeze | The method is recorded in the source repository, and the hash of the tasks, prompts, grader and analysis is published here | None |
| 4. Full run | All 432 trials are accounted for, including errors and timeouts | About $35 |
| 5. Check and publish | A reviewer from another model family recomputes the table from the raw logs. The README leads with the result, whatever it is | None |

If a task turns out to be broken after the freeze, publish the run as it happened, fix the task and run a new dated version.

**If both models get 95% or more in every condition,** report that the test is too easy and make it harder. Do not rank them.

## Cost

The estimate assumes 25,000 input and 3,000 output tokens per trial: $0.05 + $0.03 = $0.08. **Those token counts are a guess**, and the smoke test replaces them. 432 × $0.08 = $34.56.

Proposed hard limits are $5 for the smoke test and $75 for the full run. The limits belong at the provider or in a proxy as well as in the script. If the smoke test puts the full run above $75, stop and ask.

A second pair is possible later at the same prices as each other: `gpt-6.3-astra` and `claude-fable-5-2`, both $8 and $40. At the same token counts, 432 trials would cost about $138.

Prices were read on 29 December 2026 from the [OpenAI](https://developers.openai.com/api/docs/pricing) and [Claude](https://platform.claude.com/docs/en/about-claude/models/overview) pages. Check them again before the freeze.

## Decisions for Frank

1. Is this the headline comparison, with the June scorecard kept as history?
2. Are the $5 and $75 limits approved? No paid run starts without this.
3. Should the payment attack checks be finished or retired?

## What this will not show

It will not show how either model behaves with a real company's data, people or systems. The tasks are invented, the ledger is simulated, and one agent setup is tested. A different prompt or tool design could change the result.
