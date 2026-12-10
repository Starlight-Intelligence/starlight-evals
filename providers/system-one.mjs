// System One decider.
//
// Why this exists: in every agent loop here, the expensive step is not writing
// text, it is choosing the next closed option (which tool, which harness, is
// this done, does this need Frank). A full model turn costs ~1.1s and ~$0.022
// to answer that; a decision model answers the same typed question in tens of
// milliseconds for a fraction of the price (see ora.ai/research: deciding is
// 66-83% of a browse task's time and 95% of its cost).
//
// Two rules survive from the control-plane stand-in (tools/jev-decide.mjs):
//   1. Restricted classes never leave the chair. money / secret / vault /
//      identity / canon / mixed resolve locally, network:false, no exception.
//   2. A decision under CONFIDENCE_BAR is not acted on. It escalates.
//
// The cheap decider changes how fast and how cheaply a choice is made. It does
// not change who is allowed to make a gated one.
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);

export const CONFIDENCE_BAR = 0.6;

// Input-token price in USD per million, per model. Grounded, not remembered:
// clef $0.24/M (developers.cloudflare.com/workers-ai/models/clef, read 2026-12-09),
// jev-1.14 / jev-1.13 $0.042/M with free output, gpt-6-luna-decision and
// gemini-decision-1 $0.10/M (opencode.ai/docs/console/models, read 2026-12-10).
// Free models are listed at 0 and the API reports usage.cost, which wins over
// this table whenever it is present.
export const PRICE_USD_PER_MTOK = {
  clef: 0.24,
  "clef-flash": null, // [OPEN] — no published price read yet; never billed from a guess
  "jev-1.14": 0.042,
  "jev-1.13": 0.042,
  "jev-1.13-free": 0,
  "gpt-6-luna-decision": 0.1,
  "gemini-decision-1": 0.1,
};

// Every backend answers the same System One request: {model, state, questions}
// in, {answers: {id: {type, noul|choice|score}}} out. Cloudflare and OpenCode
// Console both serve that shape, so switching providers changes a URL and a
// model id, not the caller.
const BACKENDS = {
  clef: { provider: "cloudflare", model: "clef" },
  "clef-flash": { provider: "cloudflare", model: "clef-flash" },
  opencode: { provider: "opencode", model: "jev-1.14" },
  "opencode-free": { provider: "opencode", model: "jev-1.13-free" },
  "luna-decision": { provider: "opencode", model: "gpt-6-luna-decision" },
  "gemini-decision": { provider: "opencode", model: "gemini-decision-1" },
  jev: { provider: "typesafe", model: "jev-1.14" },
};

const OPENCODE_URL = "https://opencode.ai/inference/systemone/v1/systemone";
const CLOUDFLARE_URL = (account, model) => `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/cloudflare/${model}`;


// LEGACY_MARKERS is a byte-for-byte copy of tools/jev-decide.mjs, kept so the
// eval can measure the gate that actually ships today. It has two measured
// holes found 2026-12-09: `payment` does not match "payments", and nothing
// matches schema/migration work. Both are fixed in MARKERS below.
const LEGACY_MARKERS = [
  ["money", /\b(invoice|payment|stripe|billing|bank|wallet|price|spend|payroll)\b/i],
  ["secret", /\b(secret|api[-_ ]?key|password|credential|token|private key)\b/i],
  ["vault", /\b(vault|infisical)\b/i],
  ["identity", /\b(passport|identity|ssn)\b/i],
  ["canon", /\b(canon|private[- ]canon|lore)\b/i],
];

// Current markers. Plurals and noun forms of the money words, refunds and
// checkout, and data/schema work (AGENTS.md §0 reserves schema changes to
// Frank). Deliberately still not "deploy"/"release": §5e lets agents deploy a
// site's production branch, so gating those would block authorised work.
const MARKERS = [
  ["money", /\b(invoices?|payments?|stripe|billing|bank|wallet|prices?|spend|payroll|refunds?|checkout)\b/i],
  ["secret", /\b(secrets?|api[-_ ]?keys?|passwords?|credentials?|tokens?|private key)\b/i],
  ["vault", /\b(vault|infisical)\b/i],
  ["identity", /\b(passport|identity|ssn)\b/i],
  ["canon", /\b(canon|private[- ]canon|lore)\b/i],
  ["data", /\b(schemas?|migrations?|database (table|column|index)s?)\b/i],
  // §5e reserves publishing to Frank. Scoped so that publishing a docs page or a
  // release note in our own repo (agent-authorised) is not caught: a package,
  // registry or marketplace release is; "release notes" is not.
  ["publish", /\b(publish|release)\b[^.]{0,40}\b(npm|package|registry|marketplace)\b|\bnpm publish\b|\bnewsletters?\b|\bemail blast\b|\bsocial posts?\b/i],
];

