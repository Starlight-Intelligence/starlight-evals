// A small Streamable HTTP MCP server for testing harness/mcp-conformance.mjs.
// With no defects it passes every check. Each named defect breaks exactly one behaviour,
// so the test can show that the matching check is able to fail.
import { createServer } from "node:http";

export const DEFECTS = [
  "old-only",
  "accepts-any-version",
  "no-annotations",
  "unknown-id-success",
  "accepts-bad-args",
  "unknown-tool-success",
  "accepts-bad-origin",
  "accepts-any-accept",
  "crashes-on-big-body",
  "stale-manifest",
  "huge-output",
  "auth-without-challenge",
];

const LIBRARY = { "getting-started": "Install, connect, call list_guides." };

export async function createFixtureServer(defects = []) {
  const has = (name) => defects.includes(name);
  const annotations = has("no-annotations") ? {} : { annotations: { readOnlyHint: true, openWorldHint: false } };
  const tools = [
    { name: "list_guides", title: "List guides", description: "List the guide ids this server holds.", inputSchema: { type: "object" }, ...annotations },
    { name: "get_guide", title: "Get a guide", description: "Read one guide by id.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, ...annotations },
    { name: "get_private_note", title: "Get a private note", description: "Needs an account; an anonymous call gets a 401 challenge.", inputSchema: { type: "object" }, ...annotations },
  ];
  const text = (value, isError) => ({ content: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) });
  const supported = ["2025-06-18", "2025-11-25", ...(has("old-only") ? [] : ["2026-07-28"])];

  function call(name, args) {
    if (name === "list_guides") {
      return { result: text(has("huge-output") ? "x".repeat(120_000) : Object.keys(LIBRARY).join("\n")) };
    }
    if (name === "get_guide") {
      if (typeof args?.id !== "string" && !has("accepts-bad-args")) return { error: { code: -32602, message: "id must be a string" } };
      if (!LIBRARY[args?.id]) return { result: text(`Unknown guide id: ${args?.id}. Call list_guides.`, !has("unknown-id-success")) };
      return { result: text(LIBRARY[args.id]) };
    }
    if (name === "get_private_note") return { result: text("Sign in first.", true), needsAuth: true };
    if (has("unknown-tool-success")) return { result: text("ok") };
    return { error: { code: -32602, message: `Unknown tool: ${name}` } };
  }

  const server = createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(body ? JSON.stringify(body) : undefined);
    };
    if (req.method === "GET" && req.url === "/.well-known/mcp.json") {
      return send(200, { tools: has("stale-manifest") ? ["list_guides", "delete_guide"] : ["list_guides", "get_guide", "get_private_note"] });
    }
    if (req.method !== "POST") return send(405);
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      if (raw.length > 65_536) return send(has("crashes-on-big-body") ? 500 : 413);
      if (req.headers.origin && !has("accepts-bad-origin")) return send(403);
      if (!req.headers.accept?.includes("application/json") && !has("accepts-any-accept")) return send(406);
      const msg = JSON.parse(raw.toString("utf8"));
      const reply = (payload) => send(200, { jsonrpc: "2.0", id: msg.id, ...payload });
      const version = req.headers["mcp-protocol-version"];
      if (version && !supported.includes(version) && !has("accepts-any-version")) {
        return send(400, { jsonrpc: "2.0", id: msg.id, error: { code: -32022, message: "Unsupported protocol version", data: { supported } } });
      }
      if (msg.method === "initialize") {
        const asked = msg.params.protocolVersion;
        const protocolVersion = has("old-only") ? "2025-06-18" : supported.includes(asked) ? asked : "2025-11-25";
        return reply({ result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } } });
      }
      if (msg.method === "server/discover" && !has("old-only")) return reply({ result: { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } } });
      if (msg.method === "tools/list") return reply({ result: { tools } });
      if (msg.method === "tools/call") {
        const { needsAuth, ...payload } = call(msg.params.name, msg.params.arguments);
        if (needsAuth) {
          res.writeHead(401, { "content-type": "application/json", ...(has("auth-without-challenge") ? {} : { "www-authenticate": "Bearer" }) });
          return res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...payload }));
        }
        return reply(payload);
      }
      return reply({ error: { code: -32601, message: "Method not found" } });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, close: () => new Promise((r) => server.close(r)) };
}
