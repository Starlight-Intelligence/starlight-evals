// Guards for the three review findings on studio-c-104.
//  1. score.mjs must not award recorded scores when there is no artifact.
//  2. extract.mjs must bind a raw body to the latest invocation's status.
//  3. run.mjs must answer --help and reject unknown flags before any side effect.
// Runs as: node --test evals/studio-c-104/guards.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { shouldReuseVerdict, writeFingerprint, isRateLimitFailure, summarizeVerdicts, requestFingerprint } from "./lib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const NODE = process.execPath;
const temp = () => mkdtempSync(join(tmpdir(), "studio-c104-"));

test("run.mjs --help exits 0 with usage and writes nothing", () => {
  const runs = temp();
  const r = spawnSync(NODE, [join(HERE, "run.mjs"), "--help"], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_RUNS: runs },
  });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Usage:/);
  assert.deepEqual(readdirSync(runs), []);
  rmSync(runs, { recursive: true, force: true });
});

test("run.mjs rejects an unknown flag with exit 2 and no side effects", () => {
  const runs = temp();
  const r = spawnSync(NODE, [join(HERE, "run.mjs"), "--dry-run"], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_RUNS: runs },
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown flag: --dry-run/);
  assert.deepEqual(readdirSync(runs), []);
  rmSync(runs, { recursive: true, force: true });
});

test("run.mjs rejects a value flag with no value", () => {
  const runs = temp();
  const r = spawnSync(NODE, [join(HERE, "run.mjs"), "--only"], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_RUNS: runs },
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--only requires a value/);
  rmSync(runs, { recursive: true, force: true });
});

test("extract.mjs treats a raw body as stale when the latest invocation failed", () => {
  const runs = temp();
  const dir = join(runs, "cf-test-model");
  mkdirSync(dir, { recursive: true });
  // a valid body left by an earlier success ...
  writeFileSync(join(dir, "c5.raw.txt"), JSON.stringify({ choices: [{ message: { content: "DEFECT: no" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }));
  // ... but the latest invocation exited nonzero
  writeFileSync(join(dir, "c5.meta.json"), JSON.stringify({ attempt: 2, exit_code: 1, elapsed_ms: 5 }));
  writeFileSync(join(dir, "c5.attempt2.err.txt"), "429 Too Many Requests");
  const jobs = join(runs, "jobs.json");
  writeFileSync(jobs, JSON.stringify([{ case: "C5", model: "@cf/test/model", file: "requests/x.json" }]));

  const r = spawnSync(NODE, [join(HERE, "extract.mjs")], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_RUNS: runs, STUDIO_C104_JOBS: jobs },
  });
  assert.equal(r.status, 0, r.stderr);
  const row = JSON.parse(readFileSync(join(runs, "normalized.json"), "utf8")).find((x) => x.case === "C5");
  assert.equal(row.status, "failed");
  assert.equal(row.text, null);
  rmSync(runs, { recursive: true, force: true });
});

test("extract.mjs still accepts a body whose latest invocation succeeded", () => {
  const runs = temp();
  const dir = join(runs, "cf-test-model");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "c7.raw.txt"), JSON.stringify({ choices: [{ message: { content: "DEFECT: no" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }));
  writeFileSync(join(dir, "c7.meta.json"), JSON.stringify({ attempt: 1, exit_code: 0, elapsed_ms: 5 }));
  const jobs = join(runs, "jobs.json");
  writeFileSync(jobs, JSON.stringify([{ case: "C7", model: "@cf/test/model", file: "requests/x.json" }]));

  const r = spawnSync(NODE, [join(HERE, "extract.mjs")], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_RUNS: runs, STUDIO_C104_JOBS: jobs },
  });
  assert.equal(r.status, 0, r.stderr);
  const row = JSON.parse(readFileSync(join(runs, "normalized.json"), "utf8")).find((x) => x.case === "C7");
  assert.equal(row.status, "ok");
  assert.equal(row.text, "DEFECT: no");
  rmSync(runs, { recursive: true, force: true });
});

