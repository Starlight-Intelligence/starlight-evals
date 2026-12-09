#!/usr/bin/env node
// What does each live property expose to an agent that must ACT, not just read?
//
// The paired-runs finding (ora.ai/research) is that two agents with the same model
// differ mostly in what the surface lets them do. Discovery is the easy half: an
// llms.txt costs nothing and most sites have one. Acting is the half that decides
// whether a task finishes — a manifest an agent can install from, an MCP endpoint,
// a structured ask route.
//
// So this measures, per property, seven booleans, and publishes the count. It is
// deliberately dumb: HEAD/GET only, no model, no judgement. If a number here is
// wrong, it is because a URL moved, not because a reviewer disagreed.
//
// Usage: node harness/agent-surfaces.mjs [--graph <path>] [--limit N] [--timeout-ms N]
//                                       [--concurrency N] [--out <dir>] [--dry-run]
//   --graph <path>   properties graph (default: $STARLIGHT_PROPERTIES_GRAPH, else
//                    <repo>/graph/properties.graph.json)
//   --limit N        probe at most N live properties
//   --timeout-ms N   per-request timeout (default 8000)
//   --concurrency N  parallel requests (default 6)
//   --out <dir>      where the scorecard goes (default: <repo>/scorecards)
//   --dry-run        print what would be probed; no network
//
// Exit codes: 0 completed, 2 a live property's own home page failed, 3 the graph
// could not be read.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCli } from "./cli.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = `Usage: node harness/agent-surfaces.mjs [--graph <path>] [--limit N] [--timeout-ms N] [--concurrency N] [--out <dir>] [--dry-run]

