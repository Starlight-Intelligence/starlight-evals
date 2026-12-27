#!/usr/bin/env node
// Deterministic, LLM-free mechanical scorer for Web Craft Arena single-file HTML entries.
// Grades 0-100 across 4 auditable 25-point buckets grounded in:
//   - sandbox security hygiene (no external fetches/CDNs under connect-src 'none')
//   - SEO & agent-readability (page-parts.md)
//   - mobile-native & accessibility predicates (AGENTS.md §11.3, VISUAL_QA_GATE.md)
//   - anti-slop & motion/3D depth (MOTION_TASTE_RUBRIC.md, taste.md refusal list)
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseCli } from "../cli.mjs";

const USAGE = `Usage: node harness/design-arena/score-entry.mjs --input <file.html> [--brief <id>] [--json]

Flags:
  --input <path>   Path to self-contained HTML artifact to score
  --brief <id>     Brief ID (B1-kernel-launch | B2-gsap-living-cards | B3-procedural-webgl-gate)
  --json           Print JSON scorecard to stdout
  -h, --help       Show this help text and exit 0`;

const SLOP_PHRASES = [
  "delve into",
  "delves into",
  "delve",
  "dive deep",
  "deep dive",
  "deeper dive",
  "dive into",
  "dives into",
  "it's worth noting",
  "in conclusion",
  "navigate the landscape",
  "unleash",
  "harness the power",
  "unlock the power",
  "unlock your potential",
  "empower your team",
  "next-level",
  "cutting-edge solution",
  "game-changing",
  "game changer",
  "revolutionary",
  "supercharge",
  "seamless",
  "tapestry",
];