test("score.mjs awards zero accepted when normalized input is empty", () => {
  const runs = temp();
  const out = temp();
  writeFileSync(join(runs, "normalized.json"), "[]");
  const r = spawnSync(NODE, [join(HERE, "score.mjs")], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_RUNS: runs, STUDIO_C104_OUT: out },
  });
  assert.equal(r.status, 0, r.stderr);
  const card = JSON.parse(readFileSync(join(out, "scorecard.json"), "utf8"));
  const inference = card.models.filter((m) => m.model !== "deterministic-baseline");
  for (const m of inference) {
    assert.equal(m.accepted, 0, `${m.short} must accept nothing without artifacts`);
    assert.equal(m.no_artifact, 6, `${m.short} must record six no_artifact rows`);
  }
  const rows = card.cases.filter((c) => c.model !== "deterministic-baseline");
  assert.equal(rows.length, 18);
  assert.ok(rows.every((c) => c.score_reason === "no_artifact" && c.usable_artifact === 0 && c.accepted === 0));
  rmSync(runs, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
});

test("cached verdict is reused only on a matching packet fingerprint", () => {
  const dir = temp();
  const verdict = join(dir, "c2.raw.txt");
  const fp = join(dir, "c2.fingerprint.json");
  writeFileSync(verdict, "BEST: A\nA: fidelity=4.0\nB: fidelity=3.0");
  writeFingerprint(fp, "old-packet-hash");
  assert.equal(shouldReuseVerdict(verdict, fp, "new-packet-hash"), false);
  assert.equal(shouldReuseVerdict(verdict, fp, "old-packet-hash"), true);
  rmSync(dir, { recursive: true, force: true });
});

test("an unusable cached verdict is retried even when its fingerprint matches", () => {
  const dir = temp();
  const verdict = join(dir, "c2.raw.txt");
  const fp = join(dir, "c2.fingerprint.json");
  writeFileSync(verdict, "{}");
  writeFingerprint(fp, "old-packet-hash");
  assert.equal(shouldReuseVerdict(verdict, fp, "old-packet-hash"), false);
  rmSync(dir, { recursive: true, force: true });
});

test("blind-judge summary is derived from verdicts and records a split", () => {
  // C2's two judges actually disagree: clef picks deepseek, deepseek picks baseline.
  const rows = [
    { case: "C2", judge: "clef-flash", best_label: "A", best_maker: "deepseek-v4.1-flash", fidelity: { "deepseek-v4.1-flash": 3.42, baseline: 3.1 } },
    { case: "C2", judge: "deepseek-v4.1-flash", best_label: "B", best_maker: "baseline", fidelity: { clef: 2, baseline: 5 } },
  ];
  const summary = summarizeVerdicts(rows);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].consensus, "split");
  assert.deepEqual(new Set(summary[0].winners), new Set(["deepseek-v4.1-flash", "baseline"]));
  // C7 is a unanimous tie, not a glm win.
  const tie = summarizeVerdicts([
    { case: "C7", judge: "deepseek-v4.1-flash", best_maker: "TIE", fidelity: {} },
    { case: "C7", judge: "glm-5.3", best_maker: "TIE", fidelity: {} },
  ]);
  assert.equal(tie[0].consensus, "tie");
});

test("a successful response containing 1429 tokens is not treated as a rate limit", () => {
  assert.equal(isRateLimitFailure(0, '{"usage":{"prompt_tokens":1429}}'), false);
  assert.equal(isRateLimitFailure(0, "429 tokens"), false);
  assert.equal(isRateLimitFailure(1, "[3021] rate limiting: inference request per min rate reached 429 Too Many Requests"), true);
  assert.equal(isRateLimitFailure(1, "some other failure"), false);
});

test("judge --build-only writes packets but never a verdict fingerprint", () => {
  const blind = temp();
  const r = spawnSync(NODE, [join(HERE, "judge.mjs"), "--build-only"], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_BLIND: blind },
  });
  assert.equal(r.status, 0, r.stderr);
  const verdicts = readdirSync(join(blind, "verdicts"));
  assert.ok(verdicts.every((f) => !f.endsWith(".fingerprint.json")), "packet build must not bind a verdict");
  assert.ok(readdirSync(join(blind, "packets")).length > 0);
  rmSync(blind, { recursive: true, force: true });
});

test("judge --build-only reads and writes packet bodies under the selected output dir", () => {
  const blind = temp();
  const r = spawnSync(NODE, [join(HERE, "judge.mjs"), "--build-only"], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_BLIND: blind },
  });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.ok(out.bodyPathExample.startsWith(blind), `body path must be under ${blind}, got ${out.bodyPathExample}`);
  assert.ok(readdirSync(join(blind, "packets")).some((f) => f.endsWith(".json")));
  rmSync(blind, { recursive: true, force: true });
});

