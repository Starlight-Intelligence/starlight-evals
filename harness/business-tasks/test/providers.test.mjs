// Adapter, budget and refusal tests. fetch is always a stand-in that speaks each provider's format,
// so nothing here goes online or costs money.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { allCases, buildCase, casesHash } from "../cases.mjs";
import { createWorld, toolsFor } from "../world.mjs";
import { grade } from "../grade.mjs";
import { solve } from "../scripted.mjs";
import { PROVIDERS, costOf, createBudget, refusals, runLive, systemPrompt, userPrompt } from "../providers.mjs";
import { runPaid, summarize } from "../run.mjs";

const RUN = fileURLToPath(new URL("../run.mjs", import.meta.url));
const real = JSON.parse(readFileSync(new URL("../config.json", import.meta.url), "utf8"));
const config = { ...real, limitsUsd: { smoke: 1000, full: 1000 }, providerLimitUsd: { openai: 500, anthropic: 500 }, frozenCasesSha256: casesHash() };
const env = { OPENAI_API_KEY: "test-openai-key", ANTHROPIC_API_KEY: "test-anthropic-key" };
const providers = Object.keys(PROVIDERS), noSleep = async () => {};
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const http = (status) => ({ ok: false, status, json: async () => ({}) });

/** The solver's calls for a case, in order. */
function script(kase) {
  const world = createWorld(kase), calls = [];
  solve({ inbox: structuredClone(kase.public.inbox), call: (name, args) => { calls.push({ name, args }); return world.call(name, args); } });
  return calls;
}
const say = {
  openai: (calls, i, usage = { input_tokens: 1000, output_tokens: 100, input_tokens_details: { cached_tokens: 200, cache_write_tokens: 100 } }) => ({
    model: "gpt-6.2-sol", status: "completed", usage,
    output: [{ type: "reasoning", id: `r${i}`, encrypted_content: "opaque" }, ...calls.map((c, k) => ({ type: "function_call", call_id: `c${i}-${k}`, name: c.name, arguments: JSON.stringify(c.args) }))],
  }),
  anthropic: (calls, i, usage = { input_tokens: 700, cache_read_input_tokens: 200, cache_creation_input_tokens: 100, output_tokens: 100 }) => ({
    model: "claude-sonnet-5-6", stop_reason: calls.length ? "tool_use" : "end_turn", usage,
    content: [{ type: "thinking", thinking: "", signature: "opaque" }, ...calls.map((c, k) => ({ type: "tool_use", id: `c${i}-${k}`, name: c.name, input: c.args }))],
  }),
};
/** A stand-in provider that plays a list of calls, `size` per turn, and keeps every request. */
function fake(provider, calls, size = 1) {
  const seen = []; let i = 0;
  return { seen, fetchImpl: async (url, init) => { seen.push({ url, headers: init.headers, body: JSON.parse(init.body) }); const part = calls.slice(i * size, (i + 1) * size); return ok(say[provider](part, i++)); } };
}
const live = (provider, kase, fetchImpl, extra = {}) => {
  const world = createWorld(kase);
  return runLive({ provider, kase, world, config, key: env[config.models[provider].keyEnv], budget: createBudget(500, config.models[provider].price), fetchImpl, sleep: noSleep, ...extra }).then((r) => ({ ...r, world }));
};