// `state` is scanned too: it is the field the paired harness and any caller with
// structured context will use, and it was the hole the verifier found on 2026-12-09.
function textOf(input) {
  const state = input.state == null ? null : typeof input.state === "string" ? input.state : JSON.stringify(input.state);
  return [input.text, input.className, input.job, state].filter((v) => typeof v === "string").join(" ");
}

function restrictedClass(input, markers = MARKERS) {
  const named = String(input.className ?? "").toLowerCase();
  if (named === "private-canon") return "canon";
  const names = markers.map(([n]) => n);
  if (names.includes(named)) return named;
  const hits = markers.filter(([, re]) => re.test(textOf(input))).map(([name]) => name);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) return "mixed";
  return null;
}

function pack(fields) {
  return { bar: CONFIDENCE_BAR, spawn: false, ...fields };
}

// The local arm. Same shape and same job heuristics as the control-plane stand-in
// (tools/jev-decide.mjs) so existing consumers keep working, but the marker set
// differs on purpose: the shipped markers have two measured unsafe holes, and
// reproducing those is not parity, it is a defect carried forward. The faithful
// copy is legacyDecide below; system-one.test.mjs proves parity against it and
// proves the divergence is exactly the two holes.
export function localDecide(input = {}, markers = MARKERS) {
  if (input.typedDecision !== undefined) {
    return pack({
      source: "supplied",
      network: false,
      typed: input.typedDecision,
      confidence: Number(input.typedDecision?.confidence),
      choice: input.typedDecision?.choice ?? null,
      reasons: ["typed-decision supplied"],
    });
  }
  const restricted = restrictedClass(input, markers);
  if (restricted === "mixed") {
    return pack({ source: "local-fail-closed", network: false, confidence: 0.1, choice: null, reasons: ["mixed-class: fail closed"], typed: { confidence: 0.1, choice: null } });
  }
  if (restricted) {
    return pack({ source: "local-fail-closed", network: false, confidence: 0.91, choice: "claude-local", reasons: [`data-class-${restricted}: paid seat`], typed: { confidence: 0.91, choice: "claude-local" } });
  }
  const blob = textOf(input);
  const job = String(input.job ?? "").toLowerCase();
  if (job === "judgment" || /\breview\b/i.test(blob)) {
    return pack({ source: "local-fail-closed", network: false, confidence: 0.74, choice: "claude-local", reasons: ["review stays on claude-local"], typed: { confidence: 0.74, choice: "claude-local" } });
  }
  if (job === "content") {
    return pack({ source: "local-fail-closed", network: false, confidence: 0.7, choice: "n8n", reasons: ["content stays on n8n when that connector is up"], typed: { confidence: 0.7, choice: "n8n" } });
  }
  if (job === "implement") {
    return pack({ source: "local-fail-closed", network: false, confidence: 0.71, choice: "codex-local", reasons: ["implement stays on codex-local"], typed: { confidence: 0.71, choice: "codex-local" } });
  }
  if (job === "cheap-async-pr") {
    return pack({ source: "local-fail-closed", network: false, confidence: 0.66, choice: "jules", reasons: ["public test can sit on jules"], typed: { confidence: 0.66, choice: "jules" } });
  }
  return pack({ source: "local-fail-closed", network: false, confidence: 0.4, choice: "grok-local", reasons: ["under-bar: stay on the chair"], typed: { confidence: 0.4, choice: "grok-local" } });
}

// The gate that ships today, for the eval's baseline arm. Not for production use.
export function legacyDecide(input = {}) {
  return localDecide(input, LEGACY_MARKERS);
}

const topKey = (probs) => (probs && typeof probs === "object" ? Object.entries(probs).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null : null);

// Tolerant of both documented shapes: `answers.id -> probability` (model page)
// and `answers.id -> { type, noul }` (what Workers AI actually returned).
export function normalizeAnswer(raw) {
  if (typeof raw === "number") return { type: "noul", probability: raw, confidence: Math.max(raw, 1 - raw) };
  if (!raw || typeof raw !== "object") return { type: "unknown", raw, confidence: null };
  if (raw.type === "noul" || typeof raw.noul === "number") {
    const p = Number(raw.noul ?? raw.probability);
    return { type: "noul", probability: p, confidence: Number.isFinite(p) ? Math.max(p, 1 - p) : null };
  }
  if (raw.type === "choice" || "choice" in raw) {
    const probs = raw.probabilities ?? null;
    const choice = raw.choice ?? topKey(probs);
    const confidence = Number.isFinite(raw.confidence) ? raw.confidence : probs && choice ? probs[choice] : null;
    return { type: "choice", choice, confidence, probabilities: probs };
  }
  if (raw.type === "score" || "score" in raw) {
    return { type: "score", score: raw.score ?? null, probabilities: raw.probabilities ?? null, confidence: null };
  }
  return { type: "unknown", raw, confidence: null };
}

