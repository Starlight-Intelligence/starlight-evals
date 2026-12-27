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
      reviewer: "codex",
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
      reviewer: "opencode",
      p1: 1,
      resolved: 0,
      cleanAtHead: false,
      outcome: "open",
      extraEvalTokens: 1200,
    }),
  ];

  const summary = aggregateReceipts(receipts, { generatedAt: "2026-12-27T12:45:00Z" });
  assert.equal(summary.totalReceipts, 2);
  assert.equal(summary.reviewedCount, 2);
  assert.equal(summary.unreviewedCount, 0);
  assert.equal(summary.passiveZeroTokenReceipts, 1);
  assert.equal(summary.activeBakeoffReceipts, 1);
  assert.equal(summary.mergedCount, 1);
  assert.equal(summary.sdkAdoption.withSdkCount, 1);
  assert.equal(summary.sdkAdoption.withoutSdkCount, 1);
  assert.equal(summary.sdkAdoption.withSdkReviewedCount, 1);
  assert.equal(summary.sdkAdoption.withoutSdkReviewedCount, 1);
  assert.equal(summary.sdkAdoption.withSdkCleanRate, 1);
  assert.equal(summary.sdkAdoption.withoutSdkCleanRate, 0);
  assert.equal(summary.sdkAdoption.liftDelta, null);
  assert.equal(summary.byBrand[0].id, "frankx");
  assert.equal(summary.byBrand[0].count, 2);
  assert.equal(summary.byHarness.length, 2);
});

test("unreviewed receipts stay unreviewed and are excluded from clean-rate denominators (P1)", () => {
  const noReviewFlags = normalizeReceipt({
    repo: "frankxai/frankx.ai-vercel-website",
    pr: 1600,
    headSha: "ccc333",
    branch: "agent/gemini/unreviewed",
    model: "gemini-pro",
    sdkComponents: ["ArenaSplitComparator"],
    outcome: "merged",
  });
  assert.equal(noReviewFlags.review.reviewer, "unknown");
  assert.equal(noReviewFlags.review.status, "unreviewed");
  assert.equal(noReviewFlags.review.cleanAtHead, null);

  const unknownReviewerCleanClaim = normalizeReceipt({
    repo: "frankxai/frankx.ai-vercel-website",
    pr: 1601,
    headSha: "ddd444",
    branch: "agent/gemini/unreviewed-2",
    model: "gemini-pro",
    sdkComponents: ["ArenaSplitComparator"],
    cleanAtHead: true,
    outcome: "merged",
  });
  assert.equal(unknownReviewerCleanClaim.review.status, "unreviewed");
  assert.equal(unknownReviewerCleanClaim.review.cleanAtHead, null);

  const reviewedSdk = normalizeReceipt({
    repo: "frankxai/frankx.ai-vercel-website",
    pr: 1602,
    headSha: "eee555",
    branch: "agent/gemini/reviewed-sdk",
    model: "gemini-pro",
    sdkComponents: ["ArenaSplitComparator"],
    reviewer: "codex",
    p0: 0,
    p1: 0,
    p2: 0,
    resolved: 0,
    outcome: "merged",
  });
  assert.equal(reviewedSdk.review.status, "clean");
  assert.equal(reviewedSdk.review.cleanAtHead, true);

  // Legacy persisted row claiming cleanAtHead: true with reviewer "unknown" must also be excluded
  const legacyUnknown = {
    ...noReviewFlags,
    key: "frankxai/frankx.ai-vercel-website#1603@fff666",
    pr: 1603,
    headSha: "fff666",
    sdkComponents: [],
    review: { reviewer: "unknown", p0: 0, p1: 0, p2: 0, resolved: 0, cleanAtHead: true },
  };

  const summary = aggregateReceipts([noReviewFlags, unknownReviewerCleanClaim, reviewedSdk, legacyUnknown], {
    generatedAt: "2026-12-27T13:10:00Z",
  });
  assert.equal(summary.totalReceipts, 4);
  assert.equal(summary.reviewedCount, 1);
  assert.equal(summary.unreviewedCount, 3);
  assert.equal(summary.sdkAdoption.withSdkCount, 3);
  assert.equal(summary.sdkAdoption.withSdkReviewedCount, 1);
  assert.equal(summary.sdkAdoption.withSdkCleanRate, 1);
  assert.equal(summary.sdkAdoption.withoutSdkCount, 1);
  assert.equal(summary.sdkAdoption.withoutSdkReviewedCount, 0);
  assert.equal(summary.sdkAdoption.withoutSdkCleanRate, null);
  assert.equal(summary.sdkAdoption.liftDelta, null);
  assert.equal(summary.byModel[0].reviewedCount, 1);
  assert.equal(summary.byModel[0].cleanAtHeadCount, 1);
});

test("resolved P0 and P1 findings infer cleanAtHead consistently with P2 (P2)", () => {
  const p1Resolved = normalizeReceipt({
    repo: "frankxai/frankx.ai-vercel-website",
    pr: 1700,
    headSha: "111aaa",
    branch: "agent/gemini/p1-resolved",
    model: "gemini-pro",
    reviewer: "codex",
    p1: 1,
    resolved: 1,
    outcome: "merged",
  });
  assert.equal(p1Resolved.review.cleanAtHead, true);
  assert.equal(p1Resolved.review.status, "clean");

  const allResolved = normalizeReceipt({
    repo: "frankxai/frankx.ai-vercel-website",
    pr: 1701,
    headSha: "222bbb",
    branch: "agent/gemini/all-resolved",
    model: "gemini-pro",
    reviewer: "codex",
    p0: 1,
    p1: 1,
    p2: 1,
    resolved: 3,
    outcome: "merged",
  });
  assert.equal(allResolved.review.cleanAtHead, true);
  assert.equal(allResolved.review.status, "clean");

  const p1Open = normalizeReceipt({
    repo: "frankxai/frankx.ai-vercel-website",
    pr: 1702,
    headSha: "333ccc",
    branch: "agent/gemini/p1-open",
    model: "gemini-pro",
    reviewer: "codex",
    p1: 1,
    resolved: 0,
    outcome: "open",
  });
  assert.equal(p1Open.review.cleanAtHead, false);
  assert.equal(p1Open.review.status, "findings_open");

  const p0Partial = normalizeReceipt({
    repo: "frankxai/frankx.ai-vercel-website",
    pr: 1703,
    headSha: "444ddd",
    branch: "agent/gemini/p0-partial",
    model: "gemini-pro",
    reviewer: "codex",
    p0: 1,
    p2: 1,
    resolved: 1,
    outcome: "open",
  });
  assert.equal(p0Partial.review.cleanAtHead, false);
  assert.equal(p0Partial.review.status, "findings_open");
});
