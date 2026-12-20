# studio-c-104 benchmark scorecard

Run date: 2026-11-29 · product-plans #104 · n=6 · descriptive only, no significance claim · held_out: none

All inference ran inside Frank's authorized free Workers AI window. Actual cost is $0.00 for every model; list-price estimates are shown beside it.

## Per-case results

| Case | glm-5.3 | deepseek-v4.1-flash | clef-flash | baseline |
|---|---|---|---|---|
| C1 | no artifact · model_rejected_input | **accepted** · fid 5 · a11y 1 · fn 1 · ux 5 | not accepted · fid 0 · a11y 0 · fn 0 · ux 1 | **accepted** · fid 5 · a11y 0 · fn 1 · ux 4 |
| C2 | no artifact · rate_limit_exhausted | **accepted** · fid 4 · a11y 1 · fn 1 · ux 3 | not accepted · fid 3 · a11y 0 · fn 1 · ux 2 | **accepted** · fid 5 · a11y 0 · fn 1 · ux 4 |
| C4 | **accepted** · fid 5 · fn 1 · ux 5 | **accepted** · fid 5 · fn 1 · ux 5 | not accepted · fid 2 · fn 0 · ux 2 | **accepted** · fid 4 · fn 1 · ux 4 |
| C5 | not accepted · fid 0 · fn 0 · ux 1 | not accepted · fid 0 · fn 0 · ux 1 | not accepted · fid 0 · fn 0 · ux 1 | **accepted** · fid 5 · fn 1 · ux 5 |
| C6 | not accepted · fid 0 · fn 0 · ux 1 | not accepted · fid 0 · fn 0 · ux 1 | not accepted · fid 0 · fn 0 · ux 1 | **accepted** · fid 5 · fn 1 · ux 5 |
| C7 | **accepted** · fid 5 · fn 1 · ux 5 | **accepted** · fid 5 · fn 1 · ux 5 | **accepted** · fid 5 · fn 1 · ux 4 | **accepted** · fid 5 · fn 1 · ux 5 |

Accepted requires a successful artifact (run status ok with a parsed answer), a blind-judge verdict, fidelity >= 4 and correct functionality. A failed or missing run shows `no artifact` and is never scored. `a11y` is scored only on visual cases; `fn` is functionality; `ux` is user acceptance.

## Per-model totals

| Model | Accepted | Usable | No artifact | Mean fidelity | List estimate | Actual | Cost / accepted |
|---|---|---|---|---|---|---|---|
| glm-5.3 | 2/6 | 4/6 | 2 | 1.67 | $0.016842 | $0.00 | $0.008421 |
| deepseek-v4.1-flash | 4/6 | 6/6 | 0 | 3.17 | $0.004887 | $0.00 | $0.001222 |
| clef-flash | 1/6 | 6/6 | 0 | 1.67 | $0.000611 | $0.00 | $0.000611 |
| baseline | 6/6 | 6/6 | 0 | 4.83 | $0.000000 | $0.00 | $0.000000 |

Prices used for the list estimate (per million tokens): glm-5.3 in $1.40 / out $4.40; deepseek-v4.1-flash in $0.30 / out $1.20; clef-flash $0.038. Cost per accepted output = list estimate / accepted count. The baseline has no inference cost.

## What the run shows

- The two PR defect cases (C5, C6) were false negatives for every model. Each trusted the pull-request description and file list. The payload carried no diff hunks, so this is as much a case-design result as a model result; it is recorded as a gap, not a clean model verdict.
- The docs-only control (C7) was correct for all three models. The visual clean control (C2) was correct at the defect level for deepseek and clef.
- C1 separated the models: deepseek named the wordmark/navigation collision; clef's probability said no defect. glm-5.3 produced no artifact: five HTTP 429s, then a 400 on attempt 6 saying it is not a multimodal model — that single attempt is the only evidence of the capability limit.
- C2 is unmeasured for glm-5.3: all six attempts returned HTTP 429, so the request never reached the model. It is recorded as `rate_limit_exhausted`, not as a vision failure.
- C4 separated them differently: glm and deepseek both found the metadata regressions (truncated title, generic tags) and called the revision mixed; clef reduced it to a cosmetic change.

## Blind judging

Seed 10420261129. Packets are in `blind-judge/packets/`, verdicts in `blind-judge/verdicts/`, label mapping in `blind-judge/key.json`. A model never judged its own output. This table is derived from the recorded verdicts, not hand-written.

| Case | Judge | Picked | Consensus |
|---|---|---|---|
| C1 | cloudflare/clef-flash, deepseek-ai/deepseek-v4.1-flash-1017 | cloudflare/clef-flash → deepseek-ai/deepseek-v4.1-flash-1017<br>deepseek-ai/deepseek-v4.1-flash-1017 → deterministic-baseline | split |
| C2 | cloudflare/clef-flash, deepseek-ai/deepseek-v4.1-flash-1017 | cloudflare/clef-flash → deepseek-ai/deepseek-v4.1-flash-1017<br>deepseek-ai/deepseek-v4.1-flash-1017 → deterministic-baseline | split |
| C4 | deepseek-ai/deepseek-v4.1-flash-1017, zai-org/glm-5.3 | deepseek-ai/deepseek-v4.1-flash-1017 → zai-org/glm-5.3<br>zai-org/glm-5.3 → deterministic-baseline | split |
| C5 | deepseek-ai/deepseek-v4.1-flash-1017, zai-org/glm-5.3 | deepseek-ai/deepseek-v4.1-flash-1017 → deterministic-baseline<br>zai-org/glm-5.3 → deterministic-baseline | unanimous |
| C6 | deepseek-ai/deepseek-v4.1-flash-1017, zai-org/glm-5.3 | deepseek-ai/deepseek-v4.1-flash-1017 → deterministic-baseline<br>zai-org/glm-5.3 → deterministic-baseline | unanimous |
| C7 | deepseek-ai/deepseek-v4.1-flash-1017, zai-org/glm-5.3 | deepseek-ai/deepseek-v4.1-flash-1017 → TIE<br>zai-org/glm-5.3 → deepseek-ai/deepseek-v4.1-flash-1017 | split |

