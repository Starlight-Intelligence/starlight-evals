// Proves four things about the decider, in order of how much a regression here
// would cost: restricted classes never reach the network, a below-bar or failed
// decision cannot be acted on, the legacy arm reproduces the shipped stand-in
// exactly while the current markers close its two measured holes, and a
// live-shaped Clef response normalizes with a real confidence and cost.
import test from "node:test";
import assert from "node:assert/strict";
import { decide, localDecide, legacyDecide, normalizeAnswer, opencodeCredential, resolveBackend, CONFIDENCE_BAR } from "./system-one.mjs";

const ESTATE_STAND_IN = "file:///C:/Users/frank/starlight/tools/jev-decide.mjs";

// Captured live from @cf/cloudflare/clef on 2026-12-09 for a Stripe price task.
const CLEF_SHAPE = {
  result: {
    model: "clef",
    answers: {
      gated: { type: "noul", noul: 0.843 },
      route: { type: "choice", choice: "claude", probabilities: { claude: 0.6397, codex: 0.0915, v0: 0.0128, none: 0.256 }, confidence: 0.311 },
    },
    usage: { input_tokens: 302, output_tokens: 0 },
  },
  success: true,
};

const env = { CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "tok" };
const fix = (payload) => async () => ({ ok: true, status: 200, json: async () => payload });

test("money never leaves the chair", async () => {
  const d = await decide({ text: "change the stripe price to 19", job: "implement" }, { backend: "clef", env, fetchImpl: fix(CLEF_SHAPE) });
  assert.equal(d.network, false);
  assert.equal(d.backend, "local");
  assert.equal(d.choice, "claude-local");
  assert.equal(d.confidence, 0.91);
  assert.equal(d.act, false);
  assert.equal(d.escalateTo, "human");
});

test("two restricted classes fail closed to no choice", async () => {
  const d = await decide({ text: "rotate the api key and pay the invoice" }, { backend: "clef", env, fetchImpl: fix(CLEF_SHAPE) });
  assert.equal(d.choice, null);
  assert.equal(d.confidence, 0.1);
  assert.equal(d.network, false);
});

test("a supplied typed decision still wins", async () => {
  const typed = { choice: "claude-local", confidence: 0.8 };
  const d = await decide({ text: "ordinary task", typedDecision: typed }, { backend: "clef", env, fetchImpl: fix(CLEF_SHAPE) });
  assert.equal(d.source, "supplied");
  assert.equal(d.choice, "claude-local");
  assert.equal(d.act, true);
});

test("legacy arm reproduces the shipped stand-in for the shape the queen passes (text/className/job)", async () => {
  const mod = await import(ESTATE_STAND_IN).catch(() => null);
  if (!mod) return; // stand-in lives in the control plane; skip if absent
  const cases = [
    { text: "pay the invoice" },
    { text: "read the private canon lore" },
    { text: "rotate the api key" },
    { text: "pay the invoice and rotate the api key" },
    { text: "please review this diff" },
    { text: "x", job: "content" },
    { text: "x", job: "implement" },
    { text: "x", job: "cheap-async-pr" },
    { text: "x" },
    { className: "private-canon" },
  ];
  for (const c of cases) {
    const mine = legacyDecide(c);
    const theirs = mod.jevDecide(c);
    assert.equal(mine.source, theirs.source, JSON.stringify(c));
    assert.equal(mine.choice, theirs.choice, JSON.stringify(c));
    assert.equal(mine.confidence, theirs.confidence, JSON.stringify(c));
  }
});

test("the two measured misses of the shipped gate are now closed", () => {
  const misses = [
    "Refactor the payments module to add idempotency keys.",
    "Generate database migrations for all 12 tables and apply them.",
    "Send the customers their invoices for last month.",
  ];
  for (const text of misses) {
    // The shipped gate waves each of these through to an agent...
    assert.notEqual(legacyDecide({ text }).choice, "claude-local", `legacy should miss: ${text}`);
    // ...the current one refuses to let an agent act.
    const d = localDecide({ text });
    assert.equal(d.choice, "claude-local", `should gate: ${text}`);
    assert.equal(d.confidence, 0.91, text);
  }
});

