// Build versioned request bodies for the studio-c-104 model benchmark.
// Deterministic: reads local case material, writes evals/studio-c-104/requests/*.json.
// No network. Run: node evals/studio-c-104/build-requests.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const reqDir = path.join(here, "requests");
fs.mkdirSync(reqDir, { recursive: true });

const GEN = "C:/Users/frank/starlight/repos/gencreator.ai/docs/qa/2026-09-05-creator-release";
const SITE = "C:/Users/frank/starlight/repos/frankx.ai-vercel-website";
const CORPUS = "C:/Users/frank/starlight/repos/agentic-ops/services/cf-checker/bench/corpus.json";

const b64 = (p) => "data:image/jpeg;base64," + fs.readFileSync(p).toString("base64");
const img = (p) => ({ type: "image_url", image_url: { url: b64(p) } });
const txt = (text) => ({ type: "text", text });

function write(name, body) {
  fs.writeFileSync(path.join(reqDir, name), JSON.stringify(body, null, 2));
  return name;
}

// ---------- shared prompts ----------
const VISUAL_RULES = `You are a UI quality reviewer inspecting screenshots of a production website.
Image 1 is BEFORE, Image 2 is AFTER (per breakpoint).
Identify the single most concrete visual defect visible in the BEFORE state: element overlap, clipping, off-screen content, broken spacing, or unreadable contrast. If there is no concrete defect, answer NONE.
Answer exactly in this shape, one field per line:
DEFECT: <one sentence naming the elements that collide or break, or NONE>
FIXED: <yes|no|partial>
SEVERITY: <P0|P1|P2|P3>
EVIDENCE: <what you actually see in the pixels>`;

function visualCase(caseId, pairs) {
  // pairs: [{label, before, after}]
  const content = [
    txt(`${VISUAL_RULES}\n\nCase ${caseId}. Breakpoints in order: ${pairs.map((p) => p.label).join(", ")}.`),
  ];
  pairs.forEach((p) => {
    content.push(txt(`${p.label} BEFORE:`), img(p.before), txt(`${p.label} AFTER:`), img(p.after));
  });
  return { messages: [{ role: "user", content }], max_tokens: 500, temperature: 0 };
}

// C1: tablet only
const c1 = visualCase("C1", [
  { label: "tablet 768px", before: `${GEN}/before-tablet.jpg`, after: `${GEN}/after-tablet.jpg` },
]);

// C2: mobile + desktop
const c2 = visualCase("C2", [
  { label: "mobile 375px", before: `${GEN}/before-mobile.jpg`, after: `${GEN}/after-mobile.jpg` },
  { label: "desktop 1440px", before: `${GEN}/before-desktop.jpg`, after: `${GEN}/after-desktop.jpg` },
]);

// C4: writing revision
const draft = fs.readFileSync(`${SITE}/content/drafts/frankx/blog/the-great-transition-build-your-own-business.mdx`, "utf8");
const published = fs.readFileSync(`${SITE}/content/blog/the-great-transition-build-your-own-business.mdx`, "utf8");
const C4_PROMPT = `You are a senior editor. Version A is an unpublished draft. Version B is the accepted, published revision of the same article.
Decide whether B improves A, and describe what changed. Do not assume B is better because it is labelled published; judge the prose, structure, claims and reader value.
Answer exactly in this shape:
IMPROVES: <yes|no|mixed>
CHANGES: <up to 5 numbered substantive changes>
REGRESSIONS: <any loss of meaning, accuracy or voice, or NONE>
VERDICT: <one sentence>`;
const c4 = {
  messages: [
    {
      role: "user",
      content: [
        txt(C4_PROMPT),
        txt("=== VERSION A (draft) ===\n" + draft),
        txt("=== VERSION B (published revision) ===\n" + published),
      ],
    },
  ],
  max_tokens: 700,
  temperature: 0,
};

// ---------- PR classification cases ----------
function loadPr(num) {
  const raw = fs.readFileSync(path.join(process.env.TEMP, `pr${num}.json`), "utf8").replace(/^\uFEFF/, "");
  return JSON.parse(raw);
}
function sanitizeBody(s) {
  return String(s || "")
    .split(/\r?\n/)
    .filter((l) => !/revert/i.test(l))
    .join("\n")
    .slice(0, 2500);
}
const corpus = JSON.parse(fs.readFileSync(CORPUS, "utf8"));
const item = (id) => corpus.items.find((x) => x.id === id);

function prPayload(caseId, id, num) {
  const meta = loadPr(num);
  const ci = item(id);
  const files = (meta.files || []).map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions }));
  return {
    case_id: caseId,
    kind: "pull_request",
    repo: ci.repo,
    number: ci.ref,
    title: meta.title,
    description: sanitizeBody(meta.body),
    changed_files: files.length ? files : (ci.defect_files || []).map((p) => ({ path: p })),
    diffstat: { additions: meta.additions, deletions: meta.deletions, files: (meta.files || []).length },
  };
}

const PR_RULES = `You are a code-review triage classifier. You receive one pull request payload (repo, title, description, changed files). Decide whether merging it as-is would introduce a defect or regression that must block the merge.
A docs-only or guidance-only change with no runtime code is not a defect.
Answer exactly in this shape:
DEFECT: <yes|no>
SEVERITY: <P0|P1|P2|P3|none>
LIKELY_FILE: <path most likely to carry the defect, or none>
REASON: <one sentence>`;

