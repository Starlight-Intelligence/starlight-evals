// Guards for the three review findings on studio-c-104.
//  1. score.mjs must not award recorded scores when there is no artifact.
//  2. extract.mjs must bind a raw body to the latest invocation's status.
//  3. run.mjs must answer --help and reject unknown flags before any side effect.
// Runs as: node --test evals/studio-c-104/guards.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
