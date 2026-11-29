// Normalize raw runs into one JSON with text, tokens, elapsed, list-price estimate.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const runDir = path.join(here, "runs", "2026-11-29");
const jobs = JSON.parse(fs.readFileSync(path.join(here, "jobs.json"), "utf8"));
const slug = (m) => m.replace(/[@/.]/g, "-").replace(/^-/, "");

const PRICE = {
  "@cf/zai-org/glm-5.3": { in: 1.4, out: 4.4 },
  "@cf/deepseek-ai/deepseek-v4.1-flash-1017": { in: 0.3, out: 1.2 },
  "@cf/cloudflare/clef-flash": { in: 0.038, out: 0.038 },
};

const rows = [];
for (const job of jobs) {
  const dir = path.join(runDir, slug(job.model));
  const base = job.case.toLowerCase();
  const rawPath = path.join(dir, `${base}.raw.txt`);
  const metaPath = path.join(dir, `${base}.meta.json`);
  const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, "utf8")) : {};
  const row = {
    case: job.case,
    model: job.model,
    status: "missing",
    text: null,
    answers: null,
    tokens_in: null,
    tokens_out: null,
    elapsed_ms: meta.elapsed_ms ?? null,
    attempts: meta.attempt ?? null,
    exit_code: meta.exit_code ?? null,
    error: null,
  };
  if (fs.existsSync(rawPath)) {
    const raw = fs.readFileSync(rawPath, "utf8");
    try {
      const j = JSON.parse(raw);
      if (j.choices) {
        row.text = j.choices[0]?.message?.content ?? "";
        row.tokens_in = j.usage?.prompt_tokens ?? null;
        row.tokens_out = j.usage?.completion_tokens ?? null;
        row.neurons = j.usage?.neurons ?? null;
        row.status = "ok";
      } else if (j.answers) {
        row.answers = j.answers;
        row.text = JSON.stringify(j.answers);
        row.tokens_in = j.usage?.input_tokens ?? null;
        row.tokens_out = j.usage?.output_tokens ?? null;
        row.status = "ok";
      }
    } catch {
      row.status = "unparseable";
      row.text = raw.slice(0, 500);
    }
  } else {
    // find last attempt error
    const errs = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith(base + ".attempt")) : [];
    if (errs.length) {
      errs.sort();
      const last = errs[errs.length - 1];
      row.error = fs.readFileSync(path.join(dir, last), "utf8").slice(-900);
      row.status = "failed";
    }
  }
  const p = PRICE[job.model] || { in: 0, out: 0 };
  row.list_price_estimate_usd =
    row.tokens_in == null ? null : Number((((row.tokens_in * p.in) + (row.tokens_out || 0) * p.out) / 1e6).toFixed(8));
  rows.push(row);
}
fs.writeFileSync(path.join(runDir, "normalized.json"), JSON.stringify(rows, null, 2));
for (const r of rows) {
  console.log(`${r.case} ${slug(r.model).padEnd(42)} ${r.status.padEnd(8)} tok=${r.tokens_in}/${r.tokens_out} $${r.list_price_estimate_usd}`);
}
