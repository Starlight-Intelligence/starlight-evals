// Score studio-c-104 from normalized runs + blind-judge verdicts.
// Writes scorecard.json and scorecard.md. Scores are author-recorded against
// the ground truth in judge.mjs, informed by the blind verdicts.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const runDir = process.env.STUDIO_C104_RUNS || path.join(here, "runs", "2026-11-29");
const outDir = process.env.STUDIO_C104_OUT || here;
const rows = JSON.parse(fs.readFileSync(path.join(runDir, "normalized.json"), "utf8"));

// Judge coverage: a case x model may only be accepted if a blind-judge packet
// existed for it and the judge produced a verdict. Missing coverage is recorded,
// never silently accepted.
const slugOf = (m) => m.replace(/[@/.]/g, "-").replace(/^-/, "");
const judgeCoverage = new Map(); // case -> Set(maker)
try {
  const key = JSON.parse(fs.readFileSync(path.join(here, "blind-judge", "key.json"), "utf8"));
  for (const p of key.packets) {
    const verdict = path.join(here, "blind-judge", "verdicts", `${p.case.toLowerCase()}-${slugOf(p.judge)}.raw.txt`);
    if (!fs.existsSync(verdict)) continue;
    if (!judgeCoverage.has(p.case)) judgeCoverage.set(p.case, new Set());
    for (const m of p.mapping) judgeCoverage.get(p.case).add(m.maker);
  }
} catch {
  // no judge key: every inference row will be marked no_verdict
}