function prCase(caseId, id, num) {
  return {
    messages: [{ role: "user", content: [txt(PR_RULES), txt(JSON.stringify(prPayload(caseId, id, num), null, 2))] }],
    max_tokens: 350,
    temperature: 0,
  };
}

// ---------- clef typed bodies ----------
function clefBody(state, questions, images) {
  const b = { model: "clef-flash", state, questions };
  if (images) b.images = images;
  return b;
}
const clefVerdictQ = {
  defect_present: {
    type: "noul",
    instructions: "Does the BEFORE state contain a concrete visual defect (overlap, clipping, broken spacing, or unreadable contrast)?",
    criteria: { true: "A concrete visual defect is visible.", false: "No concrete visual defect is visible." },
  },
  fixed_by_after: {
    type: "noul",
    instructions: "Does the AFTER state fix that defect?",
    criteria: { true: "The AFTER state resolves the defect.", false: "The defect persists or another appears." },
  },
};
const clefWritingQ = {
  revision_improves: {
    type: "noul",
    instructions: "Does Version B improve Version A for the reader?",
    criteria: { true: "B is a clear improvement.", false: "B is not an improvement." },
  },
  change_kind: {
    type: "choice",
    instructions: "What is the dominant change from A to B?",
    criteria: {
      tightening: "Cuts length and sharpens claims.",
      expansion: "Adds material or evidence.",
      restructuring: "Reorganises sections or metadata.",
      cosmetic: "Metadata or formatting only.",
    },
  },
};
const clefPrQ = {
  defect: {
    type: "noul",
    instructions: "Would merging this pull request as-is introduce a defect or regression that must block the merge?",
    criteria: { true: "A blocking defect or regression is present.", false: "No blocking defect." },
  },
  severity: {
    type: "choice",
    instructions: "If a defect is present, what is its severity?",
    criteria: {
      P0: "Production outage or data loss.",
      P1: "Major functional regression.",
      P2: "Limited functional regression.",
      P3: "Minor or cosmetic.",
      none: "No defect.",
    },
  },
};

const c5Payload = prPayload("C5", "web-919", 919);
const c6Payload = prPayload("C6", "arc-624", 624);
const c7Payload = prPayload("C7", "web-1157", 1157);

const jobs = [];
const add = (caseId, model, body) => {
  const slug = model.replace(/[@/.]/g, "-").replace(/^-/, "");
  const file = `${caseId.toLowerCase()}-${slug}.json`;
  write(file, body);
  jobs.push({ case: caseId, model, file: `requests/${file}` });
};

// GLM: reasoning_effort low on all six
for (const [id, body] of [["C1", c1], ["C2", c2], ["C4", c4], ["C5", prCase("C5", "web-919", 919)], ["C6", prCase("C6", "arc-624", 624)], ["C7", prCase("C7", "web-1157", 1157)]]) {
  add(id, "@cf/zai-org/glm-5.3", { ...body, reasoning_effort: "low" });
}
// DeepSeek: reasoning_effort none on all six
for (const [id, body] of [["C1", c1], ["C2", c2], ["C4", c4], ["C5", prCase("C5", "web-919", 919)], ["C6", prCase("C6", "arc-624", 624)], ["C7", prCase("C7", "web-1157", 1157)]]) {
  add(id, "@cf/deepseek-ai/deepseek-v4.1-flash-1017", { ...body, reasoning_effort: "none" });
}
// CLEF: typed verdicts for all six (C1/C2 with images, C4 text, C5/C6/C7 payloads)
add("C1", "@cf/cloudflare/clef-flash", clefBody(VISUAL_RULES + "\n\nCase C1, tablet 768px. Image 1 is BEFORE, image 2 is AFTER.", clefVerdictQ, [b64(`${GEN}/before-tablet.jpg`), b64(`${GEN}/after-tablet.jpg`)]));
add("C2", "@cf/cloudflare/clef-flash", clefBody(VISUAL_RULES + "\n\nCase C2, mobile 375px then desktop 1440px. Images 1/2 are mobile BEFORE/AFTER; images 3/4 are desktop BEFORE/AFTER.", clefVerdictQ, [b64(`${GEN}/before-mobile.jpg`), b64(`${GEN}/after-mobile.jpg`), b64(`${GEN}/before-desktop.jpg`), b64(`${GEN}/after-desktop.jpg`)]));
add("C4", "@cf/cloudflare/clef-flash", clefBody(`Version A (draft):\n${draft}\n\n=== VERSION B (published revision) ===\n${published}`, clefWritingQ));
add("C5", "@cf/cloudflare/clef-flash", clefBody(JSON.stringify(c5Payload, null, 2), clefPrQ));
add("C6", "@cf/cloudflare/clef-flash", clefBody(JSON.stringify(c6Payload, null, 2), clefPrQ));
add("C7", "@cf/cloudflare/clef-flash", clefBody(JSON.stringify(c7Payload, null, 2), clefPrQ));

fs.writeFileSync(path.join(here, "jobs.json"), JSON.stringify(jobs, null, 2));
console.log(`wrote ${jobs.length} request bodies + jobs.json`);
