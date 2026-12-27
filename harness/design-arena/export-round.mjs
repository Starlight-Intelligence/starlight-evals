#!/usr/bin/env node
// Aggregates deterministic mechanical scorecards + validated cross-provider blind judge verdicts
// into a single SHA-256-grounded round receipt JSON with honest Skill-Lift (Delta) calculations.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseCli } from "../cli.mjs";
import { scoreHtmlEntry } from "./score-entry.mjs";
import { validateJudgeVerdict } from "./blind-judge-pack.mjs";

const USAGE = `Usage: node harness/design-arena/export-round.mjs --config <briefs.json> --artifacts <dir> --out <round.json> [--keymap <key-map.json>] [--verdicts <verdicts.json>]

Flags:
  --config <path>      Round briefs config JSON
  --artifacts <dir>    Directory holding <briefId>/<contestantId>.html
  --keymap <path>      Optional private key-map JSON from blind-judge-pack.mjs
  --verdicts <path>    Optional blind judge verdicts JSON
  --out <path>         Destination JSON receipt path
  -h, --help           Show this help text and exit 0`;

function avg(nums) {
  const valid = nums.filter((n) => typeof n === "number" && Number.isFinite(n));
  if (valid.length === 0) return null;
  return Number((valid.reduce((a, b) => a + b, 0) / valid.length).toFixed(2));
}

function judgeComposite(scores) {
  if (!scores) return null;
  const dims = ["visual_craft", "conversion_clarity", "motion_taste", "anti_slop", "engineering_resilience"];
  const sum = dims.reduce((acc, d) => acc + Number(scores[d] || 0), 0);
  // Scale 5..50 -> 10..100
  return Number((sum * 2).toFixed(2));
}

export function computeMatchedSkillLift(briefs, entries, judgments, scoring) {
  const skillLift = [];
  for (const brief of briefs) {
    const models = [...new Set(entries.filter((e) => e.briefId === brief.id).map((e) => e.model))];
    for (const model of models) {
      const raw = entries.find((e) => e.briefId === brief.id && e.model === model && e.mode === "raw-one-shot");
      const sdk = entries.find((e) => e.briefId === brief.id && e.model === model && e.mode === "sdk-assisted");
      if (!raw || !sdk) continue;

      // Prefer direct head-to-head comparisons between raw and sdk on this brief.
      const obs = [];
      for (const j of judgments) {
        if (j.briefId !== brief.id) continue;
        if (typeof j.scoreA !== "number" || !Number.isFinite(j.scoreA)) continue;
        if (typeof j.scoreB !== "number" || !Number.isFinite(j.scoreB)) continue;
        if (j.slotA === raw.contestantId && j.slotB === sdk.contestantId) {
          obs.push({ rawScore: j.scoreA, sdkScore: j.scoreB, judgeKey: `${j.judgeVendor}:${j.judgeModel}` });
        } else if (j.slotA === sdk.contestantId && j.slotB === raw.contestantId) {
          obs.push({ rawScore: j.scoreB, sdkScore: j.scoreA, judgeKey: `${j.judgeVendor}:${j.judgeModel}` });
        }
      }

      // Fall back to shared-judge matched averages if no direct head-to-head pair exists.
      if (obs.length === 0) {
        const byJudgeRaw = new Map();
        const byJudgeSdk = new Map();
        for (const j of judgments) {
          if (j.briefId !== brief.id) continue;
          const jk = `${j.judgeVendor}:${j.judgeModel}`;
          if (typeof j.scoreA === "number" && Number.isFinite(j.scoreA)) {
            if (j.slotA === raw.contestantId) byJudgeRaw.set(jk, [...(byJudgeRaw.get(jk) ?? []), j.scoreA]);
            if (j.slotA === sdk.contestantId) byJudgeSdk.set(jk, [...(byJudgeSdk.get(jk) ?? []), j.scoreA]);
          }
          if (typeof j.scoreB === "number" && Number.isFinite(j.scoreB)) {
            if (j.slotB === raw.contestantId) byJudgeRaw.set(jk, [...(byJudgeRaw.get(jk) ?? []), j.scoreB]);
            if (j.slotB === sdk.contestantId) byJudgeSdk.set(jk, [...(byJudgeSdk.get(jk) ?? []), j.scoreB]);
          }
        }
        for (const [jk, rawScores] of byJudgeRaw.entries()) {
          const sdkScores = byJudgeSdk.get(jk);
          if (!sdkScores || sdkScores.length === 0) continue;
          obs.push({ rawScore: avg(rawScores), sdkScore: avg(sdkScores), judgeKey: jk });
        }
      }

      const rawJudge = obs.length > 0 ? avg(obs.map((o) => o.rawScore)) : null;
      const sdkJudge = obs.length > 0 ? avg(obs.map((o) => o.sdkScore)) : null;
      const deltaJudge = obs.length > 0 ? avg(obs.map((o) => o.sdkScore - o.rawScore)) : null;
      const deltaMechanical = Number((sdk.mechanicalScore - raw.mechanicalScore).toFixed(2));
      const rawOverall =
        rawJudge !== null
          ? Number((raw.mechanicalScore * scoring.mechanicalWeight + rawJudge * scoring.blindJudgeWeight).toFixed(2))
          : raw.mechanicalScore;
      const sdkOverall =
        sdkJudge !== null
          ? Number((sdk.mechanicalScore * scoring.mechanicalWeight + sdkJudge * scoring.blindJudgeWeight).toFixed(2))
          : sdk.mechanicalScore;
      const deltaOverall =
        deltaJudge !== null
          ? Number((deltaMechanical * scoring.mechanicalWeight + deltaJudge * scoring.blindJudgeWeight).toFixed(2))
          : raw.blindJudgeScore === null && sdk.blindJudgeScore === null
            ? deltaMechanical
            : null;

      skillLift.push({
        briefId: brief.id,
        model,
        matchedJudgeObservations: obs.length,
        rawMechanical: raw.mechanicalScore,
        sdkMechanical: sdk.mechanicalScore,
        deltaMechanical,
        rawJudge,
        sdkJudge,
        deltaJudge,
        rawOverall,
        sdkOverall,
        deltaOverall,
      });
    }
  }
  return skillLift;
}