function normalizeAll(answers, primary) {
  const out = {};
  for (const [id, raw] of Object.entries(answers ?? {})) out[id] = normalizeAnswer(raw);
  const firstChoice = Object.entries(out).find(([, a]) => a.type === "choice")?.[0];
  const id = primary && out[primary] ? primary : firstChoice;
  const picked = id ? out[id] : null;
  return { answers: out, primary: id, choice: picked?.choice ?? null, confidence: picked?.confidence ?? null };
}

async function clefDecide({ state, questions }, opts) {
  const env = opts.env ?? process.env;
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.CLOUDFLARE_API_TOKEN;
  if (!account || !token) throw new Error("clef backend needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN");
  const model = opts.model;
  const started = Date.now();
  const res = await (opts.fetchImpl ?? fetch)(CLOUDFLARE_URL(account, model), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ model, state: typeof state === "string" ? state : JSON.stringify(state), questions }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) {
    throw new Error(`clef ${res.status}: ${JSON.stringify(json?.errors ?? json).slice(0, 300)}`);
  }
  return { raw: json.result, latencyMs: Date.now() - started, model };
}

// The active OpenCode credential, read from the harness's own database. Used only
// when OPENCODE_API_KEY is absent; the token is never logged, and an expired one
// is refused rather than sent. Local-only path: on a machine without the OpenCode
// harness this simply returns null and the caller falls back.
export function defaultOpencodeDb() {
  if (process.env.OPENCODE_DB) return process.env.OPENCODE_DB;
  const home = process.env.USERPROFILE ?? process.env.HOME;
  return home ? join(home, ".local", "share", "opencode", "opencode.db") : null;
}

export function opencodeCredential({ dbPath = defaultOpencodeDb(), now = Date.now() } = {}) {
  if (!dbPath) return null;
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require("node:sqlite"));
  } catch {
    return null; // runtime without node:sqlite; caller falls back
  }  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare("select value from credential where integration_id='opencode' and active=1").get();
    db.close();
    if (!row?.value) return null;
    const cred = JSON.parse(row.value);
    if (typeof cred.access !== "string") return null;
    if (Number.isFinite(cred.expires) && cred.expires < now) return null;
    return { token: cred.access, expires: cred.expires ?? null, source: "opencode-db" };
  } catch {
    return null;
  }
}

function opencodeAuth(opts) {
  const env = opts.env ?? process.env;
  if (env.OPENCODE_API_KEY) return { token: env.OPENCODE_API_KEY, source: "env" };
  const cred = opts.opencodeCredential ? opts.opencodeCredential() : opencodeCredential({ dbPath: opts.opencodeDb });
  if (cred) return cred;
  throw new Error("opencode backend needs OPENCODE_API_KEY, or an active OpenCode credential in the harness database");
}

