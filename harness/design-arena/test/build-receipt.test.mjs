import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateReceipts,
  detectLivingSdkComponents,
  inferHarnessFromBranch,
  normalizeReceipt,
  scrubPrivatePaths,
  upsertReceiptLine,
} from "../record-build-receipt.mjs";

test("inferHarnessFromBranch parses agent/* and direct prefixes", () => {
  assert.equal(inferHarnessFromBranch("agent/gemini/design-lab-arena-sdk"), "gemini");
  assert.equal(inferHarnessFromBranch("agent/claude/nav-refresh"), "claude");
  assert.equal(inferHarnessFromBranch("codex/fix-ci"), "codex");
  assert.equal(inferHarnessFromBranch("feature/plain"), "unknown");
});

test("detectLivingSdkComponents extracts unique components from tsx and registry json", () => {
  const detected = detectLivingSdkComponents([
    "components/living-ui/ArenaSplitComparator.tsx",
    "components/living-ui/GsapChoreographyCard.tsx",
    "public/r/arena-split-comparator.json",
    "public/r/procedural-orbital-hero.json",
    "public/r/registry.json",
    "public/r/agent-bridge.json",
    "app/design-lab/page.tsx",
  ]);
  assert.deepEqual(detected, [
    "ArenaSplitComparator",
    "GsapChoreographyCard",
    "ProceduralOrbitalHero",
  ]);
});

test("scrubPrivatePaths redacts Windows and Unix operator paths while keeping URLs and relative paths", () => {
  const cleaned = scrubPrivatePaths({
    task: "Saved to C:\\Users\\frank\\starlight\\out.json and /Users/frank/work/a.md",
    url: "https://github.com/frankxai/frankx.ai-vercel-website/pull/1569",
    surface: "/design-lab",
    nested: ["components/living-ui/ArenaSplitComparator.tsx", "/home/alice/secret.txt"],
  });
  assert.equal(cleaned.task.includes("C:\\Users"), false);
  assert.equal(cleaned.task.includes("/Users/frank"), false);
  assert.equal(cleaned.url, "https://github.com/frankxai/frankx.ai-vercel-website/pull/1569");
  assert.equal(cleaned.surface, "/design-lab");
  assert.equal(cleaned.nested[0], "components/living-ui/ArenaSplitComparator.tsx");
  assert.equal(cleaned.nested[1], "[redacted-local-path]");
});

test("upsertReceiptLine deduplicates idempotently on repo#pr@headSha", () => {
  const r1 = normalizeReceipt({
    repo: "frankxai/frankx.ai-vercel-website",
    pr: 1569,
    headSha: "d53507e67658354892eb9957fe4f98de6d308fb4",
    branch: "agent/gemini/design-lab-arena-sdk",
    model: "gemini-pro-orchestrator-neon",
    task: "Initial",
    outcome: "open",
  });
  const r2 = normalizeReceipt({
    repo: "frankxai/frankx.ai-vercel-website",
    pr: 1569,
    headSha: "d53507e67658354892eb9957fe4f98de6d308fb4",
    branch: "agent/gemini/design-lab-arena-sdk",
    model: "gemini-pro-orchestrator-neon",
    task: "Updated",
    outcome: "merged",
  });
  const text1 = upsertReceiptLine("", r1);
  const text2 = upsertReceiptLine(text1, r2);
  const lines = text2.trim().split("\n");
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).outcome, "merged");
  assert.equal(JSON.parse(lines[0]).task, "Updated");
});

test("aggregateReceipts groups stats accurately and keeps liftDelta null under small sample size", () => {
  const receipts = [
    normalizeReceipt({
      repo: "frankxai/frankx.ai-vercel-website",
      pr: 1569,
      headSha: "aaa111",
      branch: "agent/gemini/design-lab",
      model: "gemini-pro",
      brand: "frankx",
      sdkComponents: ["ArenaSplitComparator"],
      p2: 3,
      resolved: 3,
      cleanAtHead: true,
      outcome: "merged",
      extraEvalTokens: 0,
    }),
    normalizeReceipt({
      repo: "frankxai/frankx.ai-vercel-website",
      pr: 1570,
      headSha: "bbb222",
      branch: "agent/codex/docs",
      model: "gpt-6.3-astra",
      brand: "frankx",
      sdkComponents: [],
      p1: 1,
      resolved: 0,
      cleanAtHead: false,
      outcome: "open",
      extraEvalTokens: 1200,
    }),
  ];

  const summary = aggregateReceipts(receipts, { generatedAt: "2026-12-27T12:45:00Z" });
  assert.equal(summary.totalReceipts, 2);
  assert.equal(summary.passiveZeroTokenReceipts, 1);
  assert.equal(summary.activeBakeoffReceipts, 1);
  assert.equal(summary.mergedCount, 1);
  assert.equal(summary.sdkAdoption.withSdkCount, 1);
  assert.equal(summary.sdkAdoption.withoutSdkCount, 1);
  assert.equal(summary.sdkAdoption.withSdkCleanRate, 1);
  assert.equal(summary.sdkAdoption.withoutSdkCleanRate, 0);
  assert.equal(summary.sdkAdoption.liftDelta, null);
  assert.equal(summary.byBrand[0].id, "frankx");
  assert.equal(summary.byBrand[0].count, 2);
  assert.equal(summary.byHarness.length, 2);
});
