// Parse recorded blind-judge verdicts against key.json.
// Handles both OpenAI chat text verdicts and clef typed answers.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { judgeDir, requestFingerprint, parseVerdict } from "./lib.mjs";

export { parseVerdict };

const here = path.dirname(fileURLToPath(import.meta.url));
const slug = (m) => m.replace(/[@/.]/g, "-").replace(/^-/, "");

export function parseVerdict(raw) {
  const out = { best: null, fidelity: {}, usable: {}, raw };
  let j = null;
  try {
    j = JSON.parse(raw);
  } catch {}
  if (j && j.answers) {
    out.best = j.answers.best?.choice ?? null;
    for (const [k, v] of Object.entries(j.answers)) {
      if (k.startsWith("fidelity_")) out.fidelity[k.slice(9)] = v.score;
    }
    return out;
  }
  const text = j?.choices?.[0]?.message?.content ?? raw;
  const best = text.match(/BEST:\s*([A-D]|TIE)/i);
  if (best) out.best = best[1].toUpperCase();
  for (const m of text.matchAll(/([A-D]):\s*fidelity=([0-9.]+)/g)) out.fidelity[m[1]] = Number(m[2]);
  for (const m of text.matchAll(/([A-D]):\s*usable=([01])/g)) out.usable[m[1]] = Number(m[2]);
  return out;
}

// A verdict is only evidence if its stored fingerprint matches the request
// body and mapping currently on disk, and the parsed body actually supports a
// decision. Mismatches are `stale`; unusable bodies are `invalid`.
export function loadVerdictEvidence(dir = judgeDir(here)) {
  const key = JSON.parse(fs.readFileSync(path.join(dir, "key.json"), "utf8"));
  const rows = [];
  const stale = [];
  const invalid = [];
  for (const p of key.packets) {
    const f = path.join(dir, "verdicts", `${p.case.toLowerCase()}-${slug(p.judge)}.raw.txt`);
    if (!fs.existsSync(f)) continue;
    const makers = p.mapping.map((m) => m.maker);
    const base = p.packet.replace(/^packets\//, "").replace(/\.packet\.json$/, "");
    const bodyPath = path.join(dir, "packets", `${base}.json`);
    const fpPath = path.join(dir, "verdicts", `${p.case.toLowerCase()}-${slug(p.judge)}.fingerprint.json`);
    let fresh = false;
    try {
      const body = JSON.parse(fs.readFileSync(bodyPath, "utf8"));
      const stored = JSON.parse(fs.readFileSync(fpPath, "utf8"));
      fresh = stored.fingerprint === requestFingerprint(body, p.mapping);
    } catch {
      fresh = false;
    }
    if (!fresh) {
      stale.push({ case: p.case, judge: p.judge, makers });
      continue;
    }
    const raw = fs.readFileSync(f, "utf8");
    const parsed = parseVerdict(raw);
    const labels = new Set(p.mapping.map((m) => m.label));
    const winnerOk = parsed.best === "TIE" || (parsed.best != null && labels.has(parsed.best));
    // Legacy per-field verdicts carry `fidelity=` without per-label keys; they
    // are usable only when they also resolve a winner.
    const hasFidelity = Object.keys(parsed.fidelity).length > 0 || /fidelity=/i.test(raw);
    if (!winnerOk || !hasFidelity) {
      invalid.push({ case: p.case, judge: p.judge, makers, reason: !winnerOk ? "no_winner" : "no_fidelity" });
      continue;
    }
    const fidelity = {};
    for (const [label, maker] of p.mapping.map((m) => [m.label, m.maker])) {
      if (parsed.fidelity[label] != null) fidelity[maker] = parsed.fidelity[label];
    }
    const bestMaker = p.mapping.find((m) => m.label === parsed.best)?.maker ?? (parsed.best === "TIE" ? "TIE" : null);
    rows.push({ case: p.case, judge: p.judge, best_label: parsed.best, best_maker: bestMaker, fidelity, mapping: p.mapping });
  }
  return { rows, stale, invalid };
}

export function loadVerdicts(dir = judgeDir(here)) {
  return loadVerdictEvidence(dir).rows;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const short = (m) => m.replace("@cf/", "").replace("zai-org/", "").replace("deepseek-ai/", "").replace("cloudflare/", "");
  for (const r of loadVerdicts()) {
    console.log(r.case, short(r.judge), "best", r.best_label, "=", short(r.best_maker ?? "?"), "fid", JSON.stringify(Object.fromEntries(Object.entries(r.fidelity).map(([k, v]) => [short(k), v]))));
  }
}
