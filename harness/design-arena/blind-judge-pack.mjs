#!/usr/bin/env node
// Blind pairwise packet builder & Maker != Checker verdict validator for Web Craft Arena.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseCli } from "../cli.mjs";

const USAGE = `Usage: node harness/design-arena/blind-judge-pack.mjs --config <briefs.json> --artifacts <dir> --out <dir> [--salt <str>] [--verify <verdicts.json>]

Flags:
  --config <path>      Round briefs config JSON
  --artifacts <dir>    Directory holding <briefId>/<contestantId>.html
  --out <dir>          Output directory for anonymized packets + private key map
  --salt <str>         Deterministic salt for slot A/B shuffling
  --verify <path>      Validate an existing judge verdicts JSON (enforces Maker != Checker)
  -h, --help           Show this help text and exit 0`;

function deterministicFlip(key, salt) {
  const digest = createHash("sha256").update(`${salt}:${key}`).digest();
  return (digest[0] & 1) === 1;
}

export function buildAnonymizedPair(pairId, brief, entry1, entry2, salt = "r1") {
  const swapped = deterministicFlip(pairId, salt);
  const slotA = swapped ? entry2 : entry1;
  const slotB = swapped ? entry1 : entry2;
  return {
    packet: {
      pairId,
      briefId: brief.id,
      briefTitle: brief.title,
      track: brief.track,
      requirements: brief.requirements,
      slotA: { label: "Candidate A", htmlSha256: slotA.sha256, html: slotA.html },
      slotB: { label: "Candidate B", htmlSha256: slotB.sha256, html: slotB.html },
      rubric: {
        dimensions: ["visual_craft", "conversion_clarity", "motion_taste", "anti_slop", "engineering_resilience"],
        scale: "1-10 integer per dimension; pick winner A, B, or tie",
      },
    },
    keyMap: {
      pairId,
      briefId: brief.id,
      A: { id: slotA.id, vendor: slotA.vendor, model: slotA.model, mode: slotA.mode, sha256: slotA.sha256 },
      B: { id: slotB.id, vendor: slotB.vendor, model: slotB.model, mode: slotB.mode, sha256: slotB.sha256 },
    },
  };
}

export function validateJudgeVerdict(verdict, keyMap) {
  const errors = [];
  if (!verdict || typeof verdict !== "object") return { ok: false, errors: ["verdict must be an object"] };
  if (verdict.pairId !== keyMap.pairId) errors.push(`pairId mismatch: ${verdict.pairId} vs ${keyMap.pairId}`);
  const jv = String(verdict.judgeVendor || "").trim().toLowerCase();
  if (!jv) errors.push("judgeVendor is required");
  if (jv && (jv === keyMap.A.vendor.toLowerCase() || jv === keyMap.B.vendor.toLowerCase())) {
    errors.push(`Maker != Checker violation: judgeVendor "${jv}" matches contestant vendor (${keyMap.A.vendor} vs ${keyMap.B.vendor})`);
  }
  if (!["A", "B", "tie"].includes(verdict.winner)) errors.push(`invalid winner "${verdict.winner}" (must be A, B, or tie)`);
  for (const slot of ["scoresA", "scoresB"]) {
    const s = verdict[slot];
    if (!s || typeof s !== "object") {
      errors.push(`missing ${slot}`);
      continue;
    }
    for (const dim of ["visual_craft", "conversion_clarity", "motion_taste", "anti_slop", "engineering_resilience"]) {
      const val = s[dim];
      if (typeof val !== "number" || val < 1 || val > 10) {
        errors.push(`${slot}.${dim} must be number 1..10`);
      }
    }
  }
  if (!Array.isArray(verdict.defects)) errors.push("defects must be an array");
  return { ok: errors.length === 0, errors };
}

function main() {
  const args = parseCli({
    usage: USAGE,
    flags: {
      "--config": "value",
      "--artifacts": "value",
      "--out": "value",
      "--salt": "value",
      "--verify": "value",
    },
  });
  if (args["--verify"] && args["--out"]) {
    const keyMaps = JSON.parse(readFileSync(resolve(args["--out"], "key-map.json"), "utf8"));
    const verdicts = JSON.parse(readFileSync(resolve(args["--verify"]), "utf8"));
    const mapById = new Map(keyMaps.map((k) => [k.pairId, k]));
    let bad = 0;
    for (const v of verdicts) {
      const km = mapById.get(v.pairId);
      if (!km) {
        process.stderr.write(`FAIL unknown pairId ${v.pairId}\n`);
        bad++;
        continue;
      }
      const res = validateJudgeVerdict(v, km);
      if (!res.ok) {
        process.stderr.write(`FAIL ${v.pairId}: ${res.errors.join("; ")}\n`);
        bad++;
      } else {
        process.stdout.write(`ok ${v.pairId} judge=${v.judgeVendor} winner=${v.winner}\n`);
      }
    }
    if (bad > 0) process.exit(1);
    return;
  }

  if (!args["--config"] || !args["--artifacts"] || !args["--out"]) {
    process.stderr.write("error: --config, --artifacts, and --out are required\nRun with --help for usage.\n");
    process.exit(2);
  }
  const config = JSON.parse(readFileSync(resolve(args["--config"]), "utf8"));
  const salt = args["--salt"] || config.roundId;
  const byId = new Map(config.contestants.map((c) => [c.id, c]));
  const loadEntry = (briefId, contestantId) => {
    const meta = byId.get(contestantId);
    if (!meta) return null;
    try {
      const html = readFileSync(resolve(args["--artifacts"], briefId, `${contestantId}.html`), "utf8");
      const sha256 = createHash("sha256").update(html, "utf8").digest("hex");
      return { ...meta, html, sha256 };
    } catch {
      return null;
    }
  };

  const pairsSpec = [
    ["deepseek-v41-flash-raw", "deepseek-v41-flash-sdk"],
    ["claude-sonnet-56-raw", "claude-sonnet-56-sdk"],
    ["deepseek-v41-flash-sdk", "glm-53-sdk"],
    ["claude-sonnet-56-sdk", "glm-53-sdk"],
    ["gpt-63-astra-sdk", "deepseek-v41-flash-sdk"],
    ["gpt-63-astra-sdk", "glm-53-sdk"],
  ];

  const packets = [];
  const keyMaps = [];
  let seq = 0;
  for (const brief of config.briefs) {
    for (const [id1, id2] of pairsSpec) {
      const e1 = loadEntry(brief.id, id1);
      const e2 = loadEntry(brief.id, id2);
      if (!e1 || !e2) continue;
      seq += 1;
      // Opaque judge-facing pairId — contestant identities live exclusively in key-map.json.
      const opaquePairId = `P${String(seq).padStart(2, "0")}`;
      const { packet, keyMap } = buildAnonymizedPair(opaquePairId, brief, e1, e2, salt);
      packets.push(packet);
      keyMaps.push(keyMap);
    }
  }
  mkdirSync(resolve(args["--out"]), { recursive: true });
  writeFileSync(resolve(args["--out"], "packets.json"), `${JSON.stringify(packets, null, 2)}\n`);
  writeFileSync(resolve(args["--out"], "key-map.json"), `${JSON.stringify(keyMaps, null, 2)}\n`);
  process.stdout.write(`Wrote ${packets.length} blind packets to ${dirname(resolve(args["--out"], "packets.json"))}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main();
}
