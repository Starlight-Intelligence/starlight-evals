// The conformance runner against its own fixture server: the clean server passes every
// check, and each deliberate defect trips the check meant to catch it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createFixtureServer, DEFECTS } from "../fixtures/mcp-conformance/fixture-server.mjs";
import { runConformance } from "./mcp-conformance.mjs";

const spec = JSON.parse(readFileSync(new URL("../fixtures/mcp-conformance/fixture.calls.json", import.meta.url), "utf8"));

async function run(defects, calls = spec) {
  const server = await createFixtureServer(defects);
  try {
    return await runConformance({ url: server.url, spec: calls, samples: 2, oversizeBytes: 100_000 });
  } finally {
    await server.close();
  }
}
const statusOf = (receipt, id) => receipt.checks.find((c) => c.id === id)?.status;

test("a server with no defects passes every check", async () => {
  const receipt = await run([]);
  assert.deepEqual(receipt.checks.filter((c) => c.status !== "pass"), []);
  assert.equal(receipt.verdict, "PASS");
  assert.equal(receipt.summary.tools, 3);
  assert.equal(receipt.summary.latencyMs.n, 4);
});

// defect -> [check that must report it, severity]
const EXPECTED = {
  "old-only": ["protocol.2025-11-25", "fail"],
  "accepts-any-version": ["protocol.unsupported-refused", "warn"],
  "no-annotations": ["list.annotations", "warn"],
  "unknown-id-success": ["tool.get_guide.invalid.2", "fail"],
  // Alone, a missing id still ends in the unknown-id refusal; see the combined test below.
  "accepts-bad-args": null,
  "unknown-tool-success": ["error.unknown-tool", "fail"],
  "accepts-bad-origin": ["transport.bad-origin", "fail"],
  "accepts-any-accept": ["transport.wrong-accept", "warn"],
  "crashes-on-big-body": ["transport.oversized-body", "fail"],
  "stale-manifest": ["manifest./.well-known/mcp.json", "fail"],
  "huge-output": ["tool.list_guides.size", "warn"],
  "auth-without-challenge": ["tool.get_private_note.auth-challenge", "fail"],
};

test("every defect the fixture offers has an expectation", () => {
  assert.deepEqual(Object.keys(EXPECTED).sort(), [...DEFECTS].sort());
});

for (const [defect, expected] of Object.entries(EXPECTED)) {
  if (!expected) continue;
  const [id, status] = expected;
  test(`${defect} is reported by ${id}`, async () => {
    const receipt = await run([defect]);
    assert.equal(statusOf(receipt, id), status);
    assert.equal(receipt.verdict, status === "fail" ? "FAIL" : "PASS");
  });
}

test("a server that silently accepts bad arguments fails the invalid call", async () => {
  const receipt = await run(["accepts-bad-args", "unknown-id-success"]);
  assert.equal(statusOf(receipt, "tool.get_guide.invalid.1"), "fail");
});

test("a calls file that skips a tool, or names one the server lacks, fails", async () => {
  const calls = { ...spec, tools: { list_guides: spec.tools.list_guides, gone_tool: { valid: {} } } };
  const receipt = await run([], calls);
  assert.equal(statusOf(receipt, "calls.coverage"), "fail");
  assert.equal(statusOf(receipt, "calls.listed"), "fail");
});

test("an expected refusal passes only when the tool really refuses with a message", async () => {
  const tools = { ...spec.tools, get_private_note: { valid: {}, expect: "refused" }, list_guides: { valid: {}, expect: "refused" } };
  const receipt = await run([], { ...spec, tools });
  assert.equal(statusOf(receipt, "tool.get_private_note.refusal"), "pass");
  assert.equal(statusOf(receipt, "tool.list_guides.refusal"), "fail");
});

test("latency does not include the wait that pacing adds", async () => {
  const server = await createFixtureServer();
  try {
    const receipt = await runConformance({ url: server.url, spec, samples: 2, minIntervalMs: 120, oversizeBytes: 100_000 });
    assert.ok(receipt.summary.latencyMs.median < 100, `median ${receipt.summary.latencyMs.median} ms`);
  } finally {
    await server.close();
  }
});

test("the command line rejects missing arguments with exit 2", () => {
  const r = spawnSync(process.execPath, [new URL("./mcp-conformance.mjs", import.meta.url).pathname], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--url and --calls are required/);
});
