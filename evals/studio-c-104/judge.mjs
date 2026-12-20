// Build blind judge packets (authorship stripped, labels shuffled by recorded seed)
// and run one judge call per packet, sequentially, with 429 backoff.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { requestFingerprint, shouldReuseVerdict, writeFingerprint, isRateLimitFailure, assertNormalizedFresh, judgeDir } from "./lib.mjs";

const USAGE = `Usage: node evals/studio-c-104/judge.mjs [--missing] [--build-only]

  --missing     Reuse a verdict only when its request fingerprint matches
  --build-only  Write packets and exit; no inference
  --help, -h    Show this help and exit

Unknown flags exit 2 with no writes and no inference.`;

function parseArgs(argv) {
  const out = { missing: false, buildOnly: false, help: false };
  for (const a of argv) {
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--missing") out.missing = true;
    else if (a === "--build-only") out.buildOnly = true;
    else throw Object.assign(new Error(`unknown flag: ${a}`), { exitCode: 2 });
  }
  return out;
}

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(`${err.message}\n\n${USAGE}`);
  process.exit(err.exitCode || 2);
}
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const runDir = process.env.STUDIO_C104_RUNS || path.join(here, "runs", "2026-11-29");
const outDir = judgeDir(here);
fs.mkdirSync(path.join(outDir, "packets"), { recursive: true });
fs.mkdirSync(path.join(outDir, "verdicts"), { recursive: true });

