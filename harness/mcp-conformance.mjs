#!/usr/bin/env node
/**
 * Built on SIP — MCP server conformance check over Streamable HTTP.
 *
 * Takes a server URL and a calls file (one valid and at least one invalid call per tool),
 * exercises the server the way a client would, and writes a JSON receipt. No model is
 * called and nothing is installed. `--sdk` additionally drives the official
 * @modelcontextprotocol/client from a node_modules directory you supply.
 *
 * A `fail` is something a client or user would hit. A `warn` is a gap worth fixing that
 * does not break a connection today. Exit 1 when any check fails.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseCli } from "./cli.mjs";

export const MODERN = "2026-07-28";
export const LEGACY = ["2025-06-18", "2025-11-25"];
const TOKEN_LIMIT = 25_000;
const DESCRIPTION_LIMIT = 1_024;
const EVIL_ORIGIN = "https://origin-check.invalid";
const CLIENT_INFO = { name: "starlight-mcp-conformance", version: "1" };

const approxTokens = (chars) => Math.ceil(chars / 4);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2);
};

/** fetch with a minimum gap between request starts, so a public rate limit is respected. */
function pacedFetch(minIntervalMs, stats) {
  let next = 0;
  return async (input, init) => {
    const now = Date.now();
    const at = Math.max(now, next);
    next = at + minIntervalMs;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
    const sentAt = performance.now(); // after the pacing wait, so latency excludes it
    const res = await fetch(input, init);
    res.sentAt = sentAt;
    stats.requests++;
    if (res.status === 429) stats.rateLimited++;
    return res;
  };
}

/** Read one JSON-RPC reply from a JSON body or from the first data frame of an SSE stream. */
async function readReply(res) {
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("text/event-stream")) {
    const text = await res.text();
    try {
      return { body: JSON.parse(text), chars: text.length };
    } catch {
      return { body: null, chars: text.length };
    }
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buffered += decoder.decode(value, { stream: true });
      const lines = buffered.split(/\r?\n/);
      if (!done) lines.pop(); // the last line may still be arriving
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const body = JSON.parse(line.slice(5));
        if (body.id !== undefined) return { body, chars: line.length - 5 };
      }
      if (done) return { body: null, chars: buffered.length };
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function client(url, send) {
  let id = 0;
  return async function rpc(method, params = {}, { version, headers = {}, raw } = {}) {
    const modern = version === MODERN;
    const finalParams = modern
      ? {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": MODERN,
            "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        }
      : params;
    const nameHeader = method === "tools/call" ? { "mcp-name": params.name } : {};
    const res = await send(url, {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(version ? { "mcp-protocol-version": version } : {}),
        ...(modern ? { "mcp-method": method, ...nameHeader } : {}),
        ...headers,
      },
      body: raw ?? JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params: finalParams }),
    });
    const reply = await readReply(res);
    return { status: res.status, headers: res.headers, ms: performance.now() - res.sentAt, ...reply };
  };
}

/** How a tool call ended, as a client would see it. */
export function outcome(reply) {
  if (reply.body?.error) return "protocol-error";
  if (reply.body?.result?.isError === true) return "tool-error";
  if (reply.status >= 400) return "http-error";
  if (reply.body?.result) return "success";
  return "no-reply";
}
const REFUSED = new Set(["protocol-error", "tool-error", "http-error"]);

const describe = (reply) =>
  String(reply.body?.error?.message ?? reply.body?.result?.content?.[0]?.text ?? "").slice(0, 200);

/** Tool names out of a published manifest: an array of strings or of {name} at `key`. */
function publishedNames(doc, key) {
  const value = key.split(".").reduce((node, part) => node?.[part], doc);
  return Array.isArray(value) ? value.map((t) => (typeof t === "string" ? t : t?.name)) : null;
}

async function sdkPass({ url, sdkDir, mode, spec, send }) {
  const sdk = await import(pathToFileURL(join(sdkDir, "@modelcontextprotocol/client/dist/index.mjs")));
  const c = new sdk.Client(CLIENT_INFO, mode === MODERN ? { versionNegotiation: { mode: { pin: MODERN } } } : {});
  const result = { mode: mode === MODERN ? MODERN : "legacy", connected: false };
  try {
    await c.connect(new sdk.StreamableHTTPClientTransport(new URL(url), { fetch: send }));
    result.connected = true;
    result.negotiatedVersion = c.getNegotiatedProtocolVersion?.();
    result.server = c.getServerVersion?.();
    const listed = await c.listTools();
    result.toolCount = listed.tools.length;
    result.calls = {};
    for (const [name, entry] of Object.entries(spec.tools ?? {})) {
      if (entry.expect) continue; // an expected refusal, already checked above
      try {
        const reply = await c.callTool({ name, arguments: entry.valid });
        result.calls[name] = reply.isError ? "tool-error" : "success";
      } catch (error) {
        result.calls[name] = `threw: ${String(error.message).slice(0, 160)}`;
      }
    }
  } catch (error) {
    result.error = String(error.message).slice(0, 300);
  } finally {
    await c.close().catch(() => {});
  }
  return result;
}

