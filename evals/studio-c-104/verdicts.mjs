// Parse recorded blind-judge verdicts against key.json.
// Handles both OpenAI chat text verdicts and clef typed answers.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { judgeDir } from "./lib.mjs";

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

export function loadVerdicts(dir = judgeDir(here)) {
  const key = JSON.parse(fs.readFileSync(path.join(dir, "key.json"), "utf8"));
  const rows = [];
  for (const p of key.packets) {
    const f = path.join(dir, "verdicts", `${p.case.toLowerCase()}-${slug(p.judge)}.raw.txt`);
    if (!fs.existsSync(f)) continue;
    const parsed = parseVerdict(fs.readFileSync(f, "utf8"));
    const fidelity = {};
    for (const [label, maker] of p.mapping.map((m) => [m.label, m.maker])) {
      if (parsed.fidelity[label] != null) fidelity[maker] = parsed.fidelity[label];
    }
    const bestMaker = p.mapping.find((m) => m.label === parsed.best)?.maker ?? (parsed.best === "TIE" ? "TIE" : null);
    rows.push({ case: p.case, judge: p.judge, best_label: parsed.best, best_maker: bestMaker, fidelity, mapping: p.mapping });
  }
  return rows;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const short = (m) => m.replace("@cf/", "").replace("zai-org/", "").replace("deepseek-ai/", "").replace("cloudflare/", "");
  for (const r of loadVerdicts()) {
    console.log(r.case, short(r.judge), "best", r.best_label, "=", short(r.best_maker ?? "?"), "fid", JSON.stringify(Object.fromEntries(Object.entries(r.fidelity).map(([k, v]) => [short(k), v]))));
  }
}