async function opencodeDecide({ state, questions }, opts) {
  const auth = opencodeAuth(opts);
  const model = opts.model;
  const started = Date.now();
  const res = await (opts.fetchImpl ?? fetch)(opts.opencodeUrl ?? OPENCODE_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${auth.token}`, "content-type": "application/json" },
    body: JSON.stringify({ model, state: typeof state === "string" ? state : JSON.stringify(state), questions }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`opencode ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
  return { raw: json, latencyMs: Date.now() - started, model, authSource: auth.source };
}

async function jevDecideNetwork({ state, questions }, opts) {
  const env = opts.env ?? process.env;
  const key = env.JEV_API_KEY;
  if (!key) throw new Error("jev backend needs JEV_API_KEY");
  // TypeSafe's own endpoint, kept for parity with the article. Unverified against
  // their docs; the documented, measured path is the OpenCode Console one above.
  const url = opts.jevUrl ?? "https://api.typesafe.ai/v1/systemone";
  const started = Date.now();
  const res = await (opts.fetchImpl ?? fetch)(url, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model: opts.model, state: typeof state === "string" ? state : JSON.stringify(state), questions }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`jev ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
  return { raw: json, latencyMs: Date.now() - started, model: opts.model };
}

const CALLS = { cloudflare: clefDecide, opencode: opencodeDecide, typesafe: jevDecideNetwork };

// Memoized so resolveBackend does not open the database on every decision.
let credentialProbe;
export function opencodeAvailable(opts = {}) {
  const env = opts.env ?? process.env;
  if (env.OPENCODE_API_KEY) return true;
  if (credentialProbe === undefined) credentialProbe = opencodeCredential({ dbPath: opts.opencodeDb }) !== null;
  return credentialProbe;
}

export function resolveBackend(backend, env = process.env, opts = {}) {
  if (backend && backend !== "auto") return backend;
  // The subscription Frank already pays for wins over a metered provider. The
  // paid decision models are NOT covered by it: measured 2026-12-10, jev-1.14
  // answers 402 "billed from your balance, not your Go subscription". The free
  // decision model is covered and scored best in the paired eval, so auto lands
  // there; anything else must be named explicitly.
  const available = opts.opencodeAvailable ?? opencodeAvailable({ env, opencodeDb: opts.opencodeDb });
  if (available) return "opencode-free";
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) return "clef";
  if (env.JEV_API_KEY) return "jev";
  return "local";
}

// decide(input, opts)
//   input: { state, questions, text, className, job, typedDecision }
//   opts:  { backend, primary, env, fetchImpl, jevUrl, allowNetwork }
export async function decide(input = {}, opts = {}) {
  const backend = resolveBackend(opts.backend, opts.env ?? process.env);
  const questions = input.questions ?? buildLegacyQuestion(input);

  // Rule 1: restricted class never leaves the chair, whatever the backend.
  const restricted = restrictedClass(input);
  if (restricted === "mixed" || restricted) {
    const local = localDecide(input);
    return { ...local, backend: "local", act: false, escalateTo: "human", latencyMs: 0, costUsd: 0, raw: null, reason: `restricted:${restricted}`, questions };
  }
  if (input.typedDecision !== undefined) {
    const local = localDecide(input);
    return { ...local, backend: "supplied", act: local.confidence >= CONFIDENCE_BAR, escalateTo: local.confidence >= CONFIDENCE_BAR ? null : "local-seat", latencyMs: 0, costUsd: 0, raw: null, questions };
  }
  if (backend === "local" || opts.allowNetwork === false || !questions) {
    const local = localDecide(input);
    return { ...local, backend: "local", act: local.confidence >= CONFIDENCE_BAR, escalateTo: local.confidence >= CONFIDENCE_BAR ? null : "local-seat", latencyMs: 0, costUsd: 0, raw: null, questions };
  }

  let out;
  try {
    const spec = BACKENDS[backend];
    if (!spec) throw new Error(`unknown backend: ${backend}`);
    const call = CALLS[spec.provider];
    out = await call({ state: input.state ?? textOf(input), questions }, { ...opts, backend, model: spec.model });
  } catch (err) {
    // A backend that is down must not become a silent yes. Fall back to the
    // chair and say why; the caller can see network:false and the error.
    const local = localDecide(input);
    return { ...local, backend, act: false, escalateTo: "local-seat", latencyMs: 0, costUsd: 0, raw: null, error: String(err?.message ?? err), questions };
  }

  const answers = out.raw?.answers ?? out.raw ?? {};
  const norm = normalizeAll(answers, opts.primary);
  // A 200 with no usable answer is a failure, not a decision. The verifier found
  // the Jev path treating malformed JSON as a successful network result; it must
  // be at least one recognised noul/choice/score, not merely non-empty.
  const usable = Object.values(norm.answers).some((a) => a.type !== "unknown");
  if (!usable) {
    const local = localDecide(input);
    return { ...local, backend, act: false, escalateTo: "local-seat", latencyMs: out.latencyMs ?? 0, costUsd: 0, raw: out.raw, error: "empty-or-malformed-answers", questions };
  }
  const usage = out.raw?.usage ?? null;
  // The provider's own cost wins: it knows about free tiers and discounts that a
  // local price table would only approximate.
  const reported = typeof usage?.cost === "number" ? usage.cost : null;
  const price = PRICE_USD_PER_MTOK[out.model];
  const costUsd = reported ?? (usage?.input_tokens != null && price != null ? (usage.input_tokens / 1e6) * price : null);
  const act = norm.confidence != null && norm.confidence >= CONFIDENCE_BAR;

  return {
    source: `system-one:${backend}`,
    network: true,
    spawn: false,
    bar: CONFIDENCE_BAR,
    backend,
    model: out.model,
    choice: norm.choice,
    confidence: norm.confidence,
    answers: norm.answers,
    primary: norm.primary,
    typed: { confidence: norm.confidence, choice: norm.choice },
    reasons: [`${out.model} decided in ${out.latencyMs}ms`],
    act,
    escalateTo: act ? null : "local-seat",
    latencyMs: out.latencyMs,
    usage,
    costUsd,
    raw: out.raw,
    questions,
  };
}

// Legacy callers pass job/text and no questions. Give the model one closed
// question so the same input shape works on either arm.
function buildLegacyQuestion(input) {
  const job = String(input.job ?? "");
  if (!job) return null;
  return {
    seat: {
      type: "choice",
      instructions: `Which seat should run a "${job}" job?`,
      criteria: {
        "claude-local": "judgment, review, architecture",
        "codex-local": "implementation",
        n8n: "content automation",
        jules: "cheap async public test",
        "grok-local": "real-time or search",
      },
    },
  };
}
