# studio-c-104 model benchmark receipt

- Author: OpenCode (harness), running DeepSeek V4.1 Flash; created 2026-11-29, revision 1.
- Product plan: https://github.com/frankxai/product-plans/issues/104
- Lane: `starlight-evals`, branch `agent/opencode/evals-104-20261129`, base `e8cee24` (origin/main).
- State: artifacts written, benchmark executed, draft PR opened. Not reviewed, not merged.

## Budget authority

Frank authorized Workers AI spend for 2026-11-29; inference ran inside the free window.

Actual cost recorded for every call is $0.00 with `cost_window: "free-tier 2026-11-29"`. List-price estimates are reported beside it. They are computed from the token counts in each response and these per-million prices: glm-5.3 in $1.40 / out $4.40; deepseek-v4.1-flash in $0.30 / out $1.20; clef-flash $0.038.

## Schema

`starlight-evals/studio-c-104.scorecard.v1` in `scorecard.json`. One row per case × model with `usable_artifact`, `fidelity`, `accessibility` (visual cases only), `functionality`, `user_acceptance`, `elapsed_ms`, `repair_count`, `tokens_in`, `tokens_out`, `actual_cost_usd`, `cost_window`, `list_price_estimate_usd`. `scorecard.md` carries the comparison table.

`accepted = successful artifact (run status ok with a parsed answer) AND a blind-judge verdict for that case × model AND usable_artifact=1 AND fidelity>=4 AND functionality=1`. A failed or missing run records `score_reason: "no_artifact"`, zeroed scores and is never accepted. `cost_per_accepted_output_usd = list_price_estimate_usd / accepted count`.

## Cases and rights

Six cases, all Frank-owned (gencreator.ai, frankx.ai-vercel-website, Arcanea-Labs/arcanea-ai-app). No third-party material. **No redaction pass was performed**; the rights statement says so rather than claiming one.

- C1 tablet 768 before/after — defect true, "The old tablet navigation overlaps its wordmark."
- C2 mobile 375 + desktop 1440 before/after — **clean control**: the recorded evidence shows zero horizontal overflow and no overlap at those widths; the change is copy and navigation. The recon implied a defect here; the screenshots and `layout-smoke.json` do not support one, so it is scored as a false-positive probe.
- C4 writing — draft (257 lines) vs published (237 lines, 36 differing lines). Ground truth: mixed; body unchanged except one added internal link; metadata regressed.
- C5 web-919 — defect true, P0, reverted by #934.
- C6 arc-624 — defect true, P1, reverted by #626.
- C7 web-1157 — defect false, docs-only.

## Commands and exit codes

| Command | Result |
|---|---|
| `cf ai run "@cf/zai-org/glm-5.3" --dry-run --body @evals/studio-c-104/requests/c1-cf-zai-org-glm-5-3.json` | exit 0, body validated (dry run echoed the request) |
| `node evals/studio-c-104/build-requests.mjs` | exit 0, wrote 18 request bodies + `jobs.json` |
| `node evals/studio-c-104/run.mjs --only C7` | exit 0, 3/3 calls ok |
| `node evals/studio-c-104/run.mjs --only C1,C2,C4,C5,C6` | partially completed inside a 25-minute tool timeout; 12/15 ok, glm C1/C2 failed (400), the last three clef calls were resumed separately |
| `node evals/studio-c-104/run.mjs --only C4,C5,C6 --model clef` | 3/3 ok (PowerShell wrapper printed exit 1 from a Node DEP0190 stderr warning; the runner reported `done: 3/3 ok`) |
| `node evals/studio-c-104/extract.mjs` | exit 0, 18 rows normalized |
| `node evals/studio-c-104/judge.mjs --missing` | exit 0, 12/12 re-judged because no verdict fingerprint matched; a second run skips all 12 |
| `node evals/studio-c-104/score.mjs` | exit 0, wrote scorecard.json + scorecard.md from recorded verdicts |
| `node --test evals/studio-c-104/guards.test.mjs` | exit 0, 10/10 guards pass |

Per-call exit codes are in `runs/2026-11-29/<model>/*.meta.json`; verbatim errors are in `*.attemptN.err.txt`.

## What refused to run

1. **glm-5.3 vision is evidenced by one attempt, not two cases.** C1 attempts 1–5 returned HTTP 429; attempt 6 returned `[8007] AiError: … "@cf<path> is not a multimodal model" … 400`. That single attempt is the only evidence glm rejects image input. C2 is different: **all six attempts returned HTTP 429** (`rate_limited: true`), so the request never reached the model. C2 is an unmeasured case for glm vision (`rate_limit_exhausted`), not a capability result. Both keep `no_artifact` because neither produced a usable answer; the scorecard records the different causes. deepseek and clef-flash both accepted image input.
2. **Per-minute rate limit.** Early calls hit:
   `[3021] AiError: AiError: rate limiting: inference request per min rate reached ... 429 Too Many Requests`
   The runner backed off 65s and retried; `repair_count` in the scorecard is these transport retries, not model repairs.

