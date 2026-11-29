// Sequential Workers AI runner for studio-c-104.
// One request at a time, honors 429 per-minute limits with backoff, records
// verbatim stdout/stderr/exit code/elapsed per call.
// Usage: node evals/studio-c-104/run.mjs [--only C1,C5] [--model glm]
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const jobs = JSON.parse(fs.readFileSync(path.join(here, "jobs.json"), "utf8"));
const argv = process.argv.slice(2);
const only = (argv.includes("--only") ? argv[argv.indexOf("--only") + 1] : "").split(",").filter(Boolean);
const modelFilter = argv.includes("--model") ? argv[argv.indexOf("--model") + 1] : "";

const slug = (m) => m.replace(/[@/.]/g, "-").replace(/^-/, "");
const runDir = path.join(here, "runs", "2026-11-29");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const selected = jobs.filter(
  (j) => (!only.length || only.includes(j.case)) && (!modelFilter || slug(j.model).includes(modelFilter)),
);

async function runOne(job) {
  const dir = path.join(runDir, slug(job.model));
  fs.mkdirSync(dir, { recursive: true });
  const base = job.case.toLowerCase();
  const bodyPath = path.join(here, job.file);
  let attempt = 0;
  const maxAttempts = 6;
  while (attempt < maxAttempts) {
    attempt++;
    const started = Date.now();
    const res = spawnSync("cf", ["ai", "run", job.model, "--body", `@${bodyPath}`], {
      cwd: root,
      encoding: "utf8",
      shell: true,
      maxBuffer: 64 * 1024 * 1024,
      timeout: 180000,
    });
    const elapsed = Date.now() - started;
    const stdout = res.stdout || "";
    const stderr = res.stderr || "";
    const code = res.status;
    const combined = stdout + "\n" + stderr;
    const rateLimited = /429|rate limiting|Too Many Requests/i.test(combined);

    const meta = {
      case: job.case,
      model: job.model,
      request_file: job.file,
      attempt,
      exit_code: code,
      elapsed_ms: elapsed,
      ran_at: new Date().toISOString(),
      rate_limited: rateLimited,
    };
    fs.writeFileSync(path.join(dir, `${base}.meta.json`), JSON.stringify(meta, null, 2));

    if (code === 0 && !rateLimited) {
      fs.writeFileSync(path.join(dir, `${base}.raw.txt`), stdout);
      fs.writeFileSync(path.join(dir, `${base}.stderr.txt`), stderr);
      return { job, ok: true, elapsed, attempt };
    }
    fs.writeFileSync(path.join(dir, `${base}.attempt${attempt}.err.txt`), combined);
    if (rateLimited && attempt < maxAttempts) {
      const wait = 65000;
      console.log(`  [429] ${job.case} ${slug(job.model)} attempt ${attempt}; waiting ${wait / 1000}s`);
      await sleep(wait);
      continue;
    }
    return { job, ok: false, elapsed, attempt, code, error: combined.slice(-600) };
  }
}

const results = [];
for (const job of selected) {
  console.log(`RUN ${job.case} ${job.model}`);
  const r = await runOne(job);
  console.log(`  -> ${r.ok ? "ok" : "FAIL"} ${r.elapsed}ms attempt=${r.attempt}`);
  results.push(r);
  // gentle spacing between distinct calls
  if (selected.indexOf(job) < selected.length - 1) await sleep(32000);
}
fs.writeFileSync(path.join(here, "runs", "2026-11-29", "run-log.json"), JSON.stringify(results, null, 2));
console.log(`done: ${results.filter((r) => r.ok).length}/${results.length} ok`);