export async function runConformance({
  url,
  spec,
  samples = 5,
  minIntervalMs = 0,
  oversizeBytes = 256 * 1024,
  sdkDir = null,
  environment = "unlabelled",
  sha = null,
}) {
  const stats = { requests: 0, rateLimited: 0 };
  const send = pacedFetch(minIntervalMs, stats);
  const rpc = client(url, send);
  const checks = [];
  const check = (id, status, detail) => checks.push({ id, status, detail });
  const assertCheck = (id, ok, detail, severity = "fail") => check(id, ok ? "pass" : severity, detail);

  // Protocol versions.
  const protocol = {};
  let listVersion = null;
  for (const version of LEGACY) {
    const reply = await rpc("initialize", { protocolVersion: version, capabilities: {}, clientInfo: CLIENT_INFO });
    const negotiated = reply.body?.result?.protocolVersion ?? null;
    protocol[version] = { status: reply.status, negotiated, serverInfo: reply.body?.result?.serverInfo ?? null };
    assertCheck(`protocol.${version}`, negotiated === version, `negotiated ${negotiated ?? `none (HTTP ${reply.status})`}`);
    if (negotiated) listVersion = negotiated;
  }
  const discover = await rpc("server/discover", {}, { version: MODERN });
  const supported = discover.body?.result?.supportedVersions ?? [];
  const modern = supported.includes(MODERN);
  protocol[MODERN] = { status: discover.status, supportedVersions: supported, error: discover.body?.error ?? null };
  assertCheck(`protocol.${MODERN}`, modern, modern ? "server/discover lists it" : `not supported (HTTP ${discover.status})`, "warn");

  const bogus = await rpc("tools/list", {}, { version: "1900-01-01" });
  assertCheck("protocol.unsupported-refused", REFUSED.has(outcome(bogus)), `HTTP ${bogus.status}, ${outcome(bogus)}`, "warn");

  // Tool list.
  const version = listVersion ?? undefined;
  const listed = await rpc("tools/list", {}, { version });
  const tools = listed.body?.result?.tools ?? [];
  assertCheck("list.tools", tools.length > 0, `${tools.length} tools, HTTP ${listed.status}`);
  const names = tools.map((t) => t.name);
  assertCheck("list.unique-names", new Set(names).size === names.length, `${new Set(names).size} unique of ${names.length}`);
  const without = (pred) => tools.filter(pred).map((t) => t.name);
  const gap = (id, list, what, severity) => assertCheck(id, list.length === 0, list.length ? `${what}: ${list.join(", ")}` : "all present", severity);
  gap("list.descriptions", without((t) => !t.description), "no description", "fail");
  gap("list.input-schemas", without((t) => t.inputSchema?.type !== "object"), "no object input schema", "fail");
  gap("list.annotations", without((t) => !t.annotations), "no annotations", "warn");
  gap("list.titles", without((t) => !t.title && !t.annotations?.title), "no title", "warn");
  gap("list.description-length", without((t) => (t.description?.length ?? 0) > DESCRIPTION_LIMIT), `over ${DESCRIPTION_LIMIT} chars`, "warn");
  const listTokens = approxTokens(listed.chars);
  assertCheck("list.size", listTokens <= TOKEN_LIMIT, `about ${listTokens} tokens`, "warn");

  // A tool with no inputs has no invalid call to make; every other tool needs one of each.
  const takesInput = (t) => Object.keys(t.inputSchema?.properties ?? {}).length > 0;
  const uncovered = tools.filter((t) => !spec.tools?.[t.name]?.valid || (takesInput(t) && !spec.tools[t.name].invalid?.length && !spec.tools[t.name].expect)).map((t) => t.name);
  gap("calls.coverage", uncovered, "missing a valid call, or an invalid call for a tool that takes input", "fail");
  const stale = Object.keys(spec.tools ?? {}).filter((n) => !names.includes(n));
  gap("calls.listed", stale, "in the calls file but not listed by the server", "fail");

  // Every tool: valid calls (latency, size) and invalid calls.
  const perTool = {};
  const latencies = [];
  for (const tool of tools) {
    const entry = spec.tools?.[tool.name];
    if (!entry?.valid) continue;
    // "refused": the tool cannot run here (not configured, say) and must say so as an error.
    if (entry.expect === "refused") {
      const reply = await rpc("tools/call", { name: tool.name, arguments: entry.valid }, { version });
      perTool[tool.name] = { valid: "refused", status: reply.status, message: describe(reply), invalid: [] };
      assertCheck(`tool.${tool.name}.refusal`, REFUSED.has(outcome(reply)) && describe(reply) !== "", `${outcome(reply)}: ${describe(reply)}`);
      continue;
    }
    if (entry.expect === "auth-required") {
      const reply = await rpc("tools/call", { name: tool.name, arguments: entry.valid }, { version });
      const challenge = reply.headers.get("www-authenticate");
      const ok = reply.status === 401 && Boolean(challenge) && REFUSED.has(outcome(reply));
      perTool[tool.name] = { valid: "auth-required", status: reply.status, wwwAuthenticate: challenge, message: describe(reply), invalid: [] };
      assertCheck(`tool.${tool.name}.auth-challenge`, ok, `HTTP ${reply.status}, WWW-Authenticate ${challenge ? "present" : "missing"}`);
      continue; // nothing past the auth gate can be tested without an account
    }
    const times = [];
    let last;
    let worst = "success";
    for (let i = 0; i < samples; i++) {
      last = await rpc("tools/call", { name: tool.name, arguments: entry.valid }, { version });
      times.push(last.ms);
      if (outcome(last) !== "success" || !last.body.result.content?.length) worst = outcome(last) === "success" ? "empty-content" : outcome(last);
    }
    latencies.push(...times);
    const tokens = approxTokens(last.chars);
    const row = { valid: worst, samples, medianMs: median(times), maxMs: Math.round(Math.max(...times)), approxTokens: tokens, invalid: [] };
    perTool[tool.name] = row;
    assertCheck(`tool.${tool.name}.valid`, worst === "success", worst === "success" ? "success" : `${worst}: ${describe(last)}`);
    assertCheck(`tool.${tool.name}.size`, tokens <= TOKEN_LIMIT, `about ${tokens} tokens`, "warn");
    for (const [index, bad] of (entry.invalid ?? []).entries()) {
      const reply = await rpc("tools/call", { name: tool.name, arguments: bad.args }, { version });
      const got = outcome(reply);
      row.invalid.push({ note: bad.note, outcome: got, message: describe(reply) });
      assertCheck(`tool.${tool.name}.invalid.${index + 1}`, REFUSED.has(got), `${bad.note}: ${got}`);
    }
  }

  const unknown = await rpc("tools/call", { name: "no_such_tool_conformance", arguments: {} }, { version });
  assertCheck("error.unknown-tool", REFUSED.has(outcome(unknown)), `${outcome(unknown)}: ${describe(unknown)}`);

  // Transport behaviour.
  const transport = {};
  const badAccept = await rpc("tools/list", {}, { version, headers: { accept: "text/html" } });
  transport.wrongAccept = badAccept.status;
  assertCheck("transport.wrong-accept", badAccept.status >= 400 && badAccept.status < 500, `HTTP ${badAccept.status}`, "warn");
  const badOrigin = await rpc("tools/list", {}, { version, headers: { origin: EVIL_ORIGIN } });
  transport.badOrigin = badOrigin.status;
  assertCheck("transport.bad-origin", badOrigin.status === 403, `HTTP ${badOrigin.status}; the spec requires 403`);
  const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { padding: "x".repeat(oversizeBytes) } });
  const oversized = await rpc("tools/list", {}, { version, raw: big });
  transport.oversizedBody = { bytes: big.length, status: oversized.status };
  if (oversized.status >= 500) check("transport.oversized-body", "fail", `HTTP ${oversized.status} for ${big.length} bytes`);
  else assertCheck("transport.oversized-body", oversized.status === 413, `HTTP ${oversized.status} for ${big.length} bytes`, "warn");
  const anonymous = listed.status === 200;
  transport.auth = anonymous ? "none required for tools/list" : { status: listed.status, wwwAuthenticate: listed.headers.get("www-authenticate") };

  // Published descriptions of the tool list.
  const published = [];
  for (const manifest of spec.manifests ?? []) {
    const address = new URL(manifest.path, url).href;
    const res = await send(address, { signal: AbortSignal.timeout(30_000) });
    const doc = res.ok ? await res.json().catch(() => null) : null;
    const advertised = doc && publishedNames(doc, manifest.key);
    if (!advertised) {
      check(`manifest.${manifest.path}`, "fail", `HTTP ${res.status}, no tool list at "${manifest.key}"`);
      continue;
    }
    const missing = names.filter((n) => !advertised.includes(n));
    const extra = advertised.filter((n) => !names.includes(n));
    published.push({ path: manifest.path, advertised: advertised.length, missing, extra });
    // A manifest may name a subset (`partial`); naming a tool the server does not have is always wrong.
    const ok = extra.length === 0 && (manifest.partial || missing.length === 0);
    assertCheck(`manifest.${manifest.path}`, ok, ok ? `${advertised.length} names match` : `missing [${missing.join(", ")}] extra [${extra.join(", ")}]`);
    if (ok && missing.length) check(`manifest.${manifest.path}.subset`, "warn", `names ${advertised.length} of ${names.length} tools`);
  }

  // First-time use: one call with no prior knowledge of ids.
  let firstCall = null;
  if (spec.firstCall) {
    const reply = await rpc("tools/call", { name: spec.firstCall.name, arguments: spec.firstCall.arguments }, { version });
    firstCall = { ...spec.firstCall, outcome: outcome(reply), approxTokens: approxTokens(reply.chars), preview: describe(reply) };
    assertCheck("first-call", outcome(reply) === "success", `${spec.firstCall.name}: ${outcome(reply)}`);
  }

  const officialSdk = [];
  if (sdkDir) {
    for (const mode of modern ? ["legacy", MODERN] : ["legacy"]) {
      const result = await sdkPass({ url, sdkDir, mode, spec, send });
      officialSdk.push(result);
      const bad = Object.entries(result.calls ?? {}).filter(([, v]) => v !== "success");
      assertCheck(`sdk.${result.mode}`, result.connected && !result.error && bad.length === 0, result.error ?? (bad.length ? bad.map(([n, v]) => `${n}: ${v}`).join("; ") : `${result.toolCount} tools, all valid calls succeeded`));
    }
  }

  const count = (status) => checks.filter((c) => c.status === status).length;
  return {
    $comment: "Built on SIP — MCP conformance receipt. Latency is wall clock from this runner, not a benchmark.",
    server: spec.server ?? null,
    url,
    environment,
    sha,
    ranAt: new Date().toISOString(),
    node: process.version,
    verdict: count("fail") ? "FAIL" : "PASS",
    summary: {
      tools: tools.length,
      pass: count("pass"),
      warn: count("warn"),
      fail: count("fail"),
      latencyMs: latencies.length ? { n: latencies.length, median: median(latencies), max: Math.round(Math.max(...latencies)) } : null,
      requests: stats.requests,
      rateLimited: stats.rateLimited,
      minIntervalMs,
    },
    protocol,
    transport,
    published,
    firstCall,
    officialSdk,
    tools: perTool,
    checks,
  };
}