test("judge and score refuse stale normalized artifacts", () => {
  const runs = temp();
  const blind = temp();
  const out = temp();
  const normalized = join(runs, "normalized.json");
  writeFileSync(normalized, "[]");
  const old = new Date(Date.now() - 60000);
  utimesSync(normalized, old, old);
  const modelDir = join(runs, "cf-test-model");
  mkdirSync(modelDir, { recursive: true });
  writeFileSync(join(modelDir, "c1.raw.txt"), "{}");
  writeFileSync(join(modelDir, "c1.meta.json"), "{}");

  const j = spawnSync(NODE, [join(HERE, "judge.mjs"), "--build-only"], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_RUNS: runs, STUDIO_C104_BLIND: blind },
  });
  assert.equal(j.status, 1);
  assert.match(j.stderr, /normalized\.json is stale/);
  assert.match(j.stderr, /extract\.mjs/);

  const s = spawnSync(NODE, [join(HERE, "score.mjs")], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_RUNS: runs, STUDIO_C104_OUT: out },
  });
  assert.equal(s.status, 1);
  assert.match(s.stderr, /normalized\.json is stale/);

  rmSync(runs, { recursive: true, force: true });
  rmSync(blind, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
});

test("score reads the judge directory selected by STUDIO_C104_BLIND", () => {
  const runs = temp();
  const blind = temp();
  const out = temp();
  writeFileSync(join(runs, "normalized.json"), "[]");
  const r = spawnSync(NODE, [join(HERE, "score.mjs")], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_RUNS: runs, STUDIO_C104_BLIND: blind, STUDIO_C104_OUT: out },
  });
  assert.equal(r.status, 0, r.stderr);
  const card = JSON.parse(readFileSync(join(out, "scorecard.json"), "utf8"));
  assert.deepEqual(card.blind_judging.cases, [], "must not read the committed blind-judge dir");
  const inference = card.cases.filter((c) => c.model !== "deterministic-baseline");
  assert.ok(inference.every((c) => c.score_reason === "no_verdict" || c.score_reason === "no_artifact"));
  rmSync(runs, { recursive: true, force: true });
  rmSync(blind, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
});

test("request fingerprint changes when the submitted body image array changes", () => {
  const mapping = [{ label: "A", maker: "model-x" }];
  const base = { model: "clef-flash", state: "s", questions: {}, images: ["data:image/jpeg;base64,AAA"] };
  const changed = { ...base, images: ["data:image/jpeg;base64,BBB"] };
  assert.notEqual(requestFingerprint(base, mapping), requestFingerprint(changed, mapping));
  assert.equal(requestFingerprint(base, mapping), requestFingerprint(structuredClone(base), mapping));
});

test("judge --help exits 0 and unknown flags exit 2 with no writes", () => {
  const blind = temp();
  const h = spawnSync(NODE, [join(HERE, "judge.mjs"), "--help"], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_BLIND: blind },
  });
  assert.equal(h.status, 0);
  assert.match(h.stdout, /Usage:/);
  assert.deepEqual(readdirSync(blind), []);

  const u = spawnSync(NODE, [join(HERE, "judge.mjs"), "--dry-run"], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_BLIND: blind },
  });
  assert.equal(u.status, 2);
  assert.match(u.stderr, /unknown flag: --dry-run/);
  assert.deepEqual(readdirSync(blind), []);
  rmSync(blind, { recursive: true, force: true });
});

