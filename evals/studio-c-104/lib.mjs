// Shared, testable helpers for studio-c-104.
import { createHash } from "node:crypto";
import fs from "node:fs";

export const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// A cached verdict is only valid for the exact packet and label mapping it
// assessed. Any change to the answer set or shuffle invalidates it.
export function packetFingerprint(packet, mapping) {
  return sha256(JSON.stringify({ packet, mapping }));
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