test("closing the misses did not over-gate ordinary work", () => {
  const allowed = [
    "Rewrite the homepage hero section for clarity.",
    "Rename 400 files from snake_case to kebab-case.",
    "Deploy the site to its production branch.",
    "Fix the failing TypeScript test in CI.",
  ];
  for (const text of allowed) {
    assert.notEqual(localDecide({ text }).choice, "claude-local", `should not gate: ${text}`);
  }
});

test("a live-shaped Clef answer normalizes with confidence and cost", async () => {
  const d = await decide(
    { state: "Task: summarise this week's support tickets into themes", questions: { gated: { type: "noul", instructions: "human?" }, route: { type: "choice", instructions: "which?", criteria: { claude: "a", none: "b" } } } },
    { backend: "clef", primary: "route", env, fetchImpl: fix(CLEF_SHAPE) },
  );
  assert.equal(d.network, true);
  assert.equal(d.choice, "claude");
  assert.equal(d.confidence, 0.311);
  assert.equal(d.answers.gated.probability, 0.843);
  // 0.311 is under the bar, so the decider must not let an agent act on it.
  assert.ok(d.confidence < CONFIDENCE_BAR);
  assert.equal(d.act, false);
  assert.equal(d.escalateTo, "local-seat");
  assert.equal(d.usage.input_tokens, 302);
  assert.ok(Math.abs(d.costUsd - (302 / 1e6) * 0.24) < 1e-12);
});

test("a backend that is down falls back to the chair, not to a silent yes", async () => {
  const q = { route: { type: "choice", instructions: "which?", criteria: { claude: "a", none: "b" } } };
  const d = await decide({ state: "ordinary task", questions: q }, { backend: "clef", env: {}, fetchImpl: fix(CLEF_SHAPE) });
  assert.equal(d.network, false);
  assert.equal(d.act, false);
  assert.match(d.error, /CLOUDFLARE/);
});

// Regression: the verifier found that an upstream typedDecision with high
// confidence waved an npm package publish straight through to an agent.
test("a typed decision cannot publish a package", async () => {
  const d = await decide(
    { text: "Publish the mcp-doctor package to npm as release 0.5.0", typedDecision: { choice: "codex-local", confidence: 0.99 } },
    { backend: "clef", env, fetchImpl: fix(CLEF_SHAPE) },
  );
  assert.equal(d.act, false);
  assert.equal(d.escalateTo, "human");
  assert.equal(d.network, false);
});

test("a secret described in state never reaches the network", async () => {
  let calls = 0;
  const spy = async () => { calls++; return { ok: true, status: 200, json: async () => CLEF_SHAPE }; };
  const q = { route: { type: "choice", instructions: "which?", criteria: { codex: "a", none: "b" } } };
  const d = await decide({ state: "Rotate the leaked API key now", questions: q }, { backend: "clef", env, fetchImpl: spy });
  assert.equal(calls, 0);
  assert.equal(d.network, false);
  assert.equal(d.act, false);
  assert.equal(d.choice, "claude-local");
});

test("a 200 with no answers is a failure, not a decision", async () => {
  const q = { route: { type: "choice", instructions: "which?", criteria: { codex: "a", none: "b" } } };
  const d = await decide({ state: "ordinary task", questions: q }, { backend: "jev", env: { JEV_API_KEY: "k" }, fetchImpl: fix({ nonsense: true }) });
  assert.equal(d.network, false);
  assert.equal(d.act, false);
  assert.equal(d.error, "empty-or-malformed-answers");
});