Probes every live property for the seven agent surfaces (llms.txt, install
manifest, MCP endpoint, ask route, AI plugin manifest, WebMCP declaration, any
action surface) and writes a scorecard to scorecards/.

  --graph <path>   properties graph; default $STARLIGHT_PROPERTIES_GRAPH or
                   <repo>/graph/properties.graph.json
  --limit N        probe at most N live properties
  --timeout-ms N   per-request timeout in milliseconds (default 8000)
  --concurrency N  parallel request batches (default 6)
  --out <dir>      directory for the scorecard (default <repo>/scorecards)
  --dry-run        print the plan and exit; no network
  --help, -h       print this usage`;

const cli = parseCli({
  usage: USAGE,
  flags: { "--graph": "value", "--limit": "value", "--timeout-ms": "value", "--concurrency": "value", "--out": "value", "--dry-run": "boolean" },
});

const LIMIT = cli["--limit"] ? Number(cli["--limit"]) : null;
const TIMEOUT = cli["--timeout-ms"] ? Number(cli["--timeout-ms"]) : 8000;
const CONCURRENCY = cli["--concurrency"] ? Number(cli["--concurrency"]) : 6;
const OUT = cli["--out"] ? resolve(cli["--out"]) : join(ROOT, "scorecards");
const DRY = cli["--dry-run"] === true;

for (const [name, v] of [["--limit", LIMIT], ["--timeout-ms", TIMEOUT], ["--concurrency", CONCURRENCY]]) {
  if (v !== null && !(Number.isFinite(v) && v > 0)) {
    console.error(`error: ${name} needs a positive number`);
    process.exit(2);
  }
}

const GRAPH = cli["--graph"] ?? process.env.STARLIGHT_PROPERTIES_GRAPH ?? join(ROOT, "graph", "properties.graph.json");

if (!existsSync(GRAPH)) {
  console.error(`error: no properties graph at ${GRAPH}`);
  console.error("Pass --graph <path> or set STARLIGHT_PROPERTIES_GRAPH.");
  process.exit(3);
}

const graphBytes = await readFile(GRAPH);
const parsed = JSON.parse(graphBytes.toString("utf8"));
const all = Array.isArray(parsed.properties) ? parsed.properties : [];
const live = all.filter((p) => p.status === "live" && p.url);
const targets = LIMIT ? live.slice(0, LIMIT) : live;

if (!targets.length) {
  console.error(`error: ${GRAPH} has no live properties with a url (${all.length} entries)`);
  process.exit(3);
}

if (DRY) {
  console.log(`dry run — no request was made. ${targets.length} live properties from ${GRAPH}:`);
  for (const p of targets) console.log(`  ${p.id.padEnd(28)} ${p.url}`);
  process.exit(0);
}

const UA = "StarlightAgentSurfaceProbe/1.0 (+https://frankx.ai)";
const paths = (base) => [
  ["home", base],
  ["llms", `${base}/llms.txt`],
  ["manifest", `${base}/.well-known/starlight.json`],
  ["mcp", `${base}/api/mcp`],
  ["ask", `${base}/ask`],
  ["plugin", `${base}/.well-known/ai-plugin.json`],
];

async function get(url, { keepBody = false } = {}) {
  try {
    const r = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT),
      headers: { "user-agent": UA, accept: "text/plain,text/html,application/json;q=0.9,*/*;q=0.8" },
    });
    const body = keepBody ? await r.text().catch(() => "") : "";
    if (!keepBody) await r.body?.cancel?.().catch(() => {});
    return { status: r.status, body };
  } catch {
    return { status: 0, body: "" };
  }
}

async function probe(p) {
  const base = p.url.replace(/\/+$/, "");
  const pairs = await Promise.all(paths(base).map(async ([k, u]) => [k, await get(u, { keepBody: k === "home" || k === "manifest" })]));
  const res = Object.fromEntries(pairs);
  const home = res.home.status >= 200 && res.home.status < 400;
  const manifestBody = res.manifest.body ?? "";
  const manifest = res.manifest.status === 200 && /tool|action|mcp|install|surface/i.test(manifestBody);
  // WebMCP / modelContext is a declaration in the page or in the manifest, not a route.
  const webmcp = /modelContext|navigator\.modelContext|webmcp/i.test(res.home.body ?? "") || /modelContext|webmcp/i.test(manifestBody);
  const exposed = [manifest, res.mcp.status === 200, res.ask.status === 200, res.plugin.status === 200, webmcp];
  return {
    id: p.id,
    url: base,
    reachable: home,
    discovery: res.llms.status === 200,
    manifest,
    mcp: res.mcp.status === 200,
    ask: res.ask.status === 200,
    plugin: res.plugin.status === 200,
    webmcp,
    exposesActions: exposed.some(Boolean),
    statuses: { home: res.home.status, llms: res.llms.status, manifest: res.manifest.status, mcp: res.mcp.status, ask: res.ask.status, plugin: res.plugin.status },
  };
}

const rows = new Array(targets.length);
let cursor = 0;
await Promise.all(
  Array.from({ length: Math.min(CONCURRENCY, targets.length) }, async () => {
    while (cursor < targets.length) {
      const i = cursor++;
      rows[i] = await probe(targets[i]);
    }
  }),
);

const CAPS = ["discovery", "manifest", "mcp", "ask", "plugin", "webmcp", "exposesActions"];
const count = (k) => rows.filter((r) => r[k]).length;
const unreachable = rows.filter((r) => !r.reachable);

const digest = createHash("sha256").update(await readFile(fileURLToPath(import.meta.url))).update(graphBytes).digest("hex").slice(0, 12);
let head = null;
try {
  head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
} catch {
  // not a checkout; the digest still pins harness + graph
}

const summary = {
  measuredAt: new Date().toISOString(),
  bar: "agent-surfaces/1.0",
  provenance: { digest, head, harness: "harness/agent-surfaces.mjs", graph: GRAPH.replace(/\\/g, "/") },
  graphEntries: all.length,
  liveProperties: live.length,
  probed: rows.length,
  unreachable: unreachable.map((r) => r.id),
  counts: Object.fromEntries(CAPS.map((k) => [k, count(k)])),
  rows,
};

await mkdir(OUT, { recursive: true });
const date = summary.measuredAt.slice(0, 10);
const stem = join(OUT, `${date}-agent-surfaces-${digest}`);
await writeFile(`${stem}.json`, JSON.stringify(summary, null, 2));

const md = [
  `# Agent surfaces across live properties — ${date}`,
  ``,
  `Measured ${summary.measuredAt} by \`harness/agent-surfaces.mjs\`. Reproduce: \`node harness/agent-surfaces.mjs --graph <properties graph>\`.`,
  `Harness + graph digest \`${digest}\`${head ? `, git HEAD \`${head.slice(0, 12)}\`` : ""}. ${summary.probed} of ${summary.liveProperties} live properties probed${unreachable.length ? `; unreachable: ${unreachable.map((r) => r.id).join(", ")}` : ""}.`,
  ``,
  `| Surface | Properties |`,
  `|---|---|`,
  ...CAPS.map((k) => `| ${k} | ${count(k)}/${summary.probed} |`),
  ``,
  `## Per property`,
  ``,
  `| Property | Action surface | llms.txt | manifest | mcp | ask | plugin | webmcp |`,
  `|---|---|---|---|---|---|---|---|`,
  ...rows.map((r) => `| ${r.id} | ${r.exposesActions ? "yes" : "**no**"} | ${r.discovery ? "yes" : "no"} | ${r.manifest ? "yes" : "no"} | ${r.mcp ? "yes" : "no"} | ${r.ask ? "yes" : "no"} | ${r.plugin ? "yes" : "no"} | ${r.webmcp ? "yes" : "no"} |`),
  ``,
].join("\n");
await writeFile(`${stem}.md`, md);

console.log(`probed ${summary.probed} live properties from ${GRAPH}`);
for (const k of CAPS) console.log(`  ${k.padEnd(14)} ${count(k)}/${summary.probed}`);
console.log(`wrote ${stem}.json`);
if (unreachable.length) {
  console.error(`unreachable home pages: ${unreachable.map((r) => r.id).join(", ")}`);
  process.exit(2);
}
