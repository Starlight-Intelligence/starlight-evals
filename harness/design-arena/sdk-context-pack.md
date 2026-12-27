# Starlight Living Design & WebMCP Context Pack (Mode 2: SDK-Assisted)

This pack is supplied exclusively to `sdk-assisted` contestants in Web Craft Arena Round 1 so Skill/SDK Lift (Delta = SDK score minus Raw score) is measured cleanly on the exact same model and brief.

## 1. Visual Hierarchy & Editorial Craft (`brand-packs/frankx/COPY.md` & `taste.md`)
- **Sentence case everywhere** for headings, nav items, buttons, badges, and table headers. Avoid ALL-CAPS headings or uppercase paragraphs (at most one short <= 3 word eyebrow if needed, better none).
- **Quiet obsidian / slate depth** (`#09090b` canvas, `#111114` surface, `rgba(255,255,255,0.08)` hairline borders, `#f4f4f5` primary ink, `#a1a1aa` secondary ink) paired with restrained single-hue accents (emerald `#10b981` for systems/verified, subtle amber `#f59e0b` for harmonic/mythic highlights). No generic diagonal purple-to-blue gradients.
- **Typography floor:** `body` font-size `>= 16px`, comfortable line-height (`1.5–1.65`), system font stack with serif display accent option (`Georgia, 'Times New Roman', serif`) and crisp monospace (`ui-monospace, SFMono-Regular, Menlo, monospace`) for commands, SHAs, and receipts. Zero external font CDNs.
- **Copy discipline:** Concrete nouns and active verbs. Put the product name, audience, proof anchor, and next action inside the first screen. Ban AI-slop clichés completely: `delve`, `dive into`, `deep dive`, `unleash`, `empower`, `supercharge`, `revolutionary`, `game-changing`, `next-level`, `seamless`, `unlock the power`, `tapestry`, `it's worth noting`, `in conclusion`.
- **Honest scarcity only:** Waitlist-first, zero fake checkout buttons, zero fake countdown timers, zero invented testimonials, seat counts, or unverified revenue figures.

## 2. Mobile-Native Predicates (`AGENTS.md` §11.3 & `VISUAL_QA_GATE.md`)
- Always include: `<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5, viewport-fit=cover">`.
- Never disable pinch-zoom (`user-scalable=no` and `maximum-scale=1` are forbidden).
- Use `min-height: 100dvh` (never `100vh` or `height: 100vh` shell traps).
- Pad edges/footers with `env(safe-area-inset-*)`.
- Touch targets `>= 44px` tall on primary interactive controls.
- Form inputs `font-size: 16px` minimum so iOS Safari never auto-zooms.
- Explicit `:focus-visible` ring styling (`outline: 2px solid ...; outline-offset: 3px`) on every interactive element.
- Guard all hover effects inside `@media (hover: hover) and (pointer: fine) { ... }`.
- Honor `@media (prefers-reduced-motion: reduce)` so every layout and visual artifact renders a complete, legible resting frame with zero active animation loops.

## 3. Agent-Readability Contract (`page-parts.md` & WebMCP mindset)
- Single semantic `<h1>`, monotonic heading order (`h1` -> `h2` -> `h3`, never skip levels), wrapped inside `<main>`.
- Every fact (product name, description, audience, what is included, stage/status, install command, limits) must exist as real visible HTML text.
- Embed a valid `<script type="application/ld+json">` object (`SoftwareApplication` or `WebPage`) whose `name` and core description match the visible `<h1>` / copy verbatim.
- Every `<input>` / `<select>` / `<textarea>` needs a matching `<label for="...">` (or explicit `aria-label`).
- Every async or interactive action (copy command, form submit, filter/toggle, mode switch, tier change) ends in a clear text message inside a `role="status"` or `aria-live="polite"` region.

## 4. Motion & Adaptive 3D Contract (`MOTION_TASTE_RUBRIC.md` & `starlight-liquid`)
- Motion explains state, focus, or hierarchy — never decorate body text or trap reading.
- Animate compositor-only properties (`transform`, `opacity`, `clip-path`). Never write `@keyframes` mutating `width`, `height`, `top`, `left`, or `margin`.
- Use crisp durations: hover/focus `80–160ms`, small state change `120–220ms`, panel/FLIP expansion `220–380ms`.
- For canvas/WebGL2 artifacts:
  1. Resolve tier once (`full` / `lite` / `static`): `static` when `prefers-reduced-motion: reduce`; `lite` when WebGL2 missing, `navigator.connection?.saveData`, or low hardware; `full` otherwise.
  2. Run a rolling frame-time governor: if sustained frame duration exceeds `24ms`, step down from `full` to `lite` automatically.
  3. Pause `requestAnimationFrame` on `IntersectionObserver` offscreen exit AND `document.visibilitychange` (`document.hidden`).
  4. Reserve container geometry (`aspect-ratio` / `min-height`) before JS runs so CLS = 0.

## 5. Sandbox Execution Contract (Strict Zero-Network Single File)
- Deliver **one complete `<!doctype html>` document** with all CSS inside `<style>` and all JS inside `<script>`.
- Zero external `<script src="http...">`, `<link href="http...">`, `<img src="http...">`, `fetch(...)`, `XMLHttpRequest`, `WebSocket`, `eval(...)`, or `new Function(...)`.
- Keep total file size comfortably under `120 KB`.