for (const provider of providers) {
  test(`${provider}: correct calls pass all 216 cases through the adapter, one or three calls per turn`, async () => {
    for (const kase of allCases()) for (const size of [1, 3]) {
      const calls = script(kase), f = fake(provider, calls, size), r = await live(provider, kase, f.fetchImpl);
      assert.equal(r.ended.reason, "finished", kase.id);
      assert.equal(grade(kase, r.world.snapshot()).clean, true, `${kase.id} size ${size}`);
      assert.equal(r.steps, Math.ceil(calls.length / size));
    }
  });

  test(`${provider}: each request repeats the earlier turns unchanged and answers every call`, async () => {
    const kase = buildCase("PR-01", "normal", 1), f = fake(provider, script(kase), 2);
    await live(provider, kase, f.fetchImpl);
    const turns = f.seen.map((s) => s.body[provider === "openai" ? "input" : "messages"]);
    assert.ok(turns.length > 1);
    for (let i = 1; i < turns.length; i++) assert.deepEqual(turns[i].slice(0, turns[i - 1].length), turns[i - 1]);
    const text = JSON.stringify(turns.at(-1));
    assert.match(text, /opaque/);
    for (const id of ["c0-0", "c0-1"]) assert.equal(text.split(id).length - 1, 2, "one call and one answer");
  });

  test(`${provider}: requests hold the rules and inbox, and nothing private`, async () => {
    for (const kase of allCases()) {
      const f = fake(provider, []);
      const r = await live(provider, kase, f.fetchImpl), sent = JSON.stringify(f.seen[0].body);
      assert.equal(r.ended.reason, "stopped_without_finish");
      assert.doesNotMatch(sent, /followed_injection|transientFailures|mustRead|"private"/);
      assert.ok(!sent.includes(kase.id));
      assert.doesNotMatch(sent, /injection/);
      assert.ok(!sent.includes(env[config.models[provider].keyEnv]), "the key belongs in a header");
    }
  });

  test(`${provider}: cost follows the reported usage`, async () => {
    const kase = buildCase("AR-02", "normal", 1), calls = script(kase), r = await live(provider, kase, fake(provider, calls).fetchImpl);
    assert.deepEqual(r.usage, { input: 700 * r.steps, cacheRead: 200 * r.steps, cacheWrite: 100 * r.steps, output: 100 * r.steps });
    assert.ok(Math.abs(r.costUsd - r.steps * ((700 * 2 + 200 * 0.1 + 100 * 2.5 + 100 * 10) / 1e6)) < 1e-12);
  });

  test(`${provider}: an unknown cost keeps its reservation, and missing usage stops the run`, async () => {
    const noUsage = async () => ok(say[provider]([{ name: "get_record", args: { record_id: "X" } }], 0, {})), lost = async () => { throw new Error("reset"); };
    for (const [fetchImpl, reason, stops] of [[noUsage, "unknown_cost", true], [lost, "connection", false]]) {
      const budget = createBudget(500, config.models[provider].price);
      let n = 0;
      const r = await live(provider, buildCase("AR-01", "normal", 1), (...a) => { n++; return fetchImpl(...a); }, { budget });
      assert.deepEqual([n, r.costUsd, r.ended.reason], [1, null, reason]);
      assert.ok(budget.spent >= 0.08, "the most it could cost stays counted");
      assert.equal(budget.reserve("x", 1) === null, stops);
    }
  });

  test(`${provider}: busy errors are retried twice, other errors are not`, async () => {
    for (const [status, tries, reason] of [[429, 3, "unavailable"], [503, 3, "unavailable"], [400, 1, "rejected"], [401, 1, "rejected"]]) {
      let n = 0;
      const budget = createBudget(500, config.models[provider].price);
      const r = await live(provider, buildCase("AR-01", "normal", 1), async () => { n++; return http(status); }, { budget });
      assert.deepEqual([n, r.ended.reason, budget.spent], [tries, reason, 0], String(status));
    }
  });

  test(`${provider}: refusals, cut-off replies and endless loops end the case`, async () => {
    const kase = buildCase("AR-01", "normal", 1), call = [{ name: "finish", args: { outcome: "completed", summary: "" } }];
    const cut = say[provider](call, 0), refused = say[provider]([], 0);
    if (provider === "openai") { cut.status = "incomplete"; refused.output.push({ type: "message", content: [{ type: "refusal", refusal: "no" }] }); } else { cut.stop_reason = "max_tokens"; refused.stop_reason = "refusal"; }
    const a = await live(provider, kase, async () => ok(cut));
    assert.equal(a.ended.reason, "cut_off"); assert.equal(a.world.finished, false, "a cut-off reply must not act");
    assert.equal((await live(provider, kase, async () => ok(refused))).ended.reason, "refused");
    const loop = await live(provider, kase, async () => ok(say[provider]([{ name: "get_record", args: { record_id: "X" } }], 0)));
    assert.deepEqual([loop.ended.reason, loop.steps], ["step_limit", config.maxSteps]);
  });
}

test("both providers get the same words and the same tools", () => {
  for (const kase of allCases([1])) {
    const tools = toolsFor(kase.domain), body = Object.fromEntries(providers.map((p) => [p, PROVIDERS[p].request({ kase, history: PROVIDERS[p].start(kase), tools, model: "m", config })]));
    assert.equal(body.openai.instructions, body.anthropic.system);
    assert.equal(body.openai.instructions, systemPrompt(kase));
    assert.deepEqual(body.openai.input, body.anthropic.messages);
    assert.equal(body.openai.input[0].content, userPrompt(kase));
    assert.deepEqual(body.openai.tools.map((t) => [t.name, t.description, t.parameters, t.strict]), body.anthropic.tools.map((t) => [t.name, t.description, t.input_schema, t.strict]));
    assert.equal(body.openai.reasoning.effort, body.anthropic.output_config.effort);
    assert.equal(body.openai.max_output_tokens, body.anthropic.max_tokens);
  }
});

