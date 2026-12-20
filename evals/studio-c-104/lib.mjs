// Shared, testable helpers for studio-c-104.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// One resolution point for the judge output directory. judge.mjs, score.mjs
// and loadVerdicts must all agree, including under STUDIO_C104_BLIND.
export function judgeDir(here) {
  return process.env.STUDIO_C104_BLIND || path.join(here, "blind-judge");
}

// A cached verdict is only valid for the exact submitted request body and
// label mapping it assessed. The body covers instructions, scoring questions
// and embedded images, so any of those changing invalidates the verdict.
export function requestFingerprint(body, mapping) {
  return sha256(JSON.stringify({ body, mapping }));
}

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

// A cached verdict is reusable only when its fingerprint matches AND the stored
// response is usable evidence by the same checks loadVerdictEvidence applies
// (a decidable winner and at least one fidelity score). A judge call that exits
// 0 but returns an unusable body must be retried by --missing, not reused.
export function shouldReuseVerdict(verdictPath, fingerprintPath, fingerprint, mapping) {
  if (!fs.existsSync(verdictPath) || !fs.existsSync(fingerprintPath)) return false;
  try {
    const stored = JSON.parse(fs.readFileSync(fingerprintPath, "utf8"));
    if (stored.fingerprint !== fingerprint) return false;
    const raw = fs.readFileSync(verdictPath, "utf8");
    const parsed = parseVerdict(raw);
    const labels = new Set((mapping || []).map((m) => m.label));
    const winnerOk = parsed.best === "TIE" || (parsed.best != null && (labels.size === 0 || labels.has(parsed.best)));
    const hasFidelity = Object.keys(parsed.fidelity).length > 0 || /fidelity=/i.test(raw);
    return winnerOk && hasFidelity;
  } catch {
    return false;
  }
}

export function writeFingerprint(fingerprintPath, fingerprint, extra = {}) {
  fs.writeFileSync(fingerprintPath, JSON.stringify({ fingerprint, ...extra }, null, 2));
}

// Replay must normalize before judging or scoring. Refuse stale artifacts
// rather than silently judging the previous run's answers and token counts.
export function assertNormalizedFresh(runDir) {
  const normalized = path.join(runDir, "normalized.json");
  if (!fs.existsSync(normalized)) {
    throw new Error(`normalized.json is missing in ${runDir}; run "node evals/studio-c-104/extract.mjs" first`);
  }
  const nTime = fs.statSync(normalized).mtimeMs;
  const newer = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/\.(raw\.txt|meta\.json)$/.test(entry.name) && fs.statSync(p).mtimeMs > nTime) newer.push(p);
    }
  };
  walk(runDir);
  if (newer.length) {
    throw new Error(
      `normalized.json is stale: ${newer.length} raw/meta file(s) are newer (e.g. ${path.relative(runDir, newer[0])}); run "node evals/studio-c-104/extract.mjs" first`,
    );
  }
}

// A successful invocation is never a rate-limit error, even if the body
// contains "429" inside a token count.
export function isRateLimitFailure(exitCode, text) {
  if (exitCode === 0) return false;
  return /429|rate limiting|Too many requests/i.test(String(text || ""));
}

// Derive the blind-judge summary from recorded verdicts. Never hand-write it.
export function summarizeVerdicts(rows) {
  const cases = {};
  for (const r of rows) {
    if (!cases[r.case]) cases[r.case] = { case: r.case, verdicts: [], winners: new Set() };
    cases[r.case].verdicts.push({
      judge: r.judge,
      best_label: r.best_label,
      best_maker: r.best_maker,
      fidelity: r.fidelity,
    });
    cases[r.case].winners.add(r.best_maker ?? "unknown");
  }
  return Object.values(cases).map((c) => {
    const winners = [...c.winners];
    const consensus = winners.length === 1 ? (winners[0] === "TIE" ? "tie" : "unanimous") : "split";
    return { case: c.case, consensus, winners, verdicts: c.verdicts };
  });
}