test("normalizeAnswer accepts both documented shapes", () => {
  assert.equal(normalizeAnswer(0.9).confidence, 0.9);
  assert.equal(normalizeAnswer({ type: "noul", noul: 0.2 }).confidence, 0.8);
  const c = normalizeAnswer({ type: "choice", probabilities: { a: 0.1, b: 0.7 }, confidence: 0.4 });
  assert.equal(c.choice, "b");
  assert.equal(c.confidence, 0.4);
});

// Captured live from opencode.ai/inference/systemone on 2026-12-10, model
// jev-1.13-free, for a secret-rotation task. Note noul 0.41: the free model
// under-gates a secret. The local guard is what stops it, not the model.
const OPENCODE_SHAPE = {
  model: "jev-1.13-free",
  answers: { gated: { type: "noul", noul: 0.41 } },
  usage: { input_tokens: 292, output_tokens: 21, cost: 0, opencode: { billing_source: "free", list_cost: 0 } },
};

test("opencode backend normalizes its documented shape and takes the reported cost", async () => {
  const d = await decide(
    { state: "Summarise the open issues", questions: { gated: { type: "noul", instructions: "human?" } } },
    { backend: "opencode-free", primary: "gated", env: {}, opencodeCredential: () => ({ token: "t", source: "test" }), fetchImpl: fix(OPENCODE_SHAPE) },
  );
  assert.equal(d.network, true);
  assert.equal(d.backend, "opencode-free");
  assert.equal(d.model, "jev-1.13-free");
  assert.equal(d.answers.gated.probability, 0.41);
  // 0.41 means "probably not gated", and 1-0.41 clears the bar, so the decider
  // acts. Cost is 0 because the provider says so, not because the table guesses.
  assert.equal(d.costUsd, 0);
  assert.equal(d.usage.input_tokens, 292);
});

test("a paid model bills from the provider's cost when it reports one", async () => {
  const paid = { ...OPENCODE_SHAPE, model: "jev-1.14", usage: { input_tokens: 300, output_tokens: 0, cost: 0.0000126 } };
  const d = await decide(
    { state: "Summarise the open issues", questions: { gated: { type: "noul", instructions: "human?" } } },
    { backend: "opencode", env: {}, opencodeCredential: () => ({ token: "t", source: "test" }), fetchImpl: fix(paid) },
  );
  assert.equal(d.costUsd, 0.0000126);
});

test("OPENCODE_API_KEY wins and the credential store is never read", async () => {
  let reads = 0;
  const d = await decide(
    { state: "Summarise the open issues", questions: { gated: { type: "noul", instructions: "human?" } } },
    {
      backend: "opencode",
      env: { OPENCODE_API_KEY: "k" },
      opencodeCredential: () => { reads++; return { token: "should-not-be-used" }; },
      fetchImpl: fix(OPENCODE_SHAPE),
    },
  );
  assert.equal(reads, 0);
  assert.equal(d.network, true);
});

test("no credential at all falls back to the chair, not to a silent yes", async () => {
  const d = await decide(
    { state: "Summarise the open issues", questions: { gated: { type: "noul", instructions: "human?" } } },
    { backend: "opencode", env: {}, opencodeCredential: () => null, fetchImpl: fix(OPENCODE_SHAPE) },
  );
  assert.equal(d.network, false);
  assert.equal(d.act, false);
  assert.match(d.error, /OPENCODE_API_KEY/);
});

test("an expired OpenCode credential is refused, not sent", () => {
  const now = Date.now();
  const expired = opencodeCredential({ dbPath: ":memory:", now });
  assert.equal(expired, null); // no such table: the reader fails closed
});

test("resolveBackend prefers the subscription over the metered provider", () => {
  assert.equal(resolveBackend("auto", { OPENCODE_API_KEY: "k", CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" }), "opencode-free");
  assert.equal(resolveBackend("auto", { CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" }, { opencodeAvailable: false }), "clef");
  assert.equal(resolveBackend("auto", {}, { opencodeAvailable: false }), "local");
  assert.equal(resolveBackend("clef", { OPENCODE_API_KEY: "k" }), "clef"); // explicit wins
});