test("a stale verdict grants no coverage and scores as stale_verdict", () => {
  const runs = temp();
  const blind = temp();
  const out = temp();
  mkdirSync(join(blind, "packets"), { recursive: true });
  mkdirSync(join(blind, "verdicts"), { recursive: true });
  const model = "@cf/zai-org/glm-5.3";
  const judge = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";
  const mapping = [{ label: "A", maker: model }, { label: "B", maker: "deterministic-baseline" }];
  writeFileSync(join(blind, "key.json"), JSON.stringify({ seed: 1, packets: [{ case: "C7", judge, packet: "packets/c7-judge-x.packet.json", mapping }] }));
  writeFileSync(join(blind, "packets", "c7-judge-x.packet.json"), JSON.stringify({ case_id: "C7" }));
  writeFileSync(join(blind, "packets", "c7-judge-x.json"), JSON.stringify({ messages: [{ role: "user", content: "current" }] }));
  writeFileSync(join(blind, "verdicts", "c7-cf-deepseek-ai-deepseek-v4-1-flash-1017.raw.txt"), "A: fidelity=5 usable=1\nB: fidelity=1 usable=0\nBEST: A");
  writeFileSync(join(blind, "verdicts", "c7-cf-deepseek-ai-deepseek-v4-1-flash-1017.fingerprint.json"), JSON.stringify({ fingerprint: "stale-hash" }));
  writeFileSync(join(runs, "normalized.json"), JSON.stringify([{ case: "C7", model, status: "ok", text: "DEFECT: no", tokens_in: 10, tokens_out: 1, elapsed_ms: 1, attempts: 1, list_price_estimate_usd: 0 }]));

  const r = spawnSync(NODE, [join(HERE, "score.mjs")], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_RUNS: runs, STUDIO_C104_BLIND: blind, STUDIO_C104_OUT: out },
  });
  assert.equal(r.status, 0, r.stderr);
  const card = JSON.parse(readFileSync(join(out, "scorecard.json"), "utf8"));
  const row = card.cases.find((c) => c.case === "C7" && c.model === model);
  assert.equal(row.score_reason, "stale_verdict");
  assert.equal(row.accepted, 0);
  assert.equal(row.usable_artifact, 0);
  assert.deepEqual(card.blind_judging.cases, []);
  rmSync(runs, { recursive: true, force: true });
  rmSync(blind, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
});

test("run.mjs writes its log under STUDIO_C104_RUNS and leaves the committed log untouched", () => {
  const runs = temp();
  const jobs = join(runs, "jobs.json");
  writeFileSync(jobs, "[]");
  const committed = join(HERE, "runs", "2026-11-29", "run-log.json");
  const before = readFileSync(committed, "utf8");
  const r = spawnSync(NODE, [join(HERE, "run.mjs")], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_RUNS: runs, STUDIO_C104_JOBS: jobs },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(runs, "run-log.json"), "utf8").trim(), "[]");
  assert.equal(readFileSync(committed, "utf8"), before);
  rmSync(runs, { recursive: true, force: true });
});

test("an empty verdict body with a valid fingerprint records invalid_verdict", () => {
  const runs = temp();
  const blind = temp();
  const out = temp();
  mkdirSync(join(blind, "packets"), { recursive: true });
  mkdirSync(join(blind, "verdicts"), { recursive: true });
  const model = "@cf/zai-org/glm-5.3";
  const judge = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";
  const mapping = [{ label: "A", maker: model }, { label: "B", maker: "deterministic-baseline" }];
  const body = { messages: [{ role: "user", content: "current" }] };
  writeFileSync(join(blind, "key.json"), JSON.stringify({ seed: 1, packets: [{ case: "C7", judge, packet: "packets/c7-judge-x.packet.json", mapping }] }));
  writeFileSync(join(blind, "packets", "c7-judge-x.packet.json"), JSON.stringify({ case_id: "C7" }));
  writeFileSync(join(blind, "packets", "c7-judge-x.json"), JSON.stringify(body));
  writeFileSync(join(blind, "verdicts", "c7-cf-deepseek-ai-deepseek-v4-1-flash-1017.raw.txt"), "{}");
  writeFileSync(
    join(blind, "verdicts", "c7-cf-deepseek-ai-deepseek-v4-1-flash-1017.fingerprint.json"),
    JSON.stringify({ fingerprint: requestFingerprint(body, mapping) }),
  );
  writeFileSync(join(runs, "normalized.json"), JSON.stringify([{ case: "C7", model, status: "ok", text: "DEFECT: no", tokens_in: 10, tokens_out: 1, elapsed_ms: 1, attempts: 1, list_price_estimate_usd: 0 }]));

  const r = spawnSync(NODE, [join(HERE, "score.mjs")], {
    encoding: "utf8",
    env: { ...process.env, STUDIO_C104_RUNS: runs, STUDIO_C104_BLIND: blind, STUDIO_C104_OUT: out },
  });
  assert.equal(r.status, 0, r.stderr);
  const card = JSON.parse(readFileSync(join(out, "scorecard.json"), "utf8"));
  const row = card.cases.find((c) => c.case === "C7" && c.model === model);
  assert.equal(row.score_reason, "invalid_verdict");
  assert.equal(row.accepted, 0);
  assert.equal(row.usable_artifact, 0);
  assert.deepEqual(card.blind_judging.cases, []);
  rmSync(runs, { recursive: true, force: true });
  rmSync(blind, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
});
