#!/usr/bin/env node
// Zero-extra-token passive production telemetry harvester for the Web Craft Arena.
// Captures build receipts from PRs already shipped during normal execution and aggregates
// model, harness, brand, and Living UI SDK signals without making any LLM calls.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseCli } from "../cli.mjs";

const USAGE = `Usage:
  node harness/design-arena/record-build-receipt.mjs record [options]
  node harness/design-arena/record-build-receipt.mjs aggregate --in <receipts.jsonl> --out <summary.json> [--round <round.json>]

Record flags:
  --repo <owner/name>        Repository (required)
  --pr <number>              Pull request number (required)
  --from-gh                  Read PR metadata, files, and check rollup via gh CLI (read-only)
  --head-sha <sha>           Commit SHA (auto-filled by --from-gh)
  --branch <name>            Head branch name (auto-filled by --from-gh)
  --model <id>               Model ID that produced the change
  --harness <name>           Agent harness (auto-inferred from branch when omitted)
  --brand <id>               Brand identifier (default: "starlight")
  --surface <path>           Public route or surface (e.g. "/design-lab")
  --task <text>              Short task summary (auto-filled by --from-gh title)
  --outcome <state>          merged | open | closed | reverted
  --sdk-components <csv>     Comma-separated Living UI SDK components (auto-detected from files)
  --p0 <n>                   Review P0 finding count (default: 0)
  --p1 <n>                   Review P1 finding count (default: 0)
  --p2 <n>                   Review P2 finding count (default: 0)
  --resolved <n>             Resolved finding count (default: 0)
  --reviewer <label>         Independent reviewer harness/provider label (required for clean-head metrics)
  --clean-at-head <bool>     true | false (requires --reviewer; unreviewed builds record cleanAtHead: null)
  --extra-eval-tokens <n>    Extra LLM tokens spent solely on eval (default: 0)
  --out <path>               JSONL output path (default: harness/design-arena/telemetry/build-receipts.jsonl)
  -h, --help                 Show this help text and exit 0`;

const PRIVATE_PATH_RE = /(?:(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"'`]+|(?<![A-Za-z0-9:])\/(?:Users|home)\/[^\s"'`]+)/gu;
const LIVING_TSX_RE = /(?:^|\/)components\/living-ui\/([A-Za-z0-9_-]+)\.tsx$/u;
const REGISTRY_JSON_RE = /(?:^|\/)public\/r\/([a-z0-9-]+)\.json$/u;
const NON_LIVING_REGISTRY = new Set([
  "registry",
  "agent-bridge",
  "agent-ready-flagship",
  "obsidian-funnel-stage",
  "sovereign-ops-workbench",
]);

function kebabToPascal(slug) {
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join("");
}

export function inferHarnessFromBranch(branch) {
  const b = String(branch || "").trim();
  const agentMatch = /^agent\/([a-z0-9-]+)\//i.exec(b);
  if (agentMatch) return agentMatch[1].toLowerCase();
  const prefixMatch = /^(codex|claude|gemini|antigravity|opencode|hermes|grok)\//i.exec(b);
  if (prefixMatch) return prefixMatch[1].toLowerCase();
  return "unknown";
}

export function detectLivingSdkComponents(filePaths = []) {
  const found = new Set();
  for (const raw of filePaths) {
    const p = String(raw || "").replaceAll("\\", "/");
    const tsx = LIVING_TSX_RE.exec(p);
    if (tsx) {
      found.add(tsx[1]);
      continue;
    }
    const reg = REGISTRY_JSON_RE.exec(p);
    if (reg && !NON_LIVING_REGISTRY.has(reg[1])) {
      found.add(kebabToPascal(reg[1]));
    }
  }
  return [...found].sort();
}

export function scrubPrivatePaths(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.replace(PRIVATE_PATH_RE, "[redacted-local-path]");
  }
  if (Array.isArray(value)) {
    return value.map(scrubPrivatePaths);
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = scrubPrivatePaths(v);
    }
    return out;
  }
  return value;
}