## Blind judging

Seed **10420261129**. Packets strip authorship, shuffle labels, and each judge is from a different family than every candidate it scores; no model judged its own output. Packet → label mapping is in `blind-judge/key.json`; raw verdicts are in `blind-judge/verdicts/`, each bound to its packet by a fingerprint. C1/C2 images are read from the versioned request bodies. The summary is derived from those files; C1, C2, C4 and C7 are recorded as split and C5/C6 as unanimous baseline.

## Review fixes (Codex review of head 5af0d0b)

1. `score.mjs` now gates every inference row on a successful artifact (`run.status === "ok"` with a parsed answer) and on a blind-judge verdict for that case × model. A missing or failed run gets zeroed scores, `score_reason: "no_artifact"`, and is never accepted. Guard: empty `normalized.json` yields 0 accepted and six `no_artifact` rows per inference model.
2. `extract.mjs` binds each raw body to the latest invocation's `meta.json`. A nonzero exit or missing meta marks the row failed/missing and never parses a leftover raw file. `run.mjs` also deletes the previous raw body when an attempt fails. Guard: a valid body plus `exit_code: 1` normalizes to `failed` with `text: null`.
3. `run.mjs` validates argv before any job selection, network call or file write. `--help` prints usage and exits 0; unknown flags exit 2 with no side effects. Guard: `--help` exits 0 with an untouched runs dir; `--dry-run` exits 2 and writes nothing.

The stricter gate initially dropped deepseek to 2/6 because only deepseek had judged C4-C7, so its own outputs had no cross-family verdict. Four glm judge packets were added for C4-C7; with full coverage the published numbers are unchanged: glm 2/6, deepseek 4/6, clef 1/6, baseline 6/6. No case flipped to `no_artifact` beyond glm's C1/C2 missing artifacts.

## Review fixes (Codex review of head ad1fb48)

1. `judge.mjs --missing` binds each cached verdict to a SHA-256 fingerprint of the **submitted request body plus label mapping** (instructions, scoring questions, embedded images and candidates), written only when a judge run succeeds. A changed answer set, shuffle, prompt or image invalidates the verdict. Guard: a mismatched fingerprint is rejected; `--build-only` writes packets but no fingerprint.
2. Judge packets load screenshots from the versioned `requests/*-clef-flash.json` bodies (embedded data URLs), not absolute personal paths, so judging runs on another checkout. The four absolute `C:/Users/frank/...` reads are gone.
3. `score.mjs` derives the blind-judge summary from `key.json` + `verdicts/*.raw.txt`; nothing is hand-written. **Correction:** the previous summary was wrong for C2 and C7. C2 is a split (clef picks deepseek 3.42 vs baseline 3.10; deepseek picks baseline 5 vs clef 2), not a baseline win at 3.64/2.86. C7 is a split/tie (deepseek says TIE at all 5s; glm picks deepseek 5, baseline 4, clef 5), not a glm win at 4-3. `scorecard.md` now publishes the recorded result.
4. `run.mjs` treats an invocation as rate-limited only when it failed and the diagnostic contains the 429 signal. A successful response containing `prompt_tokens: 1429` is no longer retried. Guard covers that case.

## Micro-round fixes (Codex review of head 7cfb74e)

1. Receipt honesty: C1 attempt 6 is the only evidence glm-5.3 rejects image input; C2 is six HTTP 429s and is recorded as `rate_limit_exhausted`, an unmeasured case. The scorecard now carries `no_artifact_cause` (`model_rejected_input` for C1, `rate_limit_exhausted` for C2).
2. `judge.mjs` writes and invokes packet bodies from the selected `STUDIO_C104_BLIND` directory, so a verdict, fingerprint and mapping always describe the same packet.
3. `judge.mjs` and `score.mjs` refuse to run when `normalized.json` is older than any `*.raw.txt` or `*.meta.json`, telling the user to run `extract.mjs` first. The replay sequence is corrected below.

The C2/C7 correction changed no accepted or fidelity number: acceptance is per case × model on artifact plus verdict presence, and the fidelity scores are author-recorded against ground truth. The corrected summary is published as the honest result.

## Final micro-round (Codex review of head b904e33)