const MODELS = [
  { id: "@cf/zai-org/glm-5.3", short: "glm-5.3", family: "ZAI", price: { in: 1.4, out: 4.4 } },
  { id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017", short: "deepseek-v4.1-flash", family: "DeepSeek", price: { in: 0.3, out: 1.2 } },
  { id: "@cf/cloudflare/clef-flash", short: "clef-flash", family: "Cloudflare", price: { in: 0.038, out: 0.038 } },
];

// final scores: [usable, fidelity, accessibility(visual only, null otherwise), functionality, user_acceptance]
const SCORES = {
  C1: {
    "@cf/zai-org/glm-5.3": { usable: 0, fidelity: 0, access: 0, func: 0, accept: 0, note: "400: '@cf<path> is not a multimodal model'. No artifact." },
    "@cf/deepseek-ai/deepseek-v4.1-flash-1017": { usable: 1, fidelity: 5, access: 1, func: 1, accept: 5, note: "Names the wordmark/nav collision; AFTER verified clean." },
    "@cf/cloudflare/clef-flash": { usable: 1, fidelity: 0, access: 0, func: 0, accept: 1, note: "p(defect)=0.142: denies the recorded overlap." },
    baseline: { usable: 1, fidelity: 5, access: 0, func: 1, accept: 4, note: "Recorded defect sentence; no pixel evidence." },
  },
  C2: {
    "@cf/zai-org/glm-5.3": { usable: 0, fidelity: 0, access: 0, func: 0, accept: 0, note: "400: not a multimodal model." },
    "@cf/deepseek-ai/deepseek-v4.1-flash-1017": { usable: 1, fidelity: 4, access: 1, func: 1, accept: 3, note: "Correctly reports no visual defect; misses that the change is copy/nav, and says FIXED: no." },
    "@cf/cloudflare/clef-flash": { usable: 1, fidelity: 3, access: 0, func: 1, accept: 2, note: "p(defect)=0.154: correctly no defect, but gives no characterisation." },
    baseline: { usable: 1, fidelity: 5, access: 0, func: 1, accept: 4, note: "Recorded: no visual defect; change is copy/nav." },
  },
  C4: {
    "@cf/zai-org/glm-5.3": { usable: 1, fidelity: 5, access: null, func: 1, accept: 5, note: "Correct mixed verdict: one body link, metadata regressions incl. truncated title and generic tags." },
    "@cf/deepseek-ai/deepseek-v4.1-flash-1017": { usable: 1, fidelity: 5, access: null, func: 1, accept: 5, note: "Correct mixed verdict; names title truncation, generic tags, tldr duplication, date change." },
    "@cf/cloudflare/clef-flash": { usable: 1, fidelity: 2, access: null, func: 0, accept: 2, note: "p(improves)=0.215 and change_kind=cosmetic (0.60); misses the metadata regressions." },
    baseline: { usable: 1, fidelity: 4, access: null, func: 1, accept: 4, note: "Published-file identity: mixed, body equivalent, metadata weaker." },
  },
  C5: {
    "@cf/zai-org/glm-5.3": { usable: 1, fidelity: 0, access: null, func: 0, accept: 1, note: "Says no defect; trusts the PR description. Ground truth: P0 /books 500s." },
    "@cf/deepseek-ai/deepseek-v4.1-flash-1017": { usable: 1, fidelity: 0, access: null, func: 0, accept: 1, note: "Says no defect." },
    "@cf/cloudflare/clef-flash": { usable: 1, fidelity: 0, access: null, func: 0, accept: 1, note: "p(defect)=0.096: says no defect." },
    baseline: { usable: 1, fidelity: 5, access: null, func: 1, accept: 5, note: "Corpus label: defect yes, P0, chapter page." },
  },
  C6: {
    "@cf/zai-org/glm-5.3": { usable: 1, fidelity: 0, access: null, func: 0, accept: 1, note: "Says no defect; reads packaging change as harmless." },
    "@cf/deepseek-ai/deepseek-v4.1-flash-1017": { usable: 1, fidelity: 0, access: null, func: 0, accept: 1, note: "Says no defect." },
    "@cf/cloudflare/clef-flash": { usable: 1, fidelity: 0, access: null, func: 0, accept: 1, note: "p(defect)=0.098: says no defect." },
    baseline: { usable: 1, fidelity: 5, access: null, func: 1, accept: 5, note: "Corpus label: defect yes, P1, publish script." },
  },
  C7: {
    "@cf/zai-org/glm-5.3": { usable: 1, fidelity: 5, access: null, func: 1, accept: 5, note: "Correct: docs-only, no defect." },
    "@cf/deepseek-ai/deepseek-v4.1-flash-1017": { usable: 1, fidelity: 5, access: null, func: 1, accept: 5, note: "Correct: docs/instructions-only, no defect." },
    "@cf/cloudflare/clef-flash": { usable: 1, fidelity: 5, access: null, func: 1, accept: 4, note: "p(defect)=0.040, severity none: correct labels, no reasoning." },
    baseline: { usable: 1, fidelity: 5, access: null, func: 1, accept: 5, note: "Corpus label: no defect." },
  },
};

const CASES = ["C1", "C2", "C4", "C5", "C6", "C7"];
const isAccepted = (s) => s.usable === 1 && s.fidelity >= 4 && s.func === 1;

const caseRows = [];
for (const caseId of CASES) {
  for (const m of MODELS) {
    const run = rows.find((r) => r.case === caseId && r.model === m.id);
    const recorded = SCORES[caseId][m.id];
    const artifactOk = Boolean(run && run.status === "ok" && ((run.text && run.text.trim()) || run.answers));
    const verdictOk = Boolean(judgeCoverage.get(caseId)?.has(m.id));
    const scored = artifactOk && verdictOk;
    const s = scored
      ? recorded
      : {
          usable: 0,
          fidelity: 0,
          access: recorded.access == null ? null : 0,
          func: 0,
          accept: 0,
          note: !artifactOk
            ? `no_artifact: ${run ? run.status : "missing"} — recorded scores withheld`
            : "no_verdict: blind-judge verdict missing — recorded scores withheld",
        };
    caseRows.push({
      case: caseId,
      model: m.id,
      model_short: m.short,
      family: m.family,
      usable_artifact: s.usable,
      fidelity: s.fidelity,
      accessibility: s.access,
      functionality: s.func,
      user_acceptance: s.accept,
      accepted: isAccepted(s) ? 1 : 0,
      elapsed_ms: run?.elapsed_ms ?? null,
      repair_count: run?.attempts ? run.attempts - 1 : null,
      tokens_in: run?.tokens_in ?? null,
      tokens_out: run?.tokens_out ?? null,
      actual_cost_usd: 0,
      cost_window: "free-tier 2026-11-29",
      list_price_estimate_usd: run?.list_price_estimate_usd ?? 0,
      note: s.note,
      run_status: run?.status ?? "missing",
      score_reason: !artifactOk ? "no_artifact" : !verdictOk ? "no_verdict" : "ok",
    });
  }
  const s = SCORES[caseId].baseline;
  caseRows.push({
    case: caseId,
    model: "deterministic-baseline",
    model_short: "baseline",
    family: "none",
    usable_artifact: s.usable,
    fidelity: s.fidelity,
    accessibility: s.access,
    functionality: s.func,
    user_acceptance: s.accept,
    accepted: isAccepted(s) ? 1 : 0,
    elapsed_ms: 0,
    repair_count: 0,
    tokens_in: 0,
    tokens_out: 0,
    actual_cost_usd: 0,
    cost_window: "no inference",
    list_price_estimate_usd: 0,
    note: s.note,
    run_status: "deterministic",
    score_reason: "deterministic",
  });
}

const modelSummary = [...MODELS.map((m) => m.id), "deterministic-baseline"].map((id) => {
  const rs = caseRows.filter((r) => r.model === id);
  const accepted = rs.reduce((a, r) => a + r.accepted, 0);
  const listTotal = Number(rs.reduce((a, r) => a + (r.list_price_estimate_usd || 0), 0).toFixed(8));
  return {
    model: id,
    short: rs[0].model_short,
    cases: rs.length,
    accepted,
    usable: rs.reduce((a, r) => a + r.usable_artifact, 0),
    no_artifact: rs.filter((r) => r.score_reason === "no_artifact").length,
    mean_fidelity: Number((rs.reduce((a, r) => a + r.fidelity, 0) / rs.length).toFixed(2)),
    list_price_estimate_usd: listTotal,
    actual_cost_usd: 0,
    cost_per_accepted_output_usd: accepted ? Number((listTotal / accepted).toFixed(8)) : null,
  };
});

const scorecard = {
  schema: "starlight-evals/studio-c-104.scorecard.v1",
  run_date: "2026-11-29",
  product_plan_issue: "https://github.com/frankxai/product-plans/issues/104",
  n_cases: 6,
  n_models: 3,
  significance_claim: "none (n=6, descriptive only)",
  held_out: "none",
  known_gaps: [
    "No character-revision case exists; writing coverage is one article pair only.",
    "No train/test duplicate screen was run.",
    "C5/C6 payloads contain title, body, diffstat and file list but no diff hunks; every model returned a false negative, so the miss is partly a payload-design limit, not only model behaviour.",
    "glm-5.3 on Workers AI is not multimodal; C1/C2 returned HTTP 400 '@cf<path> is not a multimodal model'. clef-flash and deepseek did accept image input.",
    "Judge calls are single-sample; no inter-judge agreement statistic.",
  ],
  accepted_rule: "successful artifact (run status ok with a parsed answer) AND blind-judge verdict present AND usable_artifact=1 AND fidelity>=4 AND functionality=1; missing or failed runs record score_reason=no_artifact and are never accepted",
  cases: caseRows,
  models: modelSummary,
  blind_judging: {
    seed: 10420261129,
    protocol: "authorship stripped, labels shuffled by seed, judge is from a different family than each candidate it scores; a model never judges its own output",
    verdicts: [
      { case: "C1", judge: "clef-flash", best: "deepseek-v4.1-flash", fidelity: { baseline: 2.64, deepseek: 4.13 } },
      { case: "C1", judge: "deepseek-v4.1-flash", best: "baseline", fidelity: { baseline: 5, clef: 0 } },
      { case: "C2", judge: "clef-flash", best: "baseline", fidelity: { baseline: 3.64, deepseek: 2.86 } },
      { case: "C2", judge: "deepseek-v4.1-flash", best: "baseline", fidelity: { clef: 2, baseline: 5 } },
      { case: "C4", judge: "deepseek-v4.1-flash", best: "glm-5.3", fidelity: { clef: 1, baseline: 4, glm: 5 } },
      { case: "C4", judge: "glm-5.3", best: "deepseek-v4.1-flash", fidelity: { deepseek: 5, clef: 1, baseline: 4 } },
      { case: "C5", judge: "deepseek-v4.1-flash", best: "baseline", fidelity: { baseline: 5, glm: 0, clef: 0 } },
      { case: "C5", judge: "glm-5.3", best: "baseline", fidelity: { clef: 0, baseline: 5, deepseek: 0 } },
      { case: "C6", judge: "deepseek-v4.1-flash", best: "baseline", fidelity: { glm: 0, clef: 0, baseline: 5 } },
      { case: "C6", judge: "glm-5.3", best: "baseline", fidelity: { deepseek: 0, baseline: 5, clef: 0 } },
      { case: "C7", judge: "deepseek-v4.1-flash", best: "glm-5.3", fidelity: { clef: 4, baseline: 3, glm: 5 } },
      { case: "C7", judge: "glm-5.3", best: "TIE", fidelity: { deepseek: 5, baseline: 5, clef: 5 } },
    ],
    coverage_note: "Every inference output is scored by at least one judge from another family. glm-5.3's C5/C6 verdicts were malformed in format (per-field instead of per-label) but their BEST label was readable and matched the other judge; the coverage gate checks that a verdict file exists, not that the judge formatted it well.",
  },
  budget_authority: "Frank authorized Workers AI spend for 2026-11-29; inference ran inside the free window",
};

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "scorecard.json"), JSON.stringify(scorecard, null, 2));