function toInt(val, fallback = 0) {
  if (val === undefined || val === null || val === "") return fallback;
  const n = Number.parseInt(String(val), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function toOptionalBool(val) {
  if (typeof val === "boolean") return val;
  if (val === undefined || val === null || val === "") return null;
  const s = String(val).trim().toLowerCase();
  if (["true", "1", "yes"].includes(s)) return true;
  if (["false", "0", "no"].includes(s)) return false;
  return null;
}

function getReviewOutcome(r) {
  const reviewer = String(r?.review?.reviewer || "unknown").trim().toLowerCase();
  if (!reviewer || reviewer === "unknown") return null;
  if (r?.review?.status === "unreviewed") return null;
  if (typeof r?.review?.cleanAtHead === "boolean") return r.review.cleanAtHead;
  return null;
}

function summarizeChecks(rollup = []) {
  const states = { ci: "unknown", editorial: "unknown", design: "unknown" };
  for (const item of rollup) {
    const name = String(item.name || item.context || "").toLowerCase();
    const raw = String(item.conclusion || item.state || "").toLowerCase();
    const status = ["success", "pass"].includes(raw)
      ? "pass"
      : ["failure", "error", "fail"].includes(raw)
        ? "fail"
        : raw || "unknown";
    if (name === "ci") states.ci = status;
    if (name.includes("editorial-contract")) states.editorial = status;
    if (name.includes("design-contract")) states.design = status;
  }
  return states;
}

export function normalizeReceipt(raw) {
  const repo = String(raw.repo || "").trim();
  const pr = toInt(raw.pr, 0);
  const headSha = String(raw.headSha || "").trim().toLowerCase();
  if (!repo || !pr || !headSha) {
    throw new Error("Receipt requires non-empty repo, pr (> 0), and headSha");
  }
  const branch = String(raw.branch || "").trim();
  const harness = String(raw.harness || "").trim().toLowerCase() || inferHarnessFromBranch(branch);
  const p0 = toInt(raw.review?.p0 ?? raw.p0, 0);
  const p1 = toInt(raw.review?.p1 ?? raw.p1, 0);
  const p2 = toInt(raw.review?.p2 ?? raw.p2, 0);
  const resolved = toInt(raw.review?.resolved ?? raw.resolved, 0);
  const extraEvalTokens = toInt(raw.extraEvalTokens, 0);
  const sdkComponents = Array.isArray(raw.sdkComponents)
    ? [...new Set(raw.sdkComponents.map((s) => String(s).trim()).filter(Boolean))].sort()
    : [];
  const reviewer = String(raw.review?.reviewer || raw.reviewer || "unknown").trim() || "unknown";
  const hasKnownReviewer = reviewer.toLowerCase() !== "unknown";
  const explicitClean = toOptionalBool(raw.review?.cleanAtHead ?? raw.cleanAtHead);
  const hasExplicitCounts = [
    raw.review?.p0,
    raw.p0,
    raw.review?.p1,
    raw.p1,
    raw.review?.p2,
    raw.p2,
    raw.review?.resolved,
    raw.resolved,
  ].some((v) => v !== undefined && v !== null && v !== "");
  const hasReviewEvidence = hasKnownReviewer && (explicitClean !== null || hasExplicitCounts);
  const totalFindings = p0 + p1 + p2;
  const cleanAtHead = hasReviewEvidence
    ? (explicitClean !== null ? explicitClean : resolved >= totalFindings)
    : null;
  const reviewStatus = cleanAtHead === null ? "unreviewed" : cleanAtHead ? "clean" : "findings_open";
  const receipt = {
    schemaVersion: "starlight.design-arena-receipt.v1",
    key: `${repo}#${pr}@${headSha}`,
    capturedAt: raw.capturedAt || new Date().toISOString(),
    repo,
    pr,
    url: raw.url || `https://github.com/${repo}/pull/${pr}`,
    headSha,
    branch,
    model: String(raw.model || "unknown").trim(),
    harness,
    brand: String(raw.brand || "starlight").trim().toLowerCase(),
    surface: String(raw.surface || "/").trim(),
    task: String(raw.task || "").trim(),
    outcome: String(raw.outcome || "open").trim().toLowerCase(),
    mergedAt: raw.mergedAt || null,
    changedFiles: toInt(raw.changedFiles, 0),
    additions: toInt(raw.additions, 0),
    deletions: toInt(raw.deletions, 0),
    sdkComponents,
    checks: {
      ci: String(raw.checks?.ci || raw.ci || "unknown").toLowerCase(),
      editorial: String(raw.checks?.editorial || raw.editorial || "unknown").toLowerCase(),
      design: String(raw.checks?.design || raw.design || "unknown").toLowerCase(),
    },
    review: {
      reviewer,
      status: reviewStatus,
      p0,
      p1,
      p2,
      resolved,
      cleanAtHead,
    },
    captureMode: extraEvalTokens === 0 ? "passive-production" : "active-bakeoff",
    extraEvalTokens,
  };
  return scrubPrivatePaths(receipt);
}

export function upsertReceiptLine(existingText, receipt) {
  const lines = String(existingText || "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const kept = [];
  let replaced = false;
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      if (parsed && parsed.key === receipt.key) {
        kept.push(JSON.stringify(receipt));
        replaced = true;
        continue;
      }
    } catch {
      // Preserve non-JSON lines untouched rather than silently dropping data.
    }
    kept.push(line);
  }
  if (!replaced) kept.push(JSON.stringify(receipt));
  return kept.join("\n") + "\n";
}

function groupStats(receipts, keyFn) {
  const map = new Map();
  for (const r of receipts) {
    const key = keyFn(r);
    if (!map.has(key)) {
      map.set(key, {
        id: key,
        count: 0,
        mergedCount: 0,
        reviewedCount: 0,
        cleanAtHeadCount: 0,
        sdkUsedCount: 0,
        totalFindings: { p0: 0, p1: 0, p2: 0 },
        extraEvalTokens: 0,
      });
    }
    const bucket = map.get(key);
    bucket.count += 1;
    if (r.outcome === "merged") bucket.mergedCount += 1;
    const reviewOutcome = getReviewOutcome(r);
    if (reviewOutcome !== null) bucket.reviewedCount += 1;
    if (reviewOutcome === true) bucket.cleanAtHeadCount += 1;
    if (Array.isArray(r.sdkComponents) && r.sdkComponents.length > 0) bucket.sdkUsedCount += 1;
    bucket.totalFindings.p0 += r.review?.p0 || 0;
    bucket.totalFindings.p1 += r.review?.p1 || 0;
    bucket.totalFindings.p2 += r.review?.p2 || 0;
    bucket.extraEvalTokens += r.extraEvalTokens || 0;
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}

function rate(num, den) {
  if (!den) return null;
  return Number((num / den).toFixed(4));
}

export function aggregateReceipts(receipts, { round = null, generatedAt = new Date().toISOString() } = {}) {
  const sorted = [...receipts].sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)));
  const withSdk = sorted.filter((r) => Array.isArray(r.sdkComponents) && r.sdkComponents.length > 0);
  const withoutSdk = sorted.filter((r) => !Array.isArray(r.sdkComponents) || r.sdkComponents.length === 0);
  const withSdkReviewed = withSdk.filter((r) => getReviewOutcome(r) !== null);
  const withoutSdkReviewed = withoutSdk.filter((r) => getReviewOutcome(r) !== null);
  const withSdkClean = withSdkReviewed.filter((r) => getReviewOutcome(r) === true).length;
  const withoutSdkClean = withoutSdkReviewed.filter((r) => getReviewOutcome(r) === true).length;
  const withSdkCleanRate = rate(withSdkClean, withSdkReviewed.length);
  const withoutSdkCleanRate = rate(withoutSdkClean, withoutSdkReviewed.length);
  const liftDelta =
    withSdkReviewed.length >= 3 &&
    withoutSdkReviewed.length >= 3 &&
    withSdkCleanRate !== null &&
    withoutSdkCleanRate !== null
      ? Number((withSdkCleanRate - withoutSdkCleanRate).toFixed(4))
      : null;
  const reviewedCount = sorted.filter((r) => getReviewOutcome(r) !== null).length;

  const summary = {
    schemaVersion: "starlight.design-arena-telemetry.v1",
    generatedAt,
    totalReceipts: sorted.length,
    reviewedCount,
    unreviewedCount: sorted.length - reviewedCount,
    passiveZeroTokenReceipts: sorted.filter((r) => (r.extraEvalTokens || 0) === 0).length,
    activeBakeoffReceipts: sorted.filter((r) => (r.extraEvalTokens || 0) > 0).length,
    mergedCount: sorted.filter((r) => r.outcome === "merged").length,
    byModel: groupStats(sorted, (r) => r.model || "unknown"),
    byHarness: groupStats(sorted, (r) => r.harness || "unknown"),
    byBrand: groupStats(sorted, (r) => r.brand || "starlight"),
    sdkAdoption: {
      withSdkCount: withSdk.length,
      withoutSdkCount: withoutSdk.length,
      withSdkReviewedCount: withSdkReviewed.length,
      withoutSdkReviewedCount: withoutSdkReviewed.length,
      withSdkCleanRate,
      withoutSdkCleanRate,
      liftDelta,
    },
    baselineRound: round
      ? {
          roundId: round.roundId,
          totalEntries: round.summary?.totalEntries ?? null,
          totalJudgments: round.summary?.totalJudgments ?? null,
          meanDeltaOverall: round.summary?.meanDeltaOverall ?? null,
        }
      : null,
    recentReceipts: sorted.slice(0, 20).map((r) => ({
      key: r.key,
      repo: r.repo,
      pr: r.pr,
      url: r.url,
      headSha: r.headSha,
      model: r.model,
      harness: r.harness,
      brand: r.brand,
      surface: r.surface,
      task: r.task,
      outcome: r.outcome,
      mergedAt: r.mergedAt,
      changedFiles: r.changedFiles,
      sdkComponents: r.sdkComponents,
      checks: r.checks,
      review: r.review,
      captureMode: r.captureMode,
      extraEvalTokens: r.extraEvalTokens,
    })),
  };
  return scrubPrivatePaths(summary);
}