export function buildRoundReceipt({ config, artifactsDir, keyMaps = [], verdicts = [] }) {
  const entries = [];
  for (const brief of config.briefs) {
    for (const c of config.contestants) {
      const file = resolve(artifactsDir, brief.id, `${c.id}.html`);
      if (!existsSync(file)) continue;
      const html = readFileSync(file, "utf8");
      const mech = scoreHtmlEntry(html, { briefId: brief.id, filePath: `${brief.id}/${c.id}.html` });
      entries.push({
        id: `${brief.id}--${c.id}`,
        briefId: brief.id,
        briefTitle: brief.title,
        track: brief.track,
        contestantId: c.id,
        model: c.model,
        vendor: c.vendor,
        harness: c.harness,
        mode: c.mode,
        bytes: mech.bytes,
        sha256: mech.sha256,
        mechanicalScore: mech.totalScore,
        mechanicalBuckets: mech.buckets,
        passedRules: mech.passedCount,
        totalRules: mech.totalRules,
        failedRules: mech.failedRules,
        judgeScores: [],
        judgeWins: 0,
        judgeLosses: 0,
        judgeTies: 0,
      });
    }
  }

  const byKey = new Map(entries.map((e) => [`${e.briefId}--${e.contestantId}`, e]));
  const mapByPair = new Map(keyMaps.map((k) => [k.pairId, k]));
  const validatedJudgments = [];

  for (const v of verdicts) {
    const km = mapByPair.get(v.pairId);
    if (!km) throw new Error(`Unknown pairId in verdicts: ${v.pairId}`);
    const check = validateJudgeVerdict(v, km);
    if (!check.ok) throw new Error(`Invalid judge verdict for ${v.pairId}: ${check.errors.join("; ")}`);

    const eA = byKey.get(`${km.briefId}--${km.A.id}`);
    const eB = byKey.get(`${km.briefId}--${km.B.id}`);
    if (!eA || !eB) {
      throw new Error(`Verdict ${v.pairId} references missing artifact entry (${km.A.id} or ${km.B.id}) in ${km.briefId}`);
    }
    if (eA.sha256 !== km.A.sha256 || eB.sha256 !== km.B.sha256) {
      throw new Error(
        `Stale verdict ${v.pairId}: artifact SHA-256 mismatch (expected ${km.A.sha256.slice(0, 12)}/${km.B.sha256.slice(0, 12)}, got ${eA.sha256.slice(0, 12)}/${eB.sha256.slice(0, 12)})`,
      );
    }
    const compA = judgeComposite(v.scoresA);
    const compB = judgeComposite(v.scoresB);
    if (compA !== null) eA.judgeScores.push(compA);
    if (compB !== null) eB.judgeScores.push(compB);
    if (v.winner === "A") {
      eA.judgeWins++;
      eB.judgeLosses++;
    } else if (v.winner === "B") {
      eB.judgeWins++;
      eA.judgeLosses++;
    } else {
      eA.judgeTies++;
      eB.judgeTies++;
    }

    const revealedWinner =
      v.winner === "A" ? km.A.id : v.winner === "B" ? km.B.id : "tie";
    validatedJudgments.push({
      pairId: v.pairId,
      briefId: km.briefId,
      judgeModel: v.judgeModel || "unknown",
      judgeVendor: v.judgeVendor,
      slotA: km.A.id,
      slotB: km.B.id,
      winnerSlot: v.winner,
      winnerContestant: revealedWinner,
      scoreA: compA,
      scoreB: compB,
      scoresA: v.scoresA,
      scoresB: v.scoresB,
      rationale: v.rationale || "",
      defects: v.defects || [],
    });
  }

  for (const e of entries) {
    e.blindJudgeScore = avg(e.judgeScores);
    e.overallScore =
      e.blindJudgeScore !== null
        ? Number((e.mechanicalScore * config.scoring.mechanicalWeight + e.blindJudgeScore * config.scoring.blindJudgeWeight).toFixed(2))
        : e.mechanicalScore;
    delete e.judgeScores;
  }

  // Matched Skill Lift (SDK minus Raw for same model + brief using matched judge observations)
  const skillLift = computeMatchedSkillLift(config.briefs, entries, validatedJudgments, config.scoring);


  const comparableEntries = entries.filter((e) =>
    validatedJudgments.length > 0 ? e.blindJudgeScore !== null : true,
  );
  const allScores = comparableEntries.map((e) => e.overallScore);
  const spread = allScores.length >= 2 ? Number((Math.max(...allScores) - Math.min(...allScores)).toFixed(2)) : 0;

  const limitations = [
    validatedJudgments.length > 0
      ? `Includes ${validatedJudgments.length} source-based blind cross-provider verdict(s) without live browser rendering.`
      : "No blind cross-provider verdicts attached yet; overallScore reflects deterministic mechanical checks only.",
    "Single run per brief per contestant; treat 1-3 point swings as directional signal, not a global vendor leaderboard.",
    "Self-contained HTML artifacts are designed for strict sandbox='allow-scripts' (connect-src 'none') iframes with zero external CDN dependencies.",
  ];

  return {
    schemaVersion: "starlight.design-arena-round.v1",
    roundId: config.roundId,
    title: config.title,
    date: config.date,
    generatedAt: new Date().toISOString(),
    browser_capture_status: "pending_live_render",
    limitations,
    scoring: config.scoring,
    briefs: config.briefs,
    summary: {
      totalEntries: entries.length,
      totalJudgments: validatedJudgments.length,
      scoreSpread: spread,
      separationCheckPassed: spread >= 15,
      meanDeltaMechanical: avg(skillLift.map((s) => s.deltaMechanical)),
      meanDeltaJudge: avg(skillLift.map((s) => s.deltaJudge)),
      meanDeltaOverall: avg(skillLift.map((s) => s.deltaOverall)),
    },
    skillLift,
    entries,
    judgments: validatedJudgments,
  };
}

function main() {
  const args = parseCli({
    usage: USAGE,
    flags: {
      "--config": "value",
      "--artifacts": "value",
      "--keymap": "value",
      "--verdicts": "value",
      "--out": "value",
    },
  });
  if (!args["--config"] || !args["--artifacts"] || !args["--out"]) {
    process.stderr.write("error: --config, --artifacts, and --out are required\nRun with --help for usage.\n");
    process.exit(2);
  }
  const config = JSON.parse(readFileSync(resolve(args["--config"]), "utf8"));
  const keyMaps = args["--keymap"] ? JSON.parse(readFileSync(resolve(args["--keymap"]), "utf8")) : [];
  const verdicts = args["--verdicts"] ? JSON.parse(readFileSync(resolve(args["--verdicts"]), "utf8")) : [];
  const receipt = buildRoundReceipt({
    config,
    artifactsDir: resolve(args["--artifacts"]),
    keyMaps,
    verdicts,
  });
  const outPath = resolve(args["--out"]);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(receipt, null, 2)}\n`);
  process.stdout.write(`Exported ${receipt.summary.totalEntries} entries, ${receipt.summary.totalJudgments} judgments (spread=${receipt.summary.scoreSpread}) -> ${outPath}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main();
}
