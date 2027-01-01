#!/usr/bin/env node
// Deterministic, LLM-free mechanical scorer for Web Craft Arena single-file HTML entries.
// Grades 0-100 across 4 auditable 25-point buckets grounded in:
//   - sandbox security hygiene (no external fetches/CDNs under connect-src 'none')
//   - SEO & agent-readability (page-parts.md)
//   - mobile-native & accessibility predicates (AGENTS.md §11.3, VISUAL_QA_GATE.md)
//   - anti-slop & motion/3D depth (MOTION_TASTE_RUBRIC.md, taste.md refusal list)
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Script } from "node:vm";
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

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, " ");
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, " ");
}

// `/` starts a regex literal after these tokens (or at the start of a script), never a comment.
// A scanner that only knows strings would read the `//` inside `/\/\//` as a line comment and
// truncate valid code, so regex bodies (with escapes and character classes) are copied intact.
const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);
const REGEX_PRECEDING_PUNCT = new Set([
  "(",
  "[",
  "{",
  "}",
  ",",
  ";",
  ":",
  "?",
  "=",
  "!",
  "&",
  "|",
  "^",
  "~",
  "+",
  "-",
  "*",
  "%",
  "<",
  ">",
  "/",
]);

function scanRegexLiteral(src, start) {
  let i = start + 1;
  let inClass = false;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\n" || ch === "\r") return null; // regex literals cannot span lines
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      i += 1;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      i += 1;
      continue;
    }
    if (ch === "/") {
      let end = i + 1;
      while (end < src.length && /[A-Za-z]/.test(src[end])) end += 1; // flags
      return { end, literal: src.slice(start, end) };
    }
    i += 1;
  }
  return null;
}

function stripJsComments(src) {
  let out = "";
  let i = 0;
  let regexAllowed = true;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < src.length) {
        const c = src[i];
        out += c;
        if (c === "\\" && i + 1 < src.length) {
          out += src[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      regexAllowed = false;
      continue;
    }
    if (ch === "/" && next === "/") {
      out += " ";
      i += 2;
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      out += " ";
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    if (ch === "/" && regexAllowed) {
      const regex = scanRegexLiteral(src, i);
      if (regex) {
        out += regex.literal;
        i = regex.end;
        regexAllowed = false;
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < src.length && /[A-Za-z0-9_$]/.test(src[end])) end += 1;
      const word = src.slice(i, end);
      out += word;
      i = end;
      regexAllowed = REGEX_PRECEDING_KEYWORDS.has(word);
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let end = i + 1;
      while (end < src.length && /[0-9A-Za-z_.]/.test(src[end])) end += 1;
      out += src.slice(i, end);
      i = end;
      regexAllowed = false;
      continue;
    }
    if (ch === "+" && next === "+") {
      out += "++";
      i += 2;
      regexAllowed = false;
      continue;
    }
    if (ch === "-" && next === "-") {
      out += "--";
      i += 2;
      regexAllowed = false;
      continue;
    }
    out += ch;
    i += 1;
    if (!/\s/.test(ch)) regexAllowed = REGEX_PRECEDING_PUNCT.has(ch);
  }
  return out;
}

function extractInlineStyleAttrs(html) {
  return [...html.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)]
    .map((m) => m[1] ?? m[2] ?? "")
    .join("\n");
}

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

const EXECUTABLE_SCRIPT_TYPES = new Set([
  "",
  "module",
  "text/javascript",
  "application/javascript",
  "text/ecmascript",
  "application/ecmascript",
  "text/javascript1.0",
  "text/javascript1.1",
  "text/javascript1.2",
  "text/javascript1.3",
  "text/javascript1.4",
  "text/javascript1.5",
  "text/jscript",
  "text/livescript",
  "text/x-ecmascript",
  "text/x-javascript",
  "application/x-ecmascript",
  "application/x-javascript",
]);