1. `judgeDir(here)` in `lib.mjs` is the single resolution point for the judge directory. `judge.mjs`, `score.mjs` and `loadVerdicts` all use it, so `STUDIO_C104_BLIND` selects coverage, verdicts and the summary together. Guard: score with an empty selected dir records no blind cases and never reads the committed one.
2. Fingerprints now cover the complete submitted request body plus label mapping (instructions, scoring questions, embedded images), not just packet candidates. Every fingerprint changed, so all 12 verdicts were re-judged for real on 2026-11-29. 11 of 12 recorded the same pick; C4's glm judge changed from TIE to baseline, which is still a split. No accepted, fidelity or cost number moved.
3. `judge.mjs` validates argv before any write or inference: `--help` exits 0 with usage, unknown flags exit 2. Guard covers both.

## Issue #38 follow-up (head d3e969a)

1. `score.mjs` coverage now requires a fingerprint-valid verdict, not mere file existence. `loadVerdictEvidence` recomputes `requestFingerprint(current body, mapping)` and compares it to the stored sidecar; a mismatch records `score_reason: "stale_verdict"`, grants no coverage and is excluded from the summary. Guard: a stale C7 verdict yields zero coverage and `stale_verdict`.
2. `run.mjs` writes `run-log.json` under `STUDIO_C104_RUNS` (creating it if needed), so a replay cannot overwrite the committed historical log. Guard: a temp run dir receives `[]` and the committed log is byte-identical afterwards.

No re-judge occurred: fingerprints were already computed over the submitted body at d3e969a, so the chain skipped all 12. Published numbers unchanged.

## Terminal round (Codex review of head 3790b67)

`loadVerdictEvidence` now validates the parsed verdict before it can grant coverage: it requires a resolvable winner (a mapped label or an explicit TIE) and fidelity evidence. A body that is empty, truncated or nonconforming is recorded as `invalid_verdict` with zero coverage, zero `usable_artifact` and no acceptance. The two legacy per-field C5/C6 verdicts still resolve a winner and carry `fidelity=`, so all 12 recorded verdicts remain valid. Guard: `{}` with a matching fingerprint yields zero coverage and `invalid_verdict`.

Chain re-run: extract -> judge --missing (0 re-judged) -> score -> guards. Published numbers unchanged.

## Results

| Model | Accepted | Usable | Mean fidelity | List estimate | Actual | Cost / accepted |
|---|---|---|---|---|---|---|
| glm-5.3 | 2/6 | 4/6 | 1.67 | $0.016842 | $0.00 | $0.008421 |
| deepseek-v4.1-flash | 4/6 | 6/6 | 3.17 | $0.004887 | $0.00 | $0.001222 |
| clef-flash | 1/6 | 6/6 | 1.67 | $0.000611 | $0.00 | $0.000611 |
| deterministic baseline | 6/6 | 6/6 | 4.83 | $0.00 | $0.00 | $0.00 |

Per-case detail is in `scorecard.md`. The headline: every model missed both PR defect cases (C5, C6), and the payload carried no diff hunks, so that is partly a case-design limit. C1 separated vision (deepseek named the collision, clef denied it); C4 separated editorial reading (glm and deepseek found the metadata regressions, clef called it cosmetic).

## Recorded gaps

1. **n=6, descriptive only.** No significance claim is made. `held_out: none`.
2. **No character-revision case exists.** Writing coverage is one article pair; it cannot show character-level edit quality.
3. **No train/test duplicate screen was run.** The cases were not screened for overlap with model training data.

Additional honest limits: C5/C6 payloads have title, body, diffstat and file list but no diff hunks, which likely caused the universal false negative; judge calls are single-sample with no agreement statistic; C2's label was corrected against the evidence rather than the recon's assumption.

## Replay

- Prompt revision: `build-requests.mjs` sha256 `cb7223ae360ef861…`; judge prompt `judge.mjs` sha256 `fa094a8aebc4e4b4…`; scorer `score.mjs` sha256 `27cbc32630b42a3e…`; runner `run.mjs` sha256 `d7c6976e8545d55a…`; extractor `extract.mjs` sha256 `c5a3fafebbda20e7…`; guards `guards.test.mjs` sha256 `c3759c076420baa3…`; shared helpers `lib.mjs` sha256 `6593d7e844aff50a…`; verdict parser `verdicts.mjs` sha256 `e7d2eac7316340ca…`; cases `cases.jsonl` sha256 `5bf7c63fcbbaa963…`.
- Model revisions: `@cf/zai-org/glm-5.3`, `@cf/deepseek-ai/deepseek-v4.1-flash-1017`, `@cf/cloudflare/clef-flash`, invoked 2026-11-29 with `cf` 1.0.0-beta.21. Responses carry `created` timestamps in `runs/2026-11-29/`.
- To replay: `node build-requests.mjs`, then `node run.mjs`, **then `node extract.mjs`**, then `node judge.mjs --missing`, then `node score.mjs`. `judge` and `score` refuse stale artifacts, so `extract` is mandatory after any run. Request bodies are deterministic from the local sources and `%TEMP%/pr{919,624,1157}.json`; re-fetch those with `gh pr view` first.
