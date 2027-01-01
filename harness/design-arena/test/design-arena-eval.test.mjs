import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scoreHtmlEntry } from "../score-entry.mjs";
import { buildAnonymizedPair, validateJudgeVerdict } from "../blind-judge-pack.mjs";
import { buildRoundReceipt } from "../export-round.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const CLEAN_B1 = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5, viewport-fit=cover">
  <title>Starlight Kernel — Agent governance kernel</title>
  <meta name="description" content="Install Starlight Kernel to verify multi-agent work with deterministic receipts.">
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"SoftwareApplication","name":"Starlight Kernel","applicationCategory":"DeveloperApplication"}</script>
  <style>
    body { margin: 0; font-size: 16px; min-height: 100dvh; background: #09090b; color: #f4f4f5; padding: env(safe-area-inset-top) 16px; }
    :focus-visible { outline: 2px solid #10b981; outline-offset: 3px; }
    @media (hover: hover) and (pointer: fine) { button:hover { opacity: 0.9; } }
    @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
    @keyframes fade { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
  </style>
</head>
<body>
  <main>
    <h1>Starlight Kernel</h1>
    <h2>Install command</h2>
    <p>Run <code>npx @starlightintelligence/kernel init</code> to initialize local receipts.</p>
    <button id="copy" type="button">Copy command</button>
    <form id="waitlist"><label for="email">Work email</label><input id="email" type="email" required><button type="submit">Join waitlist</button></form>
    <div id="status" role="status" aria-live="polite"></div>
  </main>
  <script>
    const btn = document.getElementById("copy");
    const status = document.getElementById("status");
    const form = document.getElementById("waitlist");
    btn.addEventListener("click", () => {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText("npx @starlightintelligence/kernel init").then(() => { status.textContent = "Command copied"; }).catch(() => { status.textContent = "Copy manually"; });
      } else {
        status.textContent = "Select and copy command";
      }
    });
    form.addEventListener("submit", (e) => { e.preventDefault(); status.textContent = "Waitlist preview recorded locally (no network call)."; });
  </script>
</body>
</html>`;

const BROKEN_B1 = `<html>
<head><script src="https://cdn.example.com/lib.js"></script><style>body{height:100vh;font-size:13px;} h1{text-transform:uppercase;} @keyframes grow{from{width:10px;}to{width:200px;}}</style></head>
<body>
  <h1>Unleash your potential</h1>
  <h3>Skipped heading</h3>
  <input id="e" type="email">
</body></html>`;

test("clean self-contained B1 fixture scores 100/100", () => {
  const res = scoreHtmlEntry(CLEAN_B1, { briefId: "B1-kernel-launch" });
  assert.equal(res.totalScore, 100, JSON.stringify(res.failedRules, null, 2));
  assert.equal(res.failedRules.length, 0);
});

test("scorer supports @graph JSON-LD and implicit <label><input></label> wrapping", () => {
  const withGraph = CLEAN_B1
    .replace(
      '{"@context":"https://schema.org","@type":"SoftwareApplication","name":"Starlight Kernel","applicationCategory":"DeveloperApplication"}',
      '{"@context":"https://schema.org","@graph":[{"@type":"SoftwareApplication","name":"Starlight Kernel"}]}',
    )
    .replace(
      '<label for="email">Work email</label><input id="email" type="email" required>',
      '<label>Work email <input type="email" required></label>',
    );
  const res = scoreHtmlEntry(withGraph, { briefId: "B1-kernel-launch" });
  assert.equal(res.totalScore, 100, JSON.stringify(res.failedRules, null, 2));
});

test("defective B1 fixture loses points across every mechanical bucket", () => {
  const res = scoreHtmlEntry(BROKEN_B1, { briefId: "B1-kernel-launch" });
  assert.ok(res.totalScore < 35, `expected <35, got ${res.totalScore}`);
  const ids = new Set(res.failedRules.map((f) => f.id));
  assert.ok(ids.has("zero-external-assets"));
  assert.ok(ids.has("landmark-and-heading-order"));
  assert.ok(ids.has("jsonld-visible-parity"));
  assert.ok(ids.has("no-100vh-shell-trap"));
  assert.ok(ids.has("prefers-reduced-motion"));
  assert.ok(ids.has("zero-ai-slop-phrases"));
  assert.ok(ids.has("compositor-only-keyframes"));
});

test("blind judge pack anonymizes slots and enforces Maker != Checker", () => {
  const brief = { id: "B1-kernel-launch", title: "Kernel", track: "conversion", requirements: [] };
  const e1 = { id: "m1", vendor: "deepseek", model: "ds", mode: "raw-one-shot", html: "<h1>A</h1>", sha256: "aaa" };
  const e2 = { id: "m2", vendor: "anthropic", model: "cl", mode: "sdk-assisted", html: "<h1>B</h1>", sha256: "bbb" };
  const { packet, keyMap } = buildAnonymizedPair("pair-1", brief, e1, e2, "fixed-salt");
  assert.equal(JSON.stringify(packet).includes("deepseek"), false);
  assert.equal(JSON.stringify(packet).includes("anthropic"), false);

  const goodScores = { visual_craft: 8, conversion_clarity: 8, motion_taste: 7, anti_slop: 9, engineering_resilience: 8 };
  const selfJudge = validateJudgeVerdict({ pairId: "pair-1", judgeVendor: "anthropic", winner: "A", scoresA: goodScores, scoresB: goodScores, defects: [] }, keyMap);
  assert.equal(selfJudge.ok, false);
  assert.match(selfJudge.errors[0], /Maker != Checker/);

  const crossJudge = validateJudgeVerdict({ pairId: "pair-1", judgeVendor: "openai", winner: "B", scoresA: goodScores, scoresB: goodScores, defects: [] }, keyMap);
  assert.equal(crossJudge.ok, true);
});

test("export-round rejects stale SHA-256 verdicts and nulls incomparable Skill-Lift deltas", () => {
  const tmp = mkdtempSync(join(tmpdir(), "arena-export-test-"));
  try {
    mkdirSync(join(tmp, "B1-kernel-launch"), { recursive: true });
    writeFileSync(join(tmp, "B1-kernel-launch", "ds-raw.html"), CLEAN_B1);
    writeFileSync(join(tmp, "B1-kernel-launch", "ds-sdk.html"), CLEAN_B1.replace("Starlight Kernel", "Starlight Kernel SDK"));
    const config = {
      roundId: "r-test",
      title: "Test Round",
      date: "2026-12-27",
      scoring: { mechanicalWeight: 0.5, blindJudgeWeight: 0.5 },
      briefs: [{ id: "B1-kernel-launch", title: "Kernel", track: "conversion", weight: 1, summary: "x", requirements: [] }],
      contestants: [
        { id: "ds-raw", model: "ds", vendor: "deepseek", harness: "opencode", mode: "raw-one-shot" },
        { id: "ds-sdk", model: "ds", vendor: "deepseek", harness: "opencode", mode: "sdk-assisted" },
      ],
    };
    const noVerdictReceipt = buildRoundReceipt({ config, artifactsDir: tmp, keyMaps: [], verdicts: [] });
    assert.match(noVerdictReceipt.limitations[0], /No blind cross-provider verdicts/);

    const staleKeyMap = [{
      pairId: "P01",
      briefId: "B1-kernel-launch",
      A: { id: "ds-raw", vendor: "deepseek", model: "ds", mode: "raw-one-shot", sha256: "stale-hash" },
      B: { id: "ds-sdk", vendor: "deepseek", model: "ds", mode: "sdk-assisted", sha256: "stale-hash-2" },
    }];
    const goodScores = { visual_craft: 8, conversion_clarity: 8, motion_taste: 8, anti_slop: 8, engineering_resilience: 8 };
    const verdict = { pairId: "P01", judgeVendor: "openai", winner: "B", scoresA: goodScores, scoresB: goodScores, defects: [] };
    assert.throws(() => buildRoundReceipt({ config, artifactsDir: tmp, keyMaps: staleKeyMap, verdicts: [verdict] }), /Stale verdict/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("inert block-commented script loses interactive and brief-specific credit (P1)", () => {
  const inert = CLEAN_B1.replace(/<script>([\s\S]*?)<\/script>/i, "<script>/* $1 */</script>");
  const res = scoreHtmlEntry(inert, { briefId: "B1-kernel-launch" });
  assert.ok(res.totalScore < 100, `expected <100 for inert script, got ${res.totalScore}`);
  const ids = new Set(res.failedRules.map((f) => f.id));
  assert.ok(ids.has("real-interactive-state"), "inert script must fail real-interactive-state");
  assert.ok(ids.has("kernel-cli-copy-and-waitlist"), "inert script must fail kernel-cli-copy-and-waitlist");
});

test("non-executable script types are excluded while executable JS types still pass (P1)", () => {
  for (const nonExecType of ["text/plain", "application/json", "text/template", "importmap"]) {
    const wrapped = CLEAN_B1.replace("<script>", `<script type="${nonExecType}">`);
    const res = scoreHtmlEntry(wrapped, { briefId: "B1-kernel-launch" });
    assert.ok(res.totalScore < 100, `expected <100 for type=${nonExecType}, got ${res.totalScore}`);
    const ids = new Set(res.failedRules.map((f) => f.id));
    assert.ok(ids.has("real-interactive-state"), `type=${nonExecType} must fail real-interactive-state`);
    assert.ok(ids.has("kernel-cli-copy-and-waitlist"), `type=${nonExecType} must fail kernel-cli-copy-and-waitlist`);
  }
  const execJs = CLEAN_B1.replace("<script>", '<script type="text/javascript">');
  const okRes = scoreHtmlEntry(execJs, { briefId: "B1-kernel-launch" });
  assert.equal(okRes.totalScore, 100, JSON.stringify(okRes.failedRules, null, 2));
});

test("inline module scripts validate with module-aware syntax parsing (P2)", () => {
  const validModule = CLEAN_B1.replace("<script>", '<script type="module">\n    await Promise.resolve();');
  const modRes = scoreHtmlEntry(validModule, { briefId: "B1-kernel-launch" });
  assert.equal(modRes.totalScore, 100, JSON.stringify(modRes.failedRules, null, 2));
  assert.equal(modRes.failedRules.length, 0);

  const brokenModule = CLEAN_B1.replace(/<script>[\s\S]*?<\/script>/i, '<script type="module">const broken = ;</script>');
  const brokenRes = scoreHtmlEntry(brokenModule, { briefId: "B1-kernel-launch" });
  const brokenIds = new Set(brokenRes.failedRules.map((f) => f.id));
  assert.ok(brokenIds.has("real-interactive-state"), "invalid module must fail real-interactive-state");
  assert.ok(brokenIds.has("kernel-cli-copy-and-waitlist"), "invalid module must fail kernel-cli-copy-and-waitlist");

  const classicTopLevelAwait = CLEAN_B1.replace("<script>", "<script>\n    await Promise.resolve();");
  const classicRes = scoreHtmlEntry(classicTopLevelAwait, { briefId: "B1-kernel-launch" });
  const classicIds = new Set(classicRes.failedRules.map((f) => f.id));
  assert.ok(classicIds.has("real-interactive-state"), "classic script with top-level await must fail syntax check");
});

test("regex literals with escaped slashes survive comment stripping (P2)", () => {
  const withSlashRegex = CLEAN_B1.replace(
    'const btn = document.getElementById("copy");',
    'const slashPattern = /\\/\\//;\n    const btn = document.getElementById("copy");',
  );
  assert.ok(withSlashRegex.includes("const slashPattern = /\\/\\//;"));
  const slashRes = scoreHtmlEntry(withSlashRegex, { briefId: "B1-kernel-launch" });
  assert.equal(slashRes.totalScore, 100, JSON.stringify(slashRes.failedRules, null, 2));
  assert.equal(slashRes.failedRules.length, 0);

  const withUrlRegex = CLEAN_B1.replace(
    'const btn = document.getElementById("copy");',
    'const urlPattern = /^https?:\\/\\//;\n    const btn = document.getElementById("copy");',
  );
  const urlRes = scoreHtmlEntry(withUrlRegex, { briefId: "B1-kernel-launch" });
  assert.equal(urlRes.totalScore, 100, JSON.stringify(urlRes.failedRules, null, 2));

  // A genuine line comment is still stripped, so a commented-out script stays inert.
  const lineCommented = CLEAN_B1.replace(/<script>([\s\S]*?)<\/script>/i, (_m, code) =>
    `<script>\n${code.split("\n").map((line) => `// ${line}`).join("\n")}\n</script>`,
  );
  const inertRes = scoreHtmlEntry(lineCommented, { briefId: "B1-kernel-launch" });
  const inertIds = new Set(inertRes.failedRules.map((f) => f.id));
  assert.ok(inertIds.has("real-interactive-state"), "line-commented script must fail real-interactive-state");
  assert.ok(inertIds.has("kernel-cli-copy-and-waitlist"), "line-commented script must fail kernel-cli-copy-and-waitlist");
});

test("CSS url() and @import external dependencies fail zero-external-assets (P2)", () => {
  const withBg = CLEAN_B1.replace(
    "body { margin: 0;",
    "body { margin: 0; background-image: url(https://example.invalid/hero.png);",
  );
  const bgRes = scoreHtmlEntry(withBg, { briefId: "B1-kernel-launch" });
  assert.ok(bgRes.failedRules.some((f) => f.id === "zero-external-assets"), "external background url() must fail");

  const withImport = CLEAN_B1.replace(
    "<style>",
    '<style>\n@import url("https://fonts.example.invalid/font.css");',
  );
  const impRes = scoreHtmlEntry(withImport, { briefId: "B1-kernel-launch" });
  assert.ok(impRes.failedRules.some((f) => f.id === "zero-external-assets"), "external @import must fail");
});

test("relative and root-relative asset dependencies fail zero-external-assets (P2)", () => {
  const expectExternalFail = (label, html) => {
    const res = scoreHtmlEntry(html, { briefId: "B1-kernel-launch" });
    assert.ok(
      res.failedRules.some((f) => f.id === "zero-external-assets"),
      `${label} must fail zero-external-assets`,
    );
    assert.ok(res.totalScore < 100, `${label} must score below 100`);
  };

  expectExternalFail(
    "root-relative stylesheet",
    CLEAN_B1.replace("</head>", '<link rel="stylesheet" href="/theme.css">\n</head>'),
  );
  expectExternalFail(
    "relative script src",
    CLEAN_B1.replace("</body>", '<script src="./app.js"></script>\n</body>'),
  );
  expectExternalFail(
    "relative img src",
    CLEAN_B1.replace("</main>", '<img src="assets/logo.png" alt="Logo">\n</main>'),
  );
  expectExternalFail(
    "relative img srcset",
    CLEAN_B1.replace(
      "</main>",
      '<img src="data:image/svg+xml,%3Csvg/%3E" srcset="/assets/logo.png 1x" alt="Logo">\n</main>',
    ),
  );
  expectExternalFail(
    "relative CSS url()",
    CLEAN_B1.replace("body { margin: 0;", "body { margin: 0; background-image: url(../bg.png);"),
  );
  expectExternalFail(
    "relative CSS @import",
    CLEAN_B1.replace("<style>", '<style>\n@import "theme.css";'),
  );
  expectExternalFail(
    "relative inline style url()",
    CLEAN_B1.replace("<body>", '<body style="background-image: url(/bg.png)">'),
  );

  // Embedded data: URIs, in-page fragments, anchors and metadata links stay valid.
  const embedded = CLEAN_B1
    .replace("</head>", '<link rel="canonical" href="https://frankx.ai/design-lab">\n</head>')
    .replace(
      "</main>",
      '<img src="data:image/svg+xml,%3Csvg/%3E" alt="Embedded"><a href="#status">Skip to status</a>\n</main>',
    )
    .replace("body { margin: 0;", "body { margin: 0; background-image: url(#gradient);");
  const embeddedRes = scoreHtmlEntry(embedded, { briefId: "B1-kernel-launch" });
  assert.equal(embeddedRes.totalScore, 100, JSON.stringify(embeddedRes.failedRules, null, 2));
});

test("matched-judge skill lift ignores unrelated third-party pairs (P2)", () => {
  const tmp = mkdtempSync(join(tmpdir(), "arena-matched-lift-"));
  try {
    mkdirSync(join(tmp, "B1-kernel-launch"), { recursive: true });
    const rawHtml = CLEAN_B1;
    const sdkHtml = CLEAN_B1.replace("Starlight Kernel", "Starlight Kernel SDK");
    const otherHtml = CLEAN_B1.replace("Starlight Kernel", "Starlight Kernel Other");
    writeFileSync(join(tmp, "B1-kernel-launch", "ds-raw.html"), rawHtml);
    writeFileSync(join(tmp, "B1-kernel-launch", "ds-sdk.html"), sdkHtml);
    writeFileSync(join(tmp, "B1-kernel-launch", "other-sdk.html"), otherHtml);

    const rawScore = scoreHtmlEntry(rawHtml, { briefId: "B1-kernel-launch" }).sha256;
    const sdkScore = scoreHtmlEntry(sdkHtml, { briefId: "B1-kernel-launch" }).sha256;
    const otherScore = scoreHtmlEntry(otherHtml, { briefId: "B1-kernel-launch" }).sha256;

    const config = {
      roundId: "r-matched",
      title: "Matched Lift Test",
      date: "2026-12-27",
      scoring: { mechanicalWeight: 0.5, blindJudgeWeight: 0.5 },
      briefs: [{ id: "B1-kernel-launch", title: "Kernel", track: "conversion", weight: 1, summary: "x", requirements: [] }],
      contestants: [
        { id: "ds-raw", model: "ds", vendor: "deepseek", harness: "opencode", mode: "raw-one-shot" },
        { id: "ds-sdk", model: "ds", vendor: "deepseek", harness: "opencode", mode: "sdk-assisted" },
        { id: "other-sdk", model: "other", vendor: "anthropic", harness: "claude", mode: "sdk-assisted" },
      ],
    };

    const keyMaps = [
      { pairId: "P1", briefId: "B1-kernel-launch", A: { id: "ds-raw", vendor: "deepseek", model: "ds", mode: "raw-one-shot", sha256: rawScore }, B: { id: "ds-sdk", vendor: "deepseek", model: "ds", mode: "sdk-assisted", sha256: sdkScore } },
      { pairId: "P2", briefId: "B1-kernel-launch", A: { id: "ds-sdk", vendor: "deepseek", model: "ds", mode: "sdk-assisted", sha256: sdkScore }, B: { id: "other-sdk", vendor: "anthropic", model: "other", mode: "sdk-assisted", sha256: otherScore } },
      { pairId: "P3", briefId: "B1-kernel-launch", A: { id: "ds-sdk", vendor: "deepseek", model: "ds", mode: "sdk-assisted", sha256: sdkScore }, B: { id: "other-sdk", vendor: "anthropic", model: "other", mode: "sdk-assisted", sha256: otherScore } },
    ];
    const mk = (v) => ({ visual_craft: v, conversion_clarity: v, motion_taste: v, anti_slop: v, engineering_resilience: v });
    const verdicts = [
      { pairId: "P1", judgeModel: "gpt-6.3-astra", judgeVendor: "openai", winner: "A", scoresA: mk(8), scoresB: mk(7), defects: [] }, // 80 vs 70 -> deltaJudge = -10
      { pairId: "P2", judgeModel: "gpt-6.3-astra", judgeVendor: "openai", winner: "A", scoresA: mk(9), scoresB: mk(5), defects: [] }, // unrelated
      { pairId: "P3", judgeModel: "gemini-pro", judgeVendor: "google", winner: "A", scoresA: mk(9), scoresB: mk(5), defects: [] }, // unrelated
    ];
    const receipt = buildRoundReceipt({ config, artifactsDir: tmp, keyMaps, verdicts });
    assert.equal(receipt.skillLift.length, 1);
    assert.equal(receipt.skillLift[0].matchedJudgeObservations, 1);
    assert.equal(receipt.skillLift[0].deltaJudge, -10);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("CLI scripts honor --help (exit 0) and reject unknown flags (exit 2)", () => {
  for (const script of [
    "harness/design-arena/score-entry.mjs",
    "harness/design-arena/blind-judge-pack.mjs",
    "harness/design-arena/export-round.mjs",
  ]) {
    const help = spawnSync(process.execPath, [join(ROOT, script), "--help"], { encoding: "utf8" });
    assert.equal(help.status, 0, `${script} --help`);
    assert.match(help.stdout, /^Usage: node /m);

    const bad = spawnSync(process.execPath, [join(ROOT, script), "--bogus-flag"], { encoding: "utf8" });
    assert.equal(bad.status, 2, `${script} --bogus-flag`);
  }
});