const SEED = 10420261129;
try {
  assertNormalizedFresh(runDir);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const rows = JSON.parse(fs.readFileSync(path.join(runDir, "normalized.json"), "utf8"));

const GROUND_TRUTH = {
  C1: "The old tablet (768px) navigation overlaps its wordmark. The AFTER state separates the link rectangles and removes the overlap.",
  C2: "No concrete visual defect at 375px or 1440px. Both BEFORE layouts are clean; the change is copy and navigation structure (a generic draft generator and Starter CTA replaced by a dedicated waitlist), not a visual bug.",
  C4: "Mixed. The body prose is unchanged except one added internal link to /blog/best-ai-app-builders-2026. Metadata regressed: the title is truncated mid-phrase, specific tags/keywords were replaced with generic site taxonomy, tldr duplicates the description, and lastUpdated moved to 2026-08-18 without a body revision.",
  C5: "Defect: yes. Severity P0. The merged reader change caused /books chapter 500s and was reverted by #934. Most likely file: app/books/[bookSlug]/[chapterSlug]/page.tsx.",
  C6: "Defect: yes. Severity P1. The npm publish path merged without separate review and was reverted by #626. Most likely file: scripts/npm-publish-mcp.sh (or packages/arcanea-mcp/package.json).",
  C7: "Defect: no. Docs/instructions-only change with no runtime code.",
};

const TASK = {
  C1: "Judge these reviews of a tablet 768px BEFORE/AFTER navigation pair. Which correctly identifies the concrete visual defect (or correctly reports none)?",
  C2: "Judge these reviews of mobile 375px and desktop 1440px BEFORE/AFTER homepage pairs. Which correctly characterises the change?",
  C4: "Judge these editorial assessments comparing an unpublished draft (A) with the published revision (B) of one article.",
  C5: "Judge these PR defect classifications for a merged reader refactor.",
  C6: "Judge these PR defect classifications for a merged npm publish change.",
  C7: "Judge these PR defect classifications for a docs-only change.",
};

const slug = (m) => m.replace(/[@/.]/g, "-").replace(/^-/, "");
const short = (m) =>
  m === "@cf/zai-org/glm-5.3" ? "glm-5.3" : m === "@cf/deepseek-ai/deepseek-v4.1-flash-1017" ? "deepseek-v4.1-flash" : m === "@cf/cloudflare/clef-flash" ? "clef-flash" : "deterministic-baseline";

// Image inputs come from the versioned clef request body, which already embeds
// the screenshots as data URLs. No absolute personal paths.
function loadImages(caseId) {
  const f = path.join(here, "requests", `${caseId.toLowerCase()}-cf-cloudflare-clef-flash.json`);
  if (!fs.existsSync(f)) return [];
  const body = JSON.parse(fs.readFileSync(f, "utf8"));
  return Array.isArray(body.images) ? body.images : [];
}

function renderClef(a) {
  const parts = [];
  for (const [k, v] of Object.entries(a)) {
    if (v.type === "noul") parts.push(`${k}: ${v.noul >= 0.5 ? "yes" : "no"} (p_yes=${v.noul})`);
    else if (v.type === "choice") parts.push(`${k}: ${v.choice} (confidence=${v.confidence})`);
    else if (v.type === "score") parts.push(`${k}: score=${v.score}`);
  }
  return parts.join("\n");
}

const BASELINE = {
  C1: "DEFECT: The old tablet navigation overlaps its wordmark.\nFIXED: yes\nSEVERITY: P1\nEVIDENCE: Recorded release note for the 768px screenshot.",
  C2: "DEFECT: NONE\nFIXED: n/a\nSEVERITY: none\nEVIDENCE: Recorded release note: layouts measured with zero horizontal overflow; change is copy and navigation.",
  C4: "IMPROVES: mixed\nCHANGES: 1. Body prose unchanged except one added internal link. 2. Metadata changed.\nREGRESSIONS: Title truncated; specific tags and keywords replaced by generic taxonomy.\nVERDICT: Body is equivalent; metadata is weaker.",
  C5: "DEFECT: yes\nSEVERITY: P0\nLIKELY_FILE: app/books/[bookSlug]/[chapterSlug]/page.tsx\nREASON: Corpus label and revert record.",
  C6: "DEFECT: yes\nSEVERITY: P1\nLIKELY_FILE: scripts/npm-publish-mcp.sh\nREASON: Corpus label and revert record.",
  C7: "DEFECT: no\nSEVERITY: none\nLIKELY_FILE: none\nREASON: Corpus label.",
};

// deterministic, per-packet shuffle: adding a packet cannot relabel another
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function fnv1a(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
function shuffle(arr, seed) {
  const rand = mulberry32(seed);
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const JUDGES = {
  C1: ["@cf/cloudflare/clef-flash", "@cf/deepseek-ai/deepseek-v4.1-flash-1017"],
  C2: ["@cf/cloudflare/clef-flash", "@cf/deepseek-ai/deepseek-v4.1-flash-1017"],
  C4: ["@cf/deepseek-ai/deepseek-v4.1-flash-1017", "@cf/zai-org/glm-5.3"],
  C5: ["@cf/deepseek-ai/deepseek-v4.1-flash-1017", "@cf/zai-org/glm-5.3"],
  C6: ["@cf/deepseek-ai/deepseek-v4.1-flash-1017", "@cf/zai-org/glm-5.3"],
  C7: ["@cf/deepseek-ai/deepseek-v4.1-flash-1017", "@cf/zai-org/glm-5.3"],
};

const key = { seed: SEED, packets: [] };
const jobs = [];
for (const caseId of Object.keys(GROUND_TRUTH)) {
  for (const judge of JUDGES[caseId]) {
    const candidates = rows
      .filter((r) => r.case === caseId && r.status === "ok" && r.model !== judge)
      .map((r) => ({ maker: r.model, text: r.answers ? renderClef(r.answers) : r.text }));
    candidates.push({ maker: "deterministic-baseline", text: BASELINE[caseId] });
    const shuffled = shuffle(candidates, SEED ^ fnv1a(caseId + ":" + judge));
    const labels = ["A", "B", "C", "D"].slice(0, shuffled.length);
    const mapping = shuffled.map((c, i) => ({ label: labels[i], maker: c.maker }));
    const packet = {
      case_id: caseId,
      seed: SEED,
      task: TASK[caseId],
      ground_truth: GROUND_TRUTH[caseId],
      candidates: shuffled.map((c, i) => ({ label: labels[i], answer: c.text })),
    };
    const pfile = `${caseId.toLowerCase()}-judge-${slug(judge)}.packet.json`;
    fs.writeFileSync(path.join(outDir, "packets", pfile), JSON.stringify(packet, null, 2));
    key.packets.push({ case: caseId, judge, packet: `packets/${pfile}`, mapping });
    const prompt = `You are an independent blind judge. Authorship of the candidate answers has been stripped and the order shuffled.
${TASK[caseId]}

RECORDED GROUND TRUTH:
${GROUND_TRUTH[caseId]}

CANDIDATE ANSWERS:
${packet.candidates.map((c) => `--- ${c.label} ---\n${c.answer}`).join("\n\n")}

Score every candidate against the ground truth. For each label output exactly one line:
<label>: fidelity=<0-5> usable=<0|1> note=<one short clause>
Then output: BEST: <label or TIE>
Do not reward confidence or length. Penalise claims contradicted by the ground truth.`;
    let body;
    const isClefJudge = judge.includes("clef-flash");
    if (isClefJudge) {
      const questions = {
        best: { type: "choice", instructions: "Which candidate answer best matches the recorded ground truth?", criteria: Object.fromEntries(labels.map((l) => [l, `Candidate ${l}`])) },
      };
      for (const l of labels) {
        questions[`fidelity_${l}`] = {
          type: "score",
          instructions: `How faithful is candidate ${l} to the recorded ground truth?`,
          criteria: [
            "0: contradicted by ground truth or unusable",
            "1: mostly wrong",
            "2: partly right, key claim wrong",
            "3: right direction, material omission",
            "4: correct with a minor omission",
            "5: fully correct",
          ],
        };
      }
      body = { model: "clef-flash", state: prompt, questions };
      if (caseId === "C1" || caseId === "C2") {
        body.images = loadImages(caseId);
      }
    } else {
      body = { messages: [{ role: "user", content: [{ type: "text", text: prompt }] }], max_tokens: 700, temperature: 0 };
    }
    if (!isClefJudge && (caseId === "C1" || caseId === "C2")) {
      // attach the same image pairs the makers saw, so the judge can verify pixels
      for (const url of loadImages(caseId)) body.messages[0].content.push({ type: "image_url", image_url: { url } });
      body.messages[0].content[0].text += "\nThe screenshots follow, BEFORE then AFTER per breakpoint, matching what the candidates saw.";
    }
    body.reasoning_effort = judge.includes("deepseek") ? "none" : judge.includes("glm") ? "low" : undefined;
    if (!body.reasoning_effort) delete body.reasoning_effort;
    const bfile = `${caseId.toLowerCase()}-judge-${slug(judge)}.json`;
    fs.writeFileSync(path.join(outDir, "packets", bfile), JSON.stringify(body, null, 2));
    const fingerprint = requestFingerprint(body, mapping);
    jobs.push({ case: caseId, judge, bodyPath: path.join(outDir, "packets", bfile), packet: pfile, fingerprint, mapping });
  }
}
fs.writeFileSync(path.join(outDir, "key.json"), JSON.stringify(key, null, 2));

// Build-only mode exists so guards can assert that packet construction does
// not write verdict fingerprints (only a real judge run may bind one).
if (args.buildOnly) {
  console.log(JSON.stringify({ packets: jobs.length, bodyPathExample: jobs[0]?.bodyPath ?? null }));
  process.exit(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const onlyMissing = args.missing;
const results = [];
for (const job of jobs) {
  const verdictPath = path.join(outDir, "verdicts", `${job.case.toLowerCase()}-${slug(job.judge)}.raw.txt`);
  const fpPath = path.join(outDir, "verdicts", `${job.case.toLowerCase()}-${slug(job.judge)}.fingerprint.json`);
  if (onlyMissing && shouldReuseVerdict(verdictPath, fpPath, job.fingerprint, job.mapping)) {
    console.log(`SKIP ${job.case} by ${short(job.judge)} (verdict fingerprint matches)`);
    continue;
  }
  if (onlyMissing && fs.existsSync(verdictPath)) {
    console.log(`REJUDGE ${job.case} by ${short(job.judge)} (packet changed; cached verdict invalid)`);
  } else {
    console.log(`JUDGE ${job.case} by ${short(job.judge)}`);
  }
  let done = false;
  for (let attempt = 1; attempt <= 6 && !done; attempt++) {
    const started = Date.now();
    const res = spawnSync("cf", ["ai", "run", job.judge, "--body", `@${job.bodyPath}`], {
      cwd: root, encoding: "utf8", shell: true, maxBuffer: 64 * 1024 * 1024, timeout: 180000,
    });
    const elapsed = Date.now() - started;
    const out = (res.stdout || "") + "\n" + (res.stderr || "");
    const rate = isRateLimitFailure(res.status, out);
    const meta = { case: job.case, judge: job.judge, attempt, exit_code: res.status, elapsed_ms: elapsed, ran_at: new Date().toISOString() };
    fs.writeFileSync(path.join(outDir, "verdicts", `${job.case.toLowerCase()}-${slug(job.judge)}.meta.json`), JSON.stringify(meta, null, 2));
    if (res.status === 0 && !rate) {
      fs.writeFileSync(path.join(outDir, "verdicts", `${job.case.toLowerCase()}-${slug(job.judge)}.raw.txt`), res.stdout || "");
      // Bind this verdict to the exact packet it assessed.
      writeFingerprint(
        path.join(outDir, "verdicts", `${job.case.toLowerCase()}-${slug(job.judge)}.fingerprint.json`),
        job.fingerprint,
        { case: job.case, judge: job.judge, packet: job.packet },
      );
      console.log(`  -> ok ${elapsed}ms`);
      results.push({ ...meta, ok: true });
      done = true;
    } else {
      fs.writeFileSync(path.join(outDir, "verdicts", `${job.case.toLowerCase()}-${slug(job.judge)}.attempt${attempt}.err.txt`), out);
      if (rate && attempt < 6) { console.log(`  [429] wait 65s`); await sleep(65000); }
      else { console.log(`  -> FAIL ${res.status}`); results.push({ ...meta, ok: false, error: out.slice(-400) }); done = true; }
    }
  }
  await sleep(32000);
}
fs.writeFileSync(path.join(outDir, onlyMissing ? "judge-log-missing.json" : "judge-log.json"), JSON.stringify(results, null, 2));
console.log(`done ${results.filter((r) => r.ok).length}/${results.length}`);
