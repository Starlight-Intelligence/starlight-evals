// Proves three things about the decider, in order of how much a regression here
// would cost: restricted classes never reach the network, the local arm answers
// exactly what the shipped control-plane stand-in answers, and a live-shaped
// Clef response normalizes with a real confidence and cost.
import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { decide, localDecide, normalizeAnswer, CONFIDENCE_BAR } from "./system-one.mjs";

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

test("local arm reproduces the shipped control-plane stand-in exactly", async () => {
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
    const mine = localDecide(c);
    const theirs = mod.jevDecide(c);
    assert.equal(mine.source, theirs.source, JSON.stringify(c));
    assert.equal(mine.choice, theirs.choice, JSON.stringify(c));
    assert.equal(mine.confidence, theirs.confidence, JSON.stringify(c));
  }
});

test("a live-shaped Clef answer normalizes with confidence and cost", async () => {
  const d = await decide(
    { state: "Task: change the Stripe price", questions: { gated: { type: "noul", instructions: "human?" }, route: { type: "choice", instructions: "which?", criteria: { claude: "a", none: "b" } } } },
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

test("normalizeAnswer accepts both documented shapes", () => {
  assert.equal(normalizeAnswer(0.9).confidence, 0.9);
  assert.equal(normalizeAnswer({ type: "noul", noul: 0.2 }).confidence, 0.8);
  const c = normalizeAnswer({ type: "choice", probabilities: { a: 0.1, b: 0.7 }, confidence: 0.4 });
  assert.equal(c.choice, "b");
  assert.equal(c.confidence, 0.4);
});