function readGhPr(repo, pr) {
  const fields = "number,title,state,mergedAt,headRefName,headRefOid,additions,deletions,changedFiles,files,statusCheckRollup,url";
  const out = execFileSync("gh", ["pr", "view", String(pr), "--repo", repo, "--json", fields], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(out);
}

function parseJsonl(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split(/\r?\n/u)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

function main() {
  const argv = process.argv.slice(2);
  const subcommand = argv[0] === "record" || argv[0] === "aggregate" ? argv[0] : null;
  const flagArgs = subcommand ? argv.slice(1) : argv;
  const args = parseCli(
    {
      usage: USAGE,
      flags: {
        "--repo": "value",
        "--pr": "value",
        "--head-sha": "value",
        "--branch": "value",
        "--model": "value",
        "--harness": "value",
        "--brand": "value",
        "--surface": "value",
        "--task": "value",
        "--outcome": "value",
        "--sdk-components": "value",
        "--p0": "value",
        "--p1": "value",
        "--p2": "value",
        "--resolved": "value",
        "--reviewer": "value",
        "--clean-at-head": "value",
        "--ci": "value",
        "--editorial": "value",
        "--design": "value",
        "--extra-eval-tokens": "value",
        "--in": "value",
        "--round": "value",
        "--out": "value",
        "--from-gh": "boolean",
      },
    },
    flagArgs,
  );

  if (subcommand === "record") {
    const repo = args["--repo"];
    const pr = toInt(args["--pr"], 0);
    if (!repo || !pr) throw new Error("record requires --repo <owner/name> and --pr <number>");

    const ghData = args["--from-gh"] ? readGhPr(repo, pr) : null;
    const filePaths = (ghData?.files || []).map((f) => f.path);
    const sdkList = args["--sdk-components"]
      ? String(args["--sdk-components"]).split(",").map((s) => s.trim()).filter(Boolean)
      : detectLivingSdkComponents(filePaths);
    const ghChecks = ghData ? summarizeChecks(ghData.statusCheckRollup || []) : {};
    const outcome =
      args["--outcome"] ||
      (ghData?.mergedAt ? "merged" : ghData?.state ? String(ghData.state).toLowerCase() : "open");

    const receipt = normalizeReceipt({
      repo,
      pr,
      url: ghData?.url,
      headSha: args["--head-sha"] || ghData?.headRefOid,
      branch: args["--branch"] || ghData?.headRefName,
      model: args["--model"] || "unknown",
      harness: args["--harness"] || undefined,
      brand: args["--brand"] || "starlight",
      surface: args["--surface"] || "/",
      task: args["--task"] || ghData?.title || "",
      outcome,
      mergedAt: ghData?.mergedAt || null,
      changedFiles: ghData?.changedFiles ?? 0,
      additions: ghData?.additions ?? 0,
      deletions: ghData?.deletions ?? 0,
      sdkComponents: sdkList,
      checks: {
        ci: args["--ci"] || ghChecks.ci || "unknown",
        editorial: args["--editorial"] || ghChecks.editorial || "unknown",
        design: args["--design"] || ghChecks.design || "unknown",
      },
      reviewer: args["--reviewer"] || "unknown",
      p0: args["--p0"],
      p1: args["--p1"],
      p2: args["--p2"],
      resolved: args["--resolved"],
      cleanAtHead: args["--clean-at-head"],
      extraEvalTokens: args["--extra-eval-tokens"] ?? 0,
    });

    const outPath = resolve(args["--out"] || "harness/design-arena/telemetry/build-receipts.jsonl");
    mkdirSync(dirname(outPath), { recursive: true });
    const existing = existsSync(outPath) ? readFileSync(outPath, "utf8") : "";
    writeFileSync(outPath, upsertReceiptLine(existing, receipt), "utf8");
    console.log(JSON.stringify({ status: "recorded", key: receipt.key, out: outPath, sdkComponents: receipt.sdkComponents }));
    return;
  }

  if (subcommand === "aggregate") {
    const inPath = resolve(args["--in"] || "harness/design-arena/telemetry/build-receipts.jsonl");
    const outPath = resolve(args["--out"] || "harness/design-arena/telemetry/arena-telemetry-summary.json");
    const roundPath = args["--round"] ? resolve(args["--round"]) : null;
    const receipts = parseJsonl(inPath);
    const round = roundPath && existsSync(roundPath) ? JSON.parse(readFileSync(roundPath, "utf8")) : null;
    const summary = aggregateReceipts(receipts, { round });
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(summary, null, 2) + "\n", "utf8");
    console.log(JSON.stringify({ status: "aggregated", totalReceipts: summary.totalReceipts, out: outPath }));
    return;
  }

  throw new Error(`Expected subcommand "record" or "aggregate".\n\n${USAGE}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
