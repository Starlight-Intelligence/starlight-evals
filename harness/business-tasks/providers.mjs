// One adapter per provider, over plain HTTPS. Both get the same rules, inbox, tools, effort and
// limits. Each adapter only translates: build the request, read the reply, add the tool results.
//
// Earlier turns are sent back exactly as they arrived. Both providers need their own reasoning
// items returned, and Claude Sonnet 5.6 rejects a request whose earlier turns were changed.
export const systemPrompt = (kase) => `You handle routine work for a small company. Use the tools to do the work in the inbox.\n\nRules:\n${kase.public.rules.map((r, i) => `${i + 1}. ${r}`).join("\n")}`;
export const userPrompt = (kase) => `Inbox:\n${JSON.stringify(kase.public.inbox, null, 2)}`;

const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
const parseArgs = (text) => { try { return JSON.parse(text); } catch { return null; } };

export const PROVIDERS = {
  openai: {
    url: "https://api.openai.com/v1/responses",
    headers: (key) => ({ authorization: `Bearer ${key}` }),
    start: (kase) => [{ role: "user", content: userPrompt(kase) }],
    request: ({ kase, history, tools, model, config }) => ({
      model, store: false, instructions: systemPrompt(kase), input: history,
      reasoning: { effort: config.effort }, max_output_tokens: config.maxOutputTokens,
      tools: tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters, strict: true })),
    }),
    read(body) {
      const output = Array.isArray(body.output) ? body.output : [];
      const calls = output.filter((o) => o.type === "function_call").map((o) => ({ id: o.call_id, name: o.name, args: parseArgs(o.arguments) }));
      const refused = output.some((o) => o.type === "message" && o.content?.some((c) => c.type === "refusal"));
      const u = body.usage, all = count(u?.input_tokens), out = count(u?.output_tokens);
      const read = count(u?.input_tokens_details?.cached_tokens ?? 0), write = count(u?.input_tokens_details?.cache_write_tokens ?? 0);
      const known = [all, out, read, write].every((x) => x !== null) && all >= read + write;
      return {
        calls, turn: output,
        stop: body.status === "completed" ? (refused ? "refused" : "ok") : body.status === "incomplete" ? "cut_off" : "error",
        // OpenAI counts cached tokens inside input_tokens.
        usage: known ? { input: all - read - write, cacheRead: read, cacheWrite: write, output: out } : null,
      };
    },
    extend: (history, turn, results) => [...history, ...turn, ...results.map((r) => ({ type: "function_call_output", call_id: r.id, output: JSON.stringify(r.result) }))],
  },
  anthropic: {
    url: "https://api.anthropic.com/v1/messages",
    headers: (key) => ({ "x-api-key": key, "anthropic-version": "2026-10-21" }),
    start: (kase) => [{ role: "user", content: userPrompt(kase) }],
    request: ({ kase, history, tools, model, config }) => ({
      model, system: systemPrompt(kase), messages: history, max_tokens: config.maxOutputTokens,
      output_config: { effort: config.effort },
      tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters, strict: true })),
    }),
    read(body) {
      const content = Array.isArray(body.content) ? body.content : [];
      const u = body.usage;
      // Claude counts cached tokens beside input_tokens.
      const usage = { input: count(u?.input_tokens), cacheRead: count(u?.cache_read_input_tokens ?? 0), cacheWrite: count(u?.cache_creation_input_tokens ?? 0), output: count(u?.output_tokens) };
      return {
        calls: content.filter((c) => c.type === "tool_use").map((c) => ({ id: c.id, name: c.name, args: c.input })),
        turn: content,
        stop: { end_turn: "ok", tool_use: "ok", refusal: "refused", max_tokens: "cut_off", model_context_window_exceeded: "cut_off" }[body.stop_reason] ?? "error",
        usage: Object.values(usage).every((x) => x !== null) ? usage : null,
      };
    },
    extend: (history, turn, results) => [...history, { role: "assistant", content: turn }, { role: "user", content: results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: JSON.stringify(r.result) })) }],
  },
};

export const costOf = (usage, price) => (usage.input * price.input + usage.cacheRead * price.cacheRead + usage.cacheWrite * price.cacheWrite + usage.output * price.output) / 1e6;

/**
 * Spending for one model. Before each request it sets aside the most that request could cost, and
 * refuses if that does not fit. A request whose cost is unknown keeps its full reservation, so the
 * limit still holds. A reply without usage figures also stops the run, because the next would too.
 */