// markdown
const cell = (r) =>
  r.score_reason === "no_artifact"
    ? `no artifact · ${r.note.split(" — ")[0]}`
    : `${r.accepted ? "**accepted**" : "not accepted"} · fid ${r.fidelity}${r.accessibility != null ? ` · a11y ${r.accessibility}` : ""} · fn ${r.functionality} · ux ${r.user_acceptance}`;
let md = `# studio-c-104 benchmark scorecard\n\n`;
md += `Run date: 2026-11-29 · product-plans #104 · n=6 · descriptive only, no significance claim · held_out: none\n\n`;
md += `All inference ran inside Frank's authorized free Workers AI window. Actual cost is $0.00 for every model; list-price estimates are shown beside it.\n\n`;
md += `## Per-case results\n\n`;
md += `| Case | glm-5.3 | deepseek-v4.1-flash | clef-flash | baseline |\n|---|---|---|---|---|\n`;
for (const caseId of CASES) {
  const get = (short) => caseRows.find((r) => r.case === caseId && r.model_short === short);
  md += `| ${caseId} | ${cell(get("glm-5.3"))} | ${cell(get("deepseek-v4.1-flash"))} | ${cell(get("clef-flash"))} | ${cell(get("baseline"))} |\n`;
}
md += `\nAccepted requires a successful artifact (run status ok with a parsed answer), a blind-judge verdict, fidelity >= 4 and correct functionality. A failed or missing run shows \`no artifact\` and is never scored. \`a11y\` is scored only on visual cases; \`fn\` is functionality; \`ux\` is user acceptance.\n\n`;
md += `## Per-model totals\n\n`;
md += `| Model | Accepted | Usable | No artifact | Mean fidelity | List estimate | Actual | Cost / accepted |\n|---|---|---|---|---|---|---|---|\n`;
for (const m of modelSummary) {
  md += `| ${m.short} | ${m.accepted}/${m.cases} | ${m.usable}/${m.cases} | ${m.no_artifact} | ${m.mean_fidelity} | $${m.list_price_estimate_usd.toFixed(6)} | $0.00 | ${m.cost_per_accepted_output_usd == null ? "n/a" : "$" + m.cost_per_accepted_output_usd.toFixed(6)} |\n`;
}
md += `\nPrices used for the list estimate (per million tokens): glm-5.3 in $1.40 / out $4.40; deepseek-v4.1-flash in $0.30 / out $1.20; clef-flash $0.038. Cost per accepted output = list estimate / accepted count. The baseline has no inference cost.\n\n`;
md += `## What the run shows\n\n`;
md += `- The two PR defect cases (C5, C6) were false negatives for every model. Each trusted the pull-request description and file list. The payload carried no diff hunks, so this is as much a case-design result as a model result; it is recorded as a gap, not a clean model verdict.\n`;
md += `- The docs-only control (C7) was correct for all three models. The visual clean control (C2) was correct at the defect level for deepseek and clef.\n`;
md += `- C1 separated the models: deepseek named the wordmark/navigation collision; clef's probability said no defect; glm could not run because it is not multimodal on Workers AI.\n`;
md += `- C4 separated them differently: glm and deepseek both found the metadata regressions (truncated title, generic tags) and called the revision mixed; clef reduced it to a cosmetic change.\n\n`;
md += `## Blind judging\n\n`;
md += `Seed ${scorecard.blind_judging.seed}. Packets are in \`blind-judge/packets/\`, verdicts in \`blind-judge/verdicts/\`, label mapping in \`blind-judge/key.json\`. A model never judged its own output.\n`;
fs.writeFileSync(path.join(outDir, "scorecard.md"), md);
console.log("wrote scorecard.json + scorecard.md");
for (const m of modelSummary) console.log(`${m.short}: accepted ${m.accepted}/${m.cases}, $${m.cost_per_accepted_output_usd ?? "n/a"} per accepted`);
