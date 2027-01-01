# Craft Receipt — Web Craft Arena, Cloudflare Sandbox & Living UI SDK

Date: 2026-12-27
Owner lane: `agent/gemini/web-craft-arena-r1` (`starlight-evals`) · companion branches `agent/gemini/design-arena-worker` (`starlight-cloud-agents`) · `agent/gemini/design-lab-arena-sdk` (`frankx.ai-vercel-website`).

---

## 1. Research

- **Buyer:** AI engineers, founders, and solo builders choosing a coding model + agent harness to build public websites that look sharp, animate cleanly, stay accessible on phones, and expose structured HTML for browser agents.
- **What they use today:** Blind crowdsourced single-prompt arenas (`designarena.ai` / `arena.ai`), copy-paste Tailwind snippet libraries (`21st.dev`, `magicui.design`), and vendor launch demos without reproducible receipts or SDK-lift comparisons.
- **Primary sources inspected (2026-12-27):**
  1. Cloudflare Workers Builds, Static Assets, R2, D1, KV, and Browser Rendering free-tier limits (`https://developers.cloudflare.com/`) — confirmed 10 GB R2 free tier ($0 egress), 5M D1 reads/day, 100k dynamic Worker reqs/day, 20k static files/Worker.
  2. GSAP No-Charge Standard License (`https://gsap.com/`, `https://webflow.com/`) — confirmed GSAP core + former Club plugins are free for commercial sites and coded UI kits, prohibited only inside competing visual/no-code animation editors.
  3. DesignArena / WebDev Arena blind pairwise Elo methodology (`https://designarena.ai/`, `https://arena.ai/`).
  4. Internal estate doctrines: `TRUTH.md` §2 & §11, `AGENTS.md` §5b.1 & §11.3, `design-agent-standards/VISUAL_QA_GATE.md`, `design-agent-standards/MOTION_TASTE_RUBRIC.md`, `.starlight/policies/page-parts.md`, and `starlight-design-intelligence/brand-packs/frankx/COPY.md`.

---

## 2. Bar — 3 External Reference Bars Beaten on One Stated Dimension Each

| External reference bar | Dimension where ours beats it | Measured / verified evidence | Current honest gap |
|---|---|---|---|
| **DesignArena / WebDev Arena** (`designarena.ai`, `arena.ai`) | **Measured Skill/SDK Lift + deterministic §11/WebMCP gate separation.** Evaluates the exact same model raw vs context-pack-assisted alongside reproducible rule receipts and SHA-256 hashes. | `round-2026-12-27-web-craft-01.json`: 18 entries, 24 blind cross-provider verdicts, 6/6 inter-judge agreement, `scoreSpread = 18.0` (`>= 15` bar). | `browser_capture_status: pending_live_render` (source-based blind judging only; local Chromium held by RAM floor). |
| **21st.dev / Magic UI** (`21st.dev`, `magicui.design`) | **License-audited, adaptive `full/lite/static` motion & WebMCP primitives.** Every registry item ships clean MIT / GSAP No-Charge licensing, zero Commons-Clause deps, zero `100vh` traps, and automated contract drift checks. | `tests/living-ui-registry-contract.test.mjs` verifies all 9 `public/r/registry.json` items byte-for-byte against tracked source. | Live interactive browser FPS/CWV captures remain pending on Vercel Preview. |
| **Vercel Blog / Stripe Press** (`vercel.com/blog`, `stripe.com/press`) | **Reproducible, opaque-origin blind A/B sandboxes backed by a $0 Cloudflare R2/D1 edge Worker.** Visitors compare live interactive builds before seeing model identities, with atomic optimistic-concurrency Elo updates. | `starlight-cloud-agents/design-arena`: CSP `sandbox allow-scripts; connect-src 'none'` (zero same-origin privileges), fail-closed `503`/`401` publish, `2/2` unit tests against `dist/index.js`. | Worker is staged only (`wrangler.jsonc` placeholder D1 ID; deploy & wildcard DNS are human-gated). |

---

## 3. Refinement Pass & Empirical Round 1 Results

