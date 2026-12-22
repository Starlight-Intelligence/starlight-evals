# MCP conformance check

**Problem.** Someone adds an MCP server to their client. It has to connect, list its tools,
refuse bad input in a way the model can see, and match what the server's own pages say.
A unit test inside the server does not show that.

## Run

```sh
node harness/mcp-conformance.mjs \
  --url https://example.com/mcp \
  --calls fixtures/mcp-conformance/targets/<server>.calls.json \
  --env "live" --min-interval-ms 2500 \
  --out out/receipt.json
```

Node 22+, no dependencies. Behind an HTTPS proxy, set `NODE_USE_ENV_PROXY=1`. To also drive the official client, install
`@modelcontextprotocol/client` in a directory outside this repository and pass
`--sdk <that directory>/node_modules`. `npm run eval:mcp -- --help` lists every option.

## Calls file

```json
{
  "server": "name",
  "tools": {
    "get_guide": { "valid": { "id": "start" }, "invalid": [{ "note": "unknown id", "args": { "id": "nope" } }] },
    "get_account": { "valid": {}, "expect": "auth-required" }
  },
  "manifests": [{ "path": "/.well-known/mcp.json", "key": "tools", "partial": false }],
  "firstCall": { "name": "list_guides", "arguments": {} }
}
```

`expect: "auth-required"` needs HTTP 401 with `WWW-Authenticate`. `expect: "refused"` needs
an error with a message, for a tool that cannot run in the environment under test.

`fixture.calls.json` and `fixture-server.mjs` are the worked example. The test starts the
fixture with no defects (every check passes) and then with one defect at a time:

```sh
node --test harness/mcp-conformance.test.mjs
```

## Receipts from 2026-12-22

`rounds/mcp-conformance-2026-12-22-*.json`. Each names its URL, environment and source sha.
`rounds/skill-install-2026-12-22.json` records the published `npx skills add` command for one
skill from each of the six repositories in the Starlight skills catalog.

## Limits

- Checks behaviour over Streamable HTTP only. No stdio, no OAuth flow, no signed-in calls.
- Invalid calls are the ones the calls file lists. Passing says nothing about other inputs.
- Latency is wall clock from the machine that ran it, a handful of samples, no load.
- Token counts are characters divided by four.
- The bad-Origin check sends one foreign origin.
- This lives in a mirror repository. The method should be ported to
  Starlight-Intelligence-System if it becomes a lane (see `AGENTS.md`); it is not one yet.

**Maintenance owner:** Frank Riemer; change here, not in copies.
