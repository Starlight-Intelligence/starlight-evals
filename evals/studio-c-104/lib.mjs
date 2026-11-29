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

export function shouldReuseVerdict(verdictPath, fingerprintPath, fingerprint) {
  if (!fs.existsSync(verdictPath) || !fs.existsSync(fingerprintPath)) return false;
  try {
    const stored = JSON.parse(fs.readFileSync(fingerprintPath, "utf8"));
    return stored.fingerprint === fingerprint;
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