### Key Round 1 Empirical Finding (No Spinning)
- **18 artifacts** across 6 contestants × 3 briefs (`B1-kernel-launch`, `B2-gsap-living-cards`, `B3-procedural-webgl-gate`), **24 blind cross-provider verdicts** (12 OpenAI `gpt-6.3-astra`, 12 Anthropic `claude-opus-5-6`), **6/6 (100%) inter-judge agreement** on shared pairs.
- Static mechanical checks saturated at **94–100/100**, whereas blind cross-provider judging produced a **36-point spread (50–86)** and caught real crashes missed by static regexes:
  - `glm-53-sdk` B3 (100/100 mechanical) calls `getContext('2d')` on a canvas already bound to WebGL2, causing a `null` crash on lite fallback.
  - `glm-53-sdk` B2 (100/100 mechanical) leaves reopened card panels trapped at `opacity: 0`.
- **Prescriptive prose context pack vs raw one-shot (honest Skill Lift):**
  - `meanDeltaMechanical = -1.33`, `meanDeltaJudge = -4.07`, `meanDeltaOverall = -2.70`.
  - Only matched pair with positive lift: `claude-sonnet-5-6` on `B2-gsap-living-cards` (`+2` mechanical, `+8` blind judge, `+5.0` overall).
  - DeepSeek SDK cut bundle sizes roughly in half (`47→28 KB`, `59→36 KB`, `63→32 KB`) while keeping 18/18 rules green, but raw prompts scored higher on source craft in 5 of 6 matched pairs.
  - **Implication:** Prescriptive markdown checklists alone do not reliably raise frontier craft. Shipping **tested, installable TypeScript primitives (`/r/registry.json`) + runtime browser QA** is the higher-leverage path.

### Concrete Refinement Changes (Second Pass)
- `score-entry.mjs`: added multi-block + `@graph` JSON-LD parsing, description parity, and implicit `<label><input></label>` support.
- `blind-judge-pack.mjs`: replaced model-named `pairId`s with strictly opaque `P01..P18` IDs so contestant names live solely in `key-map.json`.
- `export-round.mjs`: enforced SHA-256 and entry presence checks on every verdict, nulled incomparable `deltaOverall`, and derived `limitations[]` from actual run data.
- `starlight-cloud-agents/design-arena`: added `version` column and atomic guarded `INSERT INTO votes ... SELECT ... WHERE EXISTS` + conditional `UPDATE elo_ratings` with 3-retry loop; synced `package-lock.json`.
- `frankx.ai-vercel-website`: escaped JSON-LD `<` as `\u003c`, wrapped `onWaitlistSubmit` before committing state, removed text animation from `GsapChoreographyCard`, enforced `connect-src 'none'` meta CSP and `prefers-reduced-motion` `matchMedia` shim inside `ArenaSplitComparator`, required exact matching-model opposite-mode pairs on `/design-lab`, switched eyebrows to sentence case, enforced 44px touch targets on `/r/*.json` links, and replaced ARIA tabs with pressed buttons.

---

## 4. Cross-Provider Critique (Maker ≠ Checker)

All implementation files were written by Gemini (`agent/gemini/*`) and independently reviewed read-only by **OpenAI Codex (`gpt-6.3-astra`)**, with Round 1 judging split across **OpenAI (`gpt-6.3-astra`)** and **Anthropic (`claude-opus-5-6`)**:

1. **Review #1 (`gpt-6.3-astra` on `starlight-cloud-agents/design-arena` + `starlight-evals/harness/design-arena`):**
   - Found 0 P0, **4 P1**, **3 P2**. All 7 fixed and re-verified (`design-arena` `build=0 / typecheck=0 / test=2/2`, `package-lock.json` synced; `design-arena-eval.test.mjs` `6/6 pass`).
   - Confirmed `wrangler.jsonc` does NOT bind legacy trading DB `0f4f9ca7-...`.
2. **Review #2 (`gpt-6.3-astra` on `frankx.ai-vercel-website` Design Lab & Living UI SDK):**
   - Found 0 P0, **3 P1**, **7 P2**. All 10 fixed and registry payloads regenerated byte-for-byte.
3. **Unverified scope (stated honestly):**
   - Live headless browser screenshots, measured runtime contrast, frame-time telemetry, and production Cloudflare deploy remain pending outside this run's local RAM/human gates.
