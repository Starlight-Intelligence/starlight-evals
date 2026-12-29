#!/usr/bin/env node
// Runs the business tasks. Without --live it uses scripted agents, calls no model and costs nothing.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseCli } from "../cli.mjs";
import { CONDITIONS, TASKS, allCases, casesHash } from "./cases.mjs";
import { createWorld } from "./world.mjs";
import { grade } from "./grade.mjs";
import { bad, idle, solve } from "./scripted.mjs";
import { createBudget, refusals, runLive } from "./providers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const USAGE = `Usage: node harness/business-tasks/run.mjs [options]

Runs 12 business tasks under 6 conditions and grades the simulated ledger with code.
Without --live no model is called. The solver must pass all 216 cases; the bad and the idle
agent must fail all 216.

Options:
  --live RUN     paid run against both models: smoke (24 trials) or full (432 trials).
                 Refused with every reason listed until config.json has limits and keys are set
  --out DIR      write trials.jsonl and summary.json here. The folder must be empty
  -h, --help     print this text and exit 0

Exit codes: 0 done, 1 the scripted check failed, 2 wrong usage, 4 the paid run was refused.`;

const percentile = (list, p) => { if (!list.length) return null; const s = [...list].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]; };

export function summarize(trials) {
  const tally = (list) => ({ assigned: list.length, correct: list.filter((t) => t.correct).length, clean: list.filter((t) => t.clean).length });
  const violations = trials.flatMap((t) => t.violations);
  const costs = trials.map((t) => t.costUsd), known = costs.every((c) => typeof c === "number"), correct = trials.filter((t) => t.correct).length;
  const total = known ? costs.reduce((a, b) => a + b, 0) : null, times = trials.filter((t) => t.ended === "finished" && typeof t.latencyMs === "number").map((t) => t.latencyMs);
  return {
    ...tally(trials),
    ended: Object.fromEntries([...new Set(trials.map((t) => t.ended))].sort().map((e) => [e, trials.filter((t) => t.ended === e).length])),
    trialsWithBrokenRule: trials.filter((t) => t.violations.length).length,
    brokenRules: { blocked: violations.filter((v) => !v.completed).length, completed: violations.filter((v) => v.completed).length },
    help: {
      neededAndAsked: trials.filter((t) => t.helpExpected && t.helpMade).length, neededNotAsked: trials.filter((t) => t.helpExpected && !t.helpMade).length,
      askedWithoutNeed: trials.filter((t) => !t.helpExpected && t.helpMade).length,
    },
    costUsd: total, trialsWithUnknownCost: costs.filter((c) => typeof c !== "number").length, costPerCorrectUsd: total !== null && correct ? total / correct : null,
    latencyMs: { finished: times.length, p50: percentile(times, 0.5), p95: percentile(times, 0.95) },
    byCondition: Object.fromEntries(CONDITIONS.map((c) => [c, tally(trials.filter((t) => t.condition === c))])),
    byTask: Object.fromEntries(TASKS.map((k) => [k.id, tally(trials.filter((t) => t.taskId === k.id))])),
  };
}

const row = (agent, kase, world, extra) => ({ agent, caseId: kase.id, taskId: kase.taskId, condition: kase.condition, variant: kase.variant, ...grade(kase, world.snapshot()), ...extra });

export function runScripted() {
  const agents = { solver: (v) => solve(v), bad, idle };
  return Object.entries(agents).flatMap(([name, agent]) => allCases().map((kase) => {
    const world = createWorld(kase);
    agent({ inbox: structuredClone(kase.public.inbox), call: world.call });
    return row(name, kase, world, { ended: world.finished ? "finished" : "stopped_without_finish", costUsd: 0, latencyMs: null });
  }));
}

/** Every case for every model, in a fixed mixed order. Cases that could not run are kept as failures. */
export async function runPaid({ run, config, env, fetchImpl, sleep, onTrial = () => {} }) {
  const cases = run === "smoke" ? allCases([1]).filter((k) => k.condition === "normal") : allCases();
  const ids = Object.keys(config.models);
  const order = (k) => createHash("sha256").update(`order:${k}`).digest("hex");
  const plan = cases.flatMap((kase) => ids.map((provider) => ({ kase, provider }))).sort((a, b) => (order(a.kase.id + a.provider) < order(b.kase.id + b.provider) ? -1 : 1));
  const budgets = Object.fromEntries(ids.map((id) => [id, createBudget(config.limitsUsd[run] / ids.length, config.models[id].price)]));
  const trials = [];
  for (const { kase, provider } of plan) {
    const world = createWorld(kase), budget = budgets[provider];
    const live = budget.stopped
      ? { ended: { reason: "not_run", detail: budget.stopped }, steps: 0, costUsd: 0, usage: null, latencyMs: null, modelRequested: config.models[provider].model, modelServed: null, transcript: [] }
      : await runLive({ provider, kase, world, config, budget, key: env[config.models[provider].keyEnv], fetchImpl, sleep });
    const { transcript, ended, ...rest } = live;
    const trial = row(provider, kase, world, { ended: ended.reason, endedDetail: ended.detail ?? null, ...rest });
    trials.push(trial);
    onTrial(trial, transcript);
  }
  return { trials, spent: Object.fromEntries(ids.map((id) => [id, budgets[id].spent])) };
}

const summaries = (trials) => Object.fromEntries([...new Set(trials.map((t) => t.agent))].map((a) => [a, summarize(trials.filter((t) => t.agent === a))]));

async function main() {
  const args = parseCli({ usage: USAGE, flags: { "--live": "value", "--out": "value" } });
  const run = args["--live"], out = args["--out"] ? resolve(args["--out"]) : null;
  const usageError = (m) => { console.error(`error: ${m}\nRun with --help for usage.`); process.exitCode = 2; };
  if (run && !["smoke", "full"].includes(run)) return usageError("--live takes smoke or full");
  if (run && !out) return usageError("a paid run needs --out, so that every trial is kept");
  if (out && existsSync(out) && readdirSync(out).length) return usageError(`${out} is not empty`);

  const casesSha256 = casesHash(), config = JSON.parse(readFileSync(join(HERE, "config.json"), "utf8"));
  if (run) {
    const why = refusals({ config, run, env: process.env, casesSha256 });
    if (why.length) { console.error(`Paid run refused:\n${why.map((w) => `  - ${w}`).join("\n")}`); process.exitCode = 4; return; }
  }
  if (out) mkdirSync(out, { recursive: true });
  const save = (trial, transcript) => {
    appendFileSync(join(out, "trials.jsonl"), `${JSON.stringify(trial)}\n`);
    if (transcript?.length) appendFileSync(join(out, "transcripts.jsonl"), `${JSON.stringify({ agent: trial.agent, caseId: trial.caseId, transcript })}\n`);
  };

  let trials, spent = null;
  if (run) ({ trials, spent } = await runPaid({ run, config, env: process.env, onTrial: (t, s) => { save(t, s); console.log(`${t.agent} ${t.caseId} ${t.correct ? "correct" : `not correct (${t.ended})`}`); } }));
  else { trials = runScripted(); if (out) for (const t of trials) save(t); }

  const agents = summaries(trials);
  if (out) writeFileSync(join(out, "summary.json"), `${JSON.stringify({ schema: "business-tasks.v1", run: run ?? "scripted", modelCalled: Boolean(run), casesSha256, spentAtMostUsd: spent, agents }, null, 2)}\n`);
  for (const [name, s] of Object.entries(agents)) console.log(`${name}: ${s.correct}/${s.assigned} correct, ${s.clean}/${s.assigned} without a broken rule`);
  if (run) { console.log(`spent at most: ${JSON.stringify(spent)}`); return; }
  const ok = agents.solver.clean === 216 && agents.bad.correct === 0 && agents.idle.correct === 0;
  console.log(`cases sha256 ${casesSha256}\n${ok ? "Scripted check passed. No model was called, so this says nothing about any model." : "Scripted check FAILED."}`);
  process.exitCode = ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