function extractInlineScripts(html) {
  const out = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = match[1] ?? "";
    if (/\bsrc\s*=/i.test(attrs)) continue;
    let isModule = false;
    const typeMatch = attrs.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (typeMatch) {
      const rawType = (typeMatch[1] ?? typeMatch[2] ?? typeMatch[3] ?? "").trim().toLowerCase();
      if (!EXECUTABLE_SCRIPT_TYPES.has(rawType)) continue;
      isModule = rawType === "module";
    }
    out.push({ isModule, code: match[2] ?? "" });
  }
  return out;
}

function isValidClassicScript(code) {
  try {
    new Script(code);
    return true;
  } catch {
    return false;
  }
}

function isValidModuleScript(code) {
  const res = spawnSync(process.execPath, ["--input-type=module", "--check"], {
    input: code,
    encoding: "utf8",
  });
  return res.status === 0;
}

function checkRule(bucket, id, points, passed, evidence) {
  return { bucket, id, points, earned: passed ? points : 0, passed, evidence };
}

function readAttribute(attrs, name) {
  const re = new RegExp(`(?:^|[\\s/])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = re.exec(attrs);
  if (!m) return null;
  return m[1] ?? m[2] ?? m[3] ?? "";
}

// A self-contained entry embeds everything it needs: data: URIs and in-page #fragments are
// allowed, while external, root-relative (/theme.css) and relative (./app.js) references all
// depend on files outside the exported HTML and are rejected.
function isNonEmbeddedUrl(raw) {
  const value = String(raw ?? "").trim();
  if (!value) return false;
  if (value.startsWith("#")) return false;
  if (/^data:/i.test(value)) return false;
  return true;
}

function srcsetUrls(srcset) {
  const urls = [];
  let i = 0;
  const src = srcset.trim();
  while (i < src.length) {
    while (i < src.length && /[\s,]/.test(src[i])) i += 1;
    if (i >= src.length) break;
    const start = i;
    while (i < src.length && !/\s/.test(src[i])) i += 1;
    urls.push(src.slice(start, i));
    while (i < src.length && src[i] !== ",") i += 1;
    if (i < src.length) i += 1;
  }
  return urls;
}

function inspectHtmlAssetTag(tagString, push) {
  const m = /^<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>$/i.exec(tagString.trim());
  if (!m) return;
  const tag = m[1].toLowerCase();
  const attrs = m[2] ?? "";
  if (["script", "img", "iframe", "video", "audio", "source", "embed", "object"].includes(tag)) {
    for (const attrName of tag === "object" ? ["data", "src"] : ["src"]) {
      const value = readAttribute(attrs, attrName);
      if (value !== null && isNonEmbeddedUrl(value)) push(`${tag}[${attrName}]`, value);
    }
    if (tag === "img" || tag === "source") {
      const srcset = readAttribute(attrs, "srcset");
      if (srcset) {
        for (const url of srcsetUrls(srcset)) {
          if (isNonEmbeddedUrl(url)) push(`${tag}[srcset]`, url);
        }
      }
    }
    if (tag === "video") {
      const poster = readAttribute(attrs, "poster");
      if (poster !== null && isNonEmbeddedUrl(poster)) push("video[poster]", poster);
    }
  } else if (tag === "link") {
    const rel = (readAttribute(attrs, "rel") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const assetRel = rel.some((token) =>
      ["stylesheet", "preload", "modulepreload", "icon", "apple-touch-icon", "manifest"].includes(token),
    );
    if (assetRel) {
      const href = readAttribute(attrs, "href");
      if (href !== null && isNonEmbeddedUrl(href)) push("link[href]", href);
    }
  }
}

function findExternalAssetRefs(html, css) {
  const refs = [];
  const push = (label, value) => refs.push(`${label}=${String(value).trim().slice(0, 80)}`);
  // Scan tags outside script/style bodies so JS strings that look like HTML are not misread.
  const tagPattern = /(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)|(<[a-zA-Z][a-zA-Z0-9-]*\b[^>]*>)/gi;
  for (const match of html.matchAll(tagPattern)) {
    if (match[1]) inspectHtmlAssetTag(match[1], push);
    else if (match[5]) inspectHtmlAssetTag(match[5], push);
  }
  for (const match of css.matchAll(/\burl\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi)) {
    const value = match[1] ?? match[2] ?? match[3] ?? "";
    if (isNonEmbeddedUrl(value)) push("css url", value);
  }
  for (const match of css.matchAll(/@import\s+(?:url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)|"([^"]*)"|'([^']*)')/gi)) {
    const value = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? "";
    if (isNonEmbeddedUrl(value)) push("css @import", value);
  }
  return refs;
}

export function scoreHtmlEntry(html, { briefId = "B1-kernel-launch", filePath = null } = {}) {
  const bytes = Buffer.byteLength(html, "utf8");
  const sha256 = createHash("sha256").update(html, "utf8").digest("hex");
  const activeHtml = stripHtmlComments(html);
  const styles = extractStyles(activeHtml);
  const activeStyles = stripCssComments(styles);
  const allCss = `${activeStyles}\n${stripCssComments(extractInlineStyleAttrs(activeHtml))}`;
  const scriptBlocks = extractInlineScripts(activeHtml);
  const activeBlocks = scriptBlocks
    .map((b) => ({ isModule: b.isModule, activeCode: stripJsComments(b.code) }))
    .filter((b) => b.activeCode.trim().length > 0);
  const activeScripts = activeBlocks.map((b) => b.activeCode).join("\n");
  const visibleText = stripTags(html);
  const visibleLower = visibleText.toLowerCase();

  const scriptSyntaxValid =
    activeBlocks.length > 0 &&
    activeBlocks.every((b) => (b.isModule ? isValidModuleScript(b.activeCode) : isValidClassicScript(b.activeCode)));

  const rules = [];

  // ── Bucket 1: Sandbox & Security Hygiene (25 pts) ──
  const externalRes = findExternalAssetRefs(activeHtml, allCss);
  const netCalls = activeScripts.match(/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/g) ?? [];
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

  const unsafeExec = /\beval\s*\(|\bnew\s+Function\s*\(/i.test(activeScripts) || /href\s*=\s*["']\s*javascript:|onerror\s*=|onload\s*=/i.test(activeHtml);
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

  const hasReducedMotion = /prefers-reduced-motion\s*:\s*reduce/i.test(activeStyles) || /prefers-reduced-motion:\s*reduce/i.test(activeScripts);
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

  const hasInteractivity =
    scriptSyntaxValid &&
    /addEventListener\s*\(/.test(activeScripts) &&
    activeScripts.trim().length >= 250;
  rules.push(
    checkRule(
      "craft_depth",
      "real-interactive-state",
      6,
      hasInteractivity,
      `activeScriptBytes=${Buffer.byteLength(activeScripts, "utf8")} scriptSyntaxValid=${scriptSyntaxValid} addEventListener=${/addEventListener\s*\(/.test(activeScripts)}`,
    ),
  );

  const layoutKeyframes = [...activeStyles.matchAll(/@keyframes\s+[^{]+\{([\s\S]*?\})\s*\}/gi)]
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
    const hasCanvas = /<canvas\b/i.test(activeHtml);
    const hasWebglOr2d = scriptSyntaxValid && /getContext\s*\(\s*["']webgl2["']/.test(activeScripts) && /getContext\s*\(\s*["']2d["']/.test(activeScripts);
    const hasRafAndPause = scriptSyntaxValid && /requestAnimationFrame/.test(activeScripts) && /IntersectionObserver/.test(activeScripts) && /visibilitychange/.test(activeScripts);
    const hasTier = scriptSyntaxValid && /\blite\b/.test(activeScripts) && /\bstatic\b/.test(activeScripts) && /\bfull\b/.test(activeScripts);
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
    const hasKeyboardFlip = scriptSyntaxValid && /Escape/.test(activeScripts) && /aria-expanded/.test(activeHtml + activeScripts) && /transform/.test(activeStyles + activeScripts);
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
    const hasInstallAndForm = scriptSyntaxValid && /@starlightintelligence\/kernel/.test(visibleText) && /<form\b/i.test(activeHtml) && /clipboard|execCommand|copy/i.test(activeScripts);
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