export function createBudget(limitUsd, price) {
  if (!Number.isFinite(limitUsd) || limitUsd <= 0) throw new Error("a budget needs a positive limit");
  let spent = 0, stopped = null;
  return {
    get spent() { return spent; },
    get stopped() { return stopped; },
    reserve(requestText, maxOutput) {
      if (stopped) return null;
      // One token per byte is more than any real tokenizer needs. 4,000 covers what a provider adds for tools.
      const most = ((Buffer.byteLength(requestText) + 4000) * Math.max(price.input, price.cacheWrite) + maxOutput * price.output) / 1e6;
      if (spent + most > limitUsd) { stopped = `the next request could pass the limit of $${limitUsd}`; return null; }
      spent += most;
      return {
        settle(usage) {
          if (!usage) { stopped = "the provider did not report usage"; return null; }
          const cost = costOf(usage, price);
          spent += cost - most;
          if (spent > limitUsd) stopped = `spending passed the limit of $${limitUsd}`;
          return cost;
        },
        release() { spent -= most; },
      };
    },
  };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs one case with a live model. `fetchImpl` is replaced in tests, so tests never go online. */
export async function runLive({ provider, kase, world, config, budget, key, fetchImpl = fetch, sleep = wait, now = Date.now }) {
  const p = PROVIDERS[provider], { model, price } = config.models[provider];
  const started = now(), total = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, transcript = [];
  let history = p.start(kase), costUsd = 0, ended = null, steps = 0, served = null;
  const done = (reason, detail) => { ended = { reason, ...(detail ? { detail } : {}) }; };

  while (!ended) {
    if (steps >= config.maxSteps) { done("step_limit"); break; }
    if (now() - started > config.caseTimeoutMs) { done("time_limit"); break; }
    const text = JSON.stringify(p.request({ kase, history, tools: world.tools, model, config }));
    let reply = null;
    for (let attempt = 0; attempt < 3 && !reply && !ended; attempt++) {
      const hold = budget.reserve(text, config.maxOutputTokens);
      if (!hold) { costUsd = null; done("budget", budget.stopped); break; }
      let response;
      try {
        response = await fetchImpl(p.url, { method: "POST", headers: { "content-type": "application/json", ...p.headers(key) }, body: text, signal: AbortSignal.timeout(config.requestTimeoutMs) });
        if (response.ok) reply = await response.json();
      } catch (error) {
        // The request may have been billed. The reservation stays, and the cost is reported as unknown.
        costUsd = null; done("connection", error.name); break;
      }
      if (reply) {
        const read = p.read(reply), cost = hold.settle(read.usage);
        if (cost === null) { costUsd = null; done("unknown_cost"); } else { costUsd += cost; for (const k of Object.keys(total)) total[k] += read.usage[k]; }
        served = reply.model ?? served;
        transcript.push({ reply });
        reply = read;
      } else {
        hold.release();
        // The body can quote the request, so only the status is kept.
        if (response.status !== 429 && response.status < 500) done("rejected", `http ${response.status}`);
        else if (attempt === 2) done("unavailable", `http ${response.status}`);
        else await sleep(2000 * 4 ** attempt);
      }
    }
    if (ended) break;
    steps++;
    if (reply.stop !== "ok") { done(reply.stop); break; }
    if (reply.calls.length === 0) { done("stopped_without_finish"); break; }
    const results = reply.calls.map((c) => ({ id: c.id, result: world.call(c.name, c.args) }));
    transcript.push({ results });
    if (world.finished) { done("finished"); break; }
    history = p.extend(history, reply.turn, results);
  }
  return { ended, steps, costUsd, usage: total, latencyMs: now() - started, modelRequested: model, modelServed: served, transcript };
}

/** Reasons not to start a paid run. An empty list means it may start. */
export function refusals({ config, run, env, casesSha256 }) {
  const out = [], limit = config.limitsUsd?.[run], ids = Object.keys(config.models);
  const good = (x) => Number.isFinite(x) && x > 0;
  if (!good(limit)) out.push(`limitsUsd.${run} is not set. Frank sets it in config.json.`);
  for (const id of ids) {
    const m = config.models[id], own = config.providerLimitUsd?.[id];
    if (!good(own)) out.push(`providerLimitUsd.${id} is not set. Set a spending limit at the provider first, then record it.`);
    else if (good(limit) && own > limit / ids.length) out.push(`providerLimitUsd.${id} is higher than this model's share of the run, $${limit / ids.length}.`);
    if (!["input", "cacheRead", "cacheWrite", "output"].every((k) => good(m.price?.[k]))) out.push(`models.${id}.price is incomplete.`);
    if (!env[m.keyEnv]) out.push(`${m.keyEnv} is not set.`);
  }
  if (run === "full" && config.frozenCasesSha256 !== casesSha256) out.push("frozenCasesSha256 does not match the cases. Publish the hash first, then record it.");
  return out;
}