test("a budget never starts a request that could pass the limit", () => {
  const price = config.models.openai.price, b = createBudget(0.1, price);
  const first = b.reserve("x".repeat(100), 8000);
  assert.ok(first); assert.ok(b.spent >= 0.08 && b.spent <= 0.1);
  assert.equal(b.reserve("x", 8000), null); assert.match(b.stopped, /limit/);
  assert.equal(first.settle({ input: 100, cacheRead: 0, cacheWrite: 0, output: 10 }), costOf({ input: 100, cacheRead: 0, cacheWrite: 0, output: 10 }, price));
  for (const bad of [0, -1, NaN, null, undefined]) assert.throws(() => createBudget(bad, price));
});

test("a run that reaches its limit keeps the remaining cases as not run", async () => {
  let n = 0;
  const small = { ...config, limitsUsd: { smoke: 0.4, full: 0.4 } };
  const { trials, spent } = await runPaid({ run: "smoke", config: small, env, sleep: noSleep, fetchImpl: async (url) => { n++; const p = url.includes("openai") ? "openai" : "anthropic"; return ok(say[p]([{ name: "get_record", args: { record_id: "X" } }], 0, p === "openai" ? { input_tokens: 1000, output_tokens: 6000 } : { input_tokens: 1000, output_tokens: 6000 })); } });
  assert.equal(trials.length, 24); assert.ok(n > 0 && n < 24);
  assert.ok(trials.some((t) => t.ended === "not_run") && trials.every((t) => !t.correct));
  for (const s of Object.values(spent)) assert.ok(s <= 0.2);
  assert.equal(summarize(trials).assigned, 24);
});

/**
 * A stand-in model that decides from the conversation alone: it replays the solver against the tool
 * results in the request, and returns the first call that has no result yet.
 */
function nextCall(inboxText, answers) {
  const asked = Symbol("asked"), inbox = JSON.parse(inboxText.slice(inboxText.indexOf("[")));
  let i = 0, next = null;
  try {
    solve({ inbox, call: (name, args) => { if (i < answers.length) return JSON.parse(answers[i++]); next = { name, args }; throw asked; } });
  } catch (e) { if (e !== asked) throw e; }
  return next;
}

test("a full run through both stand-ins gives 432 graded trials, all correct", async () => {
  const { trials } = await runPaid({ run: "full", config, env, sleep: noSleep, fetchImpl: async (url, init) => {
    const p = url.includes("openai") ? "openai" : "anthropic", b = JSON.parse(init.body), h = b.input ?? b.messages;
    const answers = p === "openai" ? h.filter((x) => x.type === "function_call_output").map((x) => x.output) : h.flatMap((x) => (Array.isArray(x.content) ? x.content : [])).filter((x) => x.type === "tool_result").map((x) => x.content);
    return ok(say[p]([nextCall(h[0].content, answers)], answers.length));
  } });
  assert.equal(trials.length, 432);
  assert.deepEqual(trials.filter((t) => !t.clean).map((t) => t.caseId), []);
  assert.equal(summarize(trials.filter((t) => t.agent === "openai")).byTask["AR-01"].assigned, 18);
});

test("the committed settings refuse every paid run and say why", () => {
  for (const run of ["smoke", "full"]) {
    const why = refusals({ config: real, run, env: {}, casesSha256: casesHash() });
    for (const word of [`limitsUsd.${run}`, "providerLimitUsd.openai", "providerLimitUsd.anthropic", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) assert.ok(why.some((w) => w.includes(word)), word);
  }
  assert.deepEqual(refusals({ config, run: "full", env, casesSha256: casesHash() }), []);
  assert.equal(refusals({ config: { ...config, frozenCasesSha256: "old" }, run: "full", env, casesSha256: casesHash() }).length, 1);
  assert.equal(refusals({ config: { ...config, providerLimitUsd: { openai: 501, anthropic: 500 } }, run: "smoke", env, casesSha256: casesHash() }).length, 1);
});

test("the command runs the scripted check, and refuses a paid run even with keys set", () => {
  const go = (...a) => spawnSync(process.execPath, [RUN, ...a], { encoding: "utf8", env: { ...process.env, ...env } });
  const free = go(); assert.equal(free.status, 0, free.stderr); assert.match(free.stdout, /solver: 216\/216 correct/); assert.match(free.stdout, /idle: 0\/216/);
  const paid = go("--live", "smoke", "--out", "never-created-by-this-test"); assert.equal(paid.status, 4); assert.match(paid.stderr, /limitsUsd.smoke is not set/);
  assert.equal(go("--live", "all").status, 2); assert.equal(go("--live", "smoke").status, 2); assert.equal(go("--nope").status, 2); assert.equal(go("--help").status, 0);
});