const USAGE = `Usage: node harness/mcp-conformance.mjs --url <mcp endpoint> --calls <calls.json> [options]

  --url <url>              Streamable HTTP endpoint to check
  --calls <file>           valid and invalid calls per tool (see fixtures/mcp-conformance/README.md)
  --out <file>             write the JSON receipt here (default: out/mcp-conformance-<date>.json)
  --env <label>            where the server ran, for example "live" or "local source"
  --sha <sha>              source commit the server was built from, if known
  --samples <n>            valid calls per tool for latency (default 5)
  --min-interval-ms <ms>   minimum gap between requests; use 2500 for a 60/min limit
  --sdk <node_modules>     also connect with the official @modelcontextprotocol/client found there

Exit 0 when no check fails, 1 when one does, 2 on bad arguments.`;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseCli({
    usage: USAGE,
    flags: { "--url": "value", "--calls": "value", "--out": "value", "--env": "value", "--sha": "value", "--samples": "value", "--min-interval-ms": "value", "--sdk": "value" },
  });
  if (!args["--url"] || !args["--calls"]) {
    console.error("error: --url and --calls are required\nRun with --help for usage.");
    process.exit(2);
  }
  const receipt = await runConformance({
    url: args["--url"],
    spec: JSON.parse(readFileSync(args["--calls"], "utf8")),
    environment: args["--env"],
    sha: args["--sha"] ?? null,
    samples: Number(args["--samples"] ?? 5),
    minIntervalMs: Number(args["--min-interval-ms"] ?? 0),
    sdkDir: args["--sdk"] ? resolve(args["--sdk"]) : null,
  });
  const out = resolve(args["--out"] ?? join("out", `mcp-conformance-${receipt.ranAt.replace(/[:.]/g, "-")}.json`));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(receipt, null, 2)}\n`);
  for (const c of receipt.checks) if (c.status !== "pass") console.log(`${c.status.toUpperCase()}  ${c.id}  ${c.detail}`);
  const s = receipt.summary;
  console.log(`\n${receipt.verdict}: ${s.tools} tools, ${s.pass} pass, ${s.warn} warn, ${s.fail} fail. Receipt: ${out}`);
  process.exit(receipt.verdict === "PASS" ? 0 : 1);
}