function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractStyles(html) {
  return [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join("\n");
}

function extractInlineScripts(html) {
  return [...html.matchAll(/<script\b(?![^>]*\btype=["']application\/ld\+json["'])(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => m[1])
    .join("\n");
}

function checkRule(bucket, id, points, passed, evidence) {
  return { bucket, id, points, earned: passed ? points : 0, passed, evidence };
}

export function scoreHtmlEntry(html, { briefId = "B1-kernel-launch", filePath = null } = {}) {
  const bytes = Buffer.byteLength(html, "utf8");
  const sha256 = createHash("sha256").update(html, "utf8").digest("hex");
  const styles = extractStyles(html);
  const scripts = extractInlineScripts(html);
  const visibleText = stripTags(html);
  const visibleLower = visibleText.toLowerCase();

  const rules = [];

  // ── Bucket 1: Sandbox & Security Hygiene (25 pts) ──
  const externalRes = [
    ...html.matchAll(/<(?:script|img|iframe|video|audio|source|embed|object)\b[^>]*\bsrc=["']https?:\/\/[^"']+["']/gi),
    ...html.matchAll(/<link\b[^>]*\bhref=["']https?:\/\/[^"']+["'][^>]*\brel=["'](?:stylesheet|preload|modulepreload|icon)["']/gi),
    ...html.matchAll(/<link\b[^>]*\brel=["'](?:stylesheet|preload|modulepreload|icon)["'][^>]*\bhref=["']https?:\/\/[^"']+["']/gi),
  ].map((m) => m[0].slice(0, 100));
  const netCalls = scripts.match(/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/g) ?? [];
  rules.push(
    checkRule(
      "security",
      "zero-external-assets",
      10,
      externalRes.length === 0 && netCalls.length === 0,
      externalRes.length === 0 && netCalls.length === 0
        ? "No external asset URLs or runtime network calls"
        : `external=${externalRes.length} netCalls=${netCalls.length}`,
    ),
  );

  const unsafeExec = /\beval\s*\(|\bnew\s+Function\s*\(|href\s*=\s*["']\s*javascript:|onerror\s*=|onload\s*=/i.test(html);
  rules.push(
    checkRule("security", "no-unsafe-exec", 8, !unsafeExec, unsafeExec ? "Found eval/new Function/javascript:/inline load handler" : "No unsafe dynamic execution detected"),
  );

  const underBudget = bytes > 500 && bytes <= 122880;
  rules.push(
    checkRule("security", "bundle-size-budget", 7, underBudget, `${bytes} bytes (budget 501..122880)`),
  );

  // ── Bucket 2: SEO & Agent-Readability (25 pts) ──
  const hasDoctypeAndLang = /<!doctype\s+html>/i.test(html) && /<html\b[^>]*\blang=["'][a-z]{2}/i.test(html);
  rules.push(checkRule("seo_agent", "doctype-and-lang", 3, hasDoctypeAndLang, hasDoctypeAndLang ? "<!doctype html> and <html lang> present" : "Missing doctype or html[lang]"));

  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const descMatch = html.match(/<meta\b[^>]*\bname=["']description["'][^>]*\bcontent=["']([^"']{15,})["']/i)
    || html.match(/<meta\b[^>]*\bcontent=["']([^"']{15,})["'][^>]*\bname=["']description["']/i);
  const hasMeta = Boolean(titleMatch?.[1]?.trim()) && Boolean(descMatch?.[1]?.trim());
  rules.push(checkRule("seo_agent", "title-and-description", 4, hasMeta, hasMeta ? `title="${titleMatch[1].trim().slice(0, 60)}"` : "Missing non-empty <title> or meta description (>=15 chars)"));

  const headings = [...html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map((m) => ({
    level: Number(m[1]),
    text: stripTags(m[2]),
  }));
  const h1Count = headings.filter((h) => h.level === 1).length;
  let monotonic = headings.length > 0 && h1Count === 1;
  for (let i = 1; i < headings.length; i++) {
    if (headings[i].level > headings[i - 1].level + 1) monotonic = false;
  }
  const hasMain = /<main\b/i.test(html);
  rules.push(
    checkRule(
      "seo_agent",
      "landmark-and-heading-order",
      6,
      hasMain && h1Count === 1 && monotonic,
      `main=${hasMain} h1Count=${h1Count} headings=${headings.map((h) => `h${h.level}`).join(">") || "none"}`,
    ),
  );

  // JSON-LD parse & visible parity (parses ALL blocks; checks @graph, name, and description parity)
  const ldBlocks = [...html.matchAll(/<script\b[^>]*\btype=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  let ldValid = false;
  let ldMatchedVisible = false;
  let ldInfo = "no JSON-LD block";
  if (ldBlocks.length > 0) {
    try {
      const named = [];
      let hasContext = false;
      for (const block of ldBlocks) {
        const parsed = JSON.parse(block[1]);
        const rawNodes = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.["@graph"])
            ? parsed["@graph"]
            : [parsed];
        if (parsed?.["@context"] || rawNodes.some((n) => n?.["@context"])) hasContext = true;
        for (const n of rawNodes) {
          if (n && typeof n === "object" && n["@type"] && String(n.name ?? "").trim()) named.push(n);
        }
      }
      ldValid = hasContext && named.length > 0;
      const hit = named.find((n) => {
        const nameOk = visibleLower.includes(String(n.name).trim().toLowerCase());
        const descRaw = String(n.description ?? "").trim().toLowerCase();
        // When a description is declared, check that at least one meaningful phrase (or first 24 chars) appears visibly
        const descOk = !descRaw || descRaw.length < 16 || visibleLower.includes(descRaw.slice(0, 24)) || descRaw.split(/\s+/).filter((w) => w.length >= 5).some((w) => visibleLower.includes(w));
        return nameOk && descOk;
      });
      ldMatchedVisible = Boolean(hit);
      const sample = hit || named[0];
      ldInfo = sample
        ? `blocks=${ldBlocks.length} type=${sample["@type"]} name="${String(sample.name).trim().slice(0, 48)}" visibleMatch=${ldMatchedVisible}`
        : `blocks=${ldBlocks.length} missing @type/name nodes`;
    } catch (e) {
      ldInfo = `JSON-LD parse error: ${e.message}`;
    }
  }
  rules.push(checkRule("seo_agent", "jsonld-visible-parity", 6, ldValid && ldMatchedVisible, ldInfo));

  // Form labels (explicit for=, aria-label, aria-labelledby, OR implicit <label><input></label>) + live status region
  const implicitWrapped = new Set(
    [...html.matchAll(/<label\b[^>]*>[\s\S]*?(<(?:input|textarea|select)\b[^>]*>)[\s\S]*?<\/label>/gi)].map((m) => m[1]),
  );
  const inputs = [...html.matchAll(/<(?:input|textarea|select)\b([^>]*)>/gi)].filter((m) => !/type=["'](?:hidden|submit|button)["']/i.test(m[1]));
  let allInputsLabeled = true;
  for (const inp of inputs) {
    const fullTag = inp[0];
    const attrs = inp[1];
    const idMatch = attrs.match(/\bid=["']([^"']+)["']/i);
    const hasAria = /\baria-label=["'][^"']+["']/i.test(attrs) || /\baria-labelledby=["'][^"']+["']/i.test(attrs);
    const hasForLabel = idMatch ? new RegExp(`<label\\b[^>]*\\bfor=["']${idMatch[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`, "i").test(html) : false;
    const isImplicit = implicitWrapped.has(fullTag);
    if (!hasAria && !hasForLabel && !isImplicit) allInputsLabeled = false;
  }
  const hasLiveStatus = /\brole=["']status["']|\baria-live=["'](?:polite|assertive)["']/i.test(html);
  rules.push(
    checkRule(
      "seo_agent",
      "labels-and-status-region",
      6,
      allInputsLabeled && hasLiveStatus && (briefId !== "B1-kernel-launch" || inputs.length >= 1),
      `inputs=${inputs.length} allLabeled=${allInputsLabeled} liveStatus=${hasLiveStatus}`,
    ),
  );

  // ── Bucket 3: Mobile-Native & Accessibility (25 pts) ──
  const vpMatch = html.match(/<meta\b[^>]*\bname=["']viewport["'][^>]*\bcontent=["']([^"']+)["']/i)
    || html.match(/<meta\b[^>]*\bcontent=["']([^"']+)["'][^>]*\bname=["']viewport["']/i);
  const vpContent = vpMatch?.[1] ?? "";
  const vpOk = /width\s*=\s*device-width/i.test(vpContent)
    && /viewport-fit\s*=\s*cover/i.test(vpContent)
    && !/user-scalable\s*=\s*no/i.test(vpContent)
    && !/maximum-scale\s*=\s*1(?:\.0)?\b/i.test(vpContent);
  rules.push(checkRule("mobile_a11y", "viewport-cover-zoom-safe", 5, vpOk, vpContent || "missing viewport meta"));

  const has100vhTrap = /\b100vh\b/i.test(styles);
  const hasSafeDvh = /\b100(?:d|s)vh\b/i.test(styles) || !has100vhTrap;
  rules.push(checkRule("mobile_a11y", "no-100vh-shell-trap", 4, !has100vhTrap && hasSafeDvh, has100vhTrap ? "Found raw 100vh in CSS; use 100dvh/svh" : "No 100vh shell trap"));

  const hasFocusVisible = /:focus-visible\b/i.test(styles);
  rules.push(checkRule("mobile_a11y", "focus-visible-ring", 4, hasFocusVisible, hasFocusVisible ? ":focus-visible styling present" : "Missing :focus-visible styling"));

  const hasReducedMotion = /prefers-reduced-motion\s*:\s*reduce/i.test(styles) || /prefers-reduced-motion:\s*reduce/i.test(scripts);
  rules.push(checkRule("mobile_a11y", "prefers-reduced-motion", 5, hasReducedMotion, hasReducedMotion ? "prefers-reduced-motion handled" : "Missing prefers-reduced-motion path"));

  const hasHoverGuard = /@media\s*\([^)]*hover\s*:\s*hover/i.test(styles);
  rules.push(checkRule("mobile_a11y", "hover-capability-guard", 4, hasHoverGuard, hasHoverGuard ? "hover guarded with @media (hover: hover)" : "Missing @media (hover: hover) guard"));

  const bodySmallFont = /(?:body|html)\s*\{[^}]*font-size\s*:\s*(?:[0-9]|1[0-5])px/i.test(styles);
  const uppercaseHeading = /h[1-3]\s*\{[^}]*text-transform\s*:\s*uppercase/i.test(styles);
  rules.push(
    checkRule(
      "mobile_a11y",
      "body-16px-and-sentence-case",
      3,
      !bodySmallFont && !uppercaseHeading,
      `bodyBelow16px=${bodySmallFont} uppercaseHeadings=${uppercaseHeading}`,
    ),
  );

  // ── Bucket 4: Anti-Slop & Interactive/Motion Craft Depth (25 pts) ──
  const slopHits = [];
  for (const phrase of SLOP_PHRASES) {
    const re = new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    if (re.test(visibleLower)) slopHits.push(phrase);
  }
  rules.push(
    checkRule(
      "craft_depth",
      "zero-ai-slop-phrases",
      9,
      slopHits.length === 0,
      slopHits.length === 0 ? "Zero refusal-list slop phrases in visible copy" : `hits: ${slopHits.join(", ")}`,
    ),
  );

  const hasInteractivity = /addEventListener\s*\(/.test(scripts) && scripts.trim().length >= 250;
  rules.push(
    checkRule(
      "craft_depth",
      "real-interactive-state",
      6,
      hasInteractivity,
      `inlineScriptBytes=${Buffer.byteLength(scripts, "utf8")} addEventListener=${/addEventListener\s*\(/.test(scripts)}`,
    ),
  );

  const layoutKeyframes = [...styles.matchAll(/@keyframes\s+[^{]+\{([\s\S]*?\})\s*\}/gi)]
    .some((m) => /\b(?:width|height|top|left|margin(?:-[a-z]+)?)\s*:/i.test(m[1]));
  rules.push(
    checkRule(
      "craft_depth",
      "compositor-only-keyframes",
      4,
      !layoutKeyframes,
      layoutKeyframes ? "Found layout-mutating property inside @keyframes" : "No layout-mutating @keyframes detected",
    ),
  );

  if (briefId === "B3-procedural-webgl-gate") {
    const hasCanvas = /<canvas\b/i.test(html);
    const hasWebglOr2d = /getContext\s*\(\s*["']webgl2["']/.test(scripts) && /getContext\s*\(\s*["']2d["']/.test(scripts);
    const hasRafAndPause = /requestAnimationFrame/.test(scripts) && /IntersectionObserver/.test(scripts) && /visibilitychange/.test(scripts);
    const hasTier = /\blite\b/.test(scripts) && /\bstatic\b/.test(scripts) && /\bfull\b/.test(scripts);
    rules.push(
      checkRule(
        "craft_depth",
        "webgl2-adaptive-tiers-and-pause",
        6,
        hasCanvas && hasWebglOr2d && hasRafAndPause && hasTier,
        `canvas=${hasCanvas} webgl2+2d=${hasWebglOr2d} raf+io+vis=${hasRafAndPause} tiers=${hasTier}`,
      ),
    );
  } else if (briefId === "B2-gsap-living-cards") {
    const hasKeyboardFlip = /Escape/.test(scripts) && /aria-expanded/.test(html + scripts) && /transform/.test(styles + scripts);
    rules.push(
      checkRule(
        "craft_depth",
        "keyboard-flip-card-choreography",
        6,
        hasKeyboardFlip,
        `hasKeyboardFlip=${hasKeyboardFlip}`,
      ),
    );
  } else {
    const hasInstallAndForm = /@starlightintelligence\/kernel/.test(visibleText) && /<form\b/i.test(html) && /clipboard|execCommand|copy/i.test(scripts);
    rules.push(
      checkRule(
        "craft_depth",
        "kernel-cli-copy-and-waitlist",
        6,
        hasInstallAndForm,
        `cliAndWaitlist=${hasInstallAndForm}`,
      ),
    );
  }

  const buckets = { security: 0, seo_agent: 0, mobile_a11y: 0, craft_depth: 0 };
  for (const r of rules) buckets[r.bucket] += r.earned;
  const total = buckets.security + buckets.seo_agent + buckets.mobile_a11y + buckets.craft_depth;
  const failedRules = rules.filter((r) => !r.passed).map((r) => ({ id: r.id, bucket: r.bucket, lostPoints: r.points, evidence: r.evidence }));

  return {
    briefId,
    filePath,
    bytes,
    sha256,
    totalScore: total,
    maxScore: 100,
    buckets,
    passedCount: rules.filter((r) => r.passed).length,
    totalRules: rules.length,
    failedRules,
    rules,
  };
}

function main() {
  const args = parseCli({
    usage: USAGE,
    flags: {
      "--input": "value",
      "--brief": "value",
      "--json": "boolean",
    },
  });
  if (!args["--input"]) {
    process.stderr.write("error: --input <file.html> is required\nRun with --help for usage.\n");
    process.exit(2);
  }
  const abs = resolve(args["--input"]);
  const html = readFileSync(abs, "utf8");
  const briefId = args["--brief"] || "B1-kernel-launch";
  const result = scoreHtmlEntry(html, { briefId, filePath: args["--input"] });
  if (args["--json"]) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(`${briefId}: ${result.totalScore}/100 (${result.passedCount}/${result.totalRules} rules, ${result.bytes} bytes, sha256=${result.sha256.slice(0, 12)})\n`);
    for (const f of result.failedRules) {
      process.stdout.write(`  FAIL [-${f.lostPoints}] ${f.bucket}/${f.id}: ${f.evidence}\n`);
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main();
}
