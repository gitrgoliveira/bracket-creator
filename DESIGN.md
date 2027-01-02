# DESIGN.md

Design system reference for the bracket-creator web frontends.

Use this doc when adding UI, naming a new class, picking a color, or reviewing a screen for consistency. It is the source of truth for the visual language; the CSS file is the source of truth for exact values.

## Contents

1. [Surfaces](#1-surfaces): what frontends ship in this repo
2. [Principles](#2-principles): six rules that shape every decision
3. [Design tokens](#3-design-tokens): colors, typography, spacing, radius, shadows, motion, breakpoints, z-index
4. [Components](#4-components): buttons, cards, badges, modals, match cards, pools, score input, …
5. [Patterns](#5-patterns): page shell, admin workspace, viewer shell, running signal
6. [Accessibility](#6-accessibility)
7. [Frontend conventions](#7-frontend-conventions): naming, JSX→surface map, Preact primitives, build pipeline
8. [Bracket generator (`web/`)](#8-bracket-generator-web): legacy form-only surface
9. [Adding to the system](#9-adding-to-the-system): **start here** when introducing new patterns

**Quick start by goal:**
- *Picking a color* → §3
- *Naming a class or finding the right component* → §4 (component index, then drill in)
- *Adding a new component or pattern* → §9 first, then §4 for the closest existing example
- *Touching the running-match UI* → §4 Match cards, then §5 Running signal
- *Writing an admin screen* → §7 JSX→surface map, then §4 component index

## 1. Surfaces

The repo ships two frontends, both embedded into the Go binary at build time:

| Surface | Path | Purpose | Stack |
|---|---|---|---|
| **Mobile app** | [web-mobile/](web-mobile/) | Tournament admin + spectator/player viewer for the `mobile-app` command. **Primary surface.** | Preact, with JSX compiled to `React.createElement` via esbuild's classic transform (see the `frontend/build` target in the [Makefile](Makefile)). Single >10,000-line `styles.css`. |
| **Bracket generator** | [web/](web/) | One-shot Excel-bracket generator served by the `serve` command. | Bootstrap 5.3 + plain JS, with light overrides in `web/css/styles.css` |

When extending the design system, **mobile-app is the canonical surface**. The bracket generator is a form; keep it functional and visually simple, don't import mobile-app patterns.

> Adding a new component, color, or pattern? Read [§9 Adding to the system](#9-adding-to-the-system) first: it's a 6-step checklist that prevents most consistency drift.

## 2. Principles

1. **Clarity over decoration.** Operators run tournaments under time pressure; a glanceable card beats a beautiful one. No gratuitous animation, no decorative shadows.
2. **Kendo first.** Red (Aka) and White (Shiro) are positional, never swapped. Web bracket cards put Aka first/top; the horizontal scoreboard and list rows put Shiro left / Aka right; Excel puts White in the left column. The two sides must be **distinguishable at a glance on every surface**: the distinction is carried by *treatment*, not hue alone (so it survives glare, projectors, and color-blindness): Aka = solid/red-tinted fill, Shiro = framed white (cool border + diagonal hatch) so "white" never dissolves into the page. **Color area must scale with the surface.** A full-screen scoreboard sets large names and figures in each side's colour; a dense schedule row cannot rely on a 5px spine. Give each side a tinted cell or a colored header so the signal stays legible as the component shrinks. **Not a badge**: a tinted surface carries no SHIRO/AKA badge (operator ruling 2026-09-20, bc-sccl). See [§4 Match cards](#match-cards-bc-match), [§4 Aka/Shiro side treatment](#akashiro-side-treatment), and [match-results-and-marks.md](.claude/rules/match-results-and-marks.md) "Match Colors" for the full rule.
3. **Running state is loud, but not red.** Anything currently happening on a court gets the **`--accent` (navy) treatment**: navy border, soft-navy ring, navy dot. Anything else stays neutral. Don't dilute it. **Red is reserved for Aka (side) and danger only.** Running state must never use red, so the two never collide on the same card (a running match still shows its Aka side in red while the running ring stays navy).

   **Motion is reserved for attention, never for "this is normal and ongoing"** (operator ruling, 2026-09-19: a pulse "would mean it needs an action or it's a warning"; the running state "does not need a pulse"). A pulse means one of two things: a **warning** (the SSE connection dropped) or an **expected operator action** (a tied team encounter waiting on a daihyosen). Ordinary ongoing state, a match currently running, a write in flight, is carried by **hue and treatment alone**: the running dot keeps its navy fill and soft ring, it simply doesn't move. A state that qualifies for attention *may* pulse, but nothing requires it to: a static amber banner (`.alert--warn`) with an icon and a call to action is fully compliant, since motion is a permission, not an obligation.

   Hue inside a pulse follows the token table (§3), not a fixed two-value vocabulary: `--danger`/red for a warning that risks data (the dropped-connection dot), `--accent`/navy for an expected action rooted in the running/court language (`.daihyosen-controls--tied`, waiting on a rep bout). A pulse may also depart from its token's usual hue where the surface's own contrast demands it (the sustained-outage strip is solid red, so its dot pulses white/`--accent-fg` rather than red-on-red): that's a contrast accommodation, not a new hue rule, and doesn't license inventing others.

   Progress indicators sit outside this principle: they show work under way (the loading spinner) or the time left before a page turns (the lobby's page-cycle bar), not "look here." The spinner stops when the work finishes; the bar shows only while the lobby turns pages.
4. **Touch-friendly dense surfaces.** Operators score on tablets; players check brackets on phones. The existing pattern bumps tap targets under `@media (pointer: coarse)`, see `.btn--icon-sm` at 44px in [styles.css](web-mobile/css/styles.css). Aim for ≥ 36px in shared surfaces, ≥ 44px under coarse pointers.
5. **Status drives color, color doesn't drive meaning.** The pipeline `setup → draw-ready → pools → knockout → completed` has its own palette; reuse the existing `.badge--*` rather than inventing local hues.
6. **Domain coupling is allowed.** Class names like `.bc-tree`, `.pool__table`, `.podium-step` exist because they map 1:1 to bracket concepts. Don't generalize a `.match-card` into a `.list-row`: readability wins.

## 3. Design tokens

All tokens are defined in the `:root` block in [styles.css](web-mobile/css/styles.css). Reference them via `var(--name)`: never hardcode hex or px scales. The file is >10,000 lines on purpose; search before adding, but file growth is not a budget.

**Never give a `:root` token a `var()` fallback.** `var(--accent, #1d3557)` reads like defensive coding but is not: the fallback fires only when the token is *undefined*, and a browser too old for custom properties drops the whole declaration anyway, fallback included. So on a `:root` token it is dead code, and worse, a frozen copy that will not follow a rebrand when `--accent` is re-set at runtime. It also rots unnoticed: call sites drift apart on the fallback's value. A fallback is legitimate in one case, a token that is **optional by design** because JS sets it at runtime and absent is a normal state: set per element (`var(--msb-scale, 1)`, `var(--bar-fill, 0)`) or published from a measured height, some on the root (for example `--topbar-stack-h`, `--team-pin-h`, `--team-dock-h`, `--court-control-h`, `--swap-banner-h`, `--posters-pin-h`). If you find yourself writing a fallback for anything else, the token is missing from `:root`, so add it there.

### Color

| Token | Value | Use |
|---|---|---|
| `--accent` | `#1d3557` | Primary CTAs, active nav, winner-side (Shiro), Shiro frame (the hatch is its own token, `--shiro-hatch`, which `applyTheme` does not re-set), **running state** (border/ring/dot/running-strip), brand fills. **Re-set at runtime** by `applyTheme` (`app.jsx`) from the Branding primary, together with `--accent-strong`, the filled-button hover shade darkened from it; a stored value that is the stock navy, or not a `#rrggbb` colour, leaves `:root`'s values in place. |
| `--accent-soft` | `#e7eaf3` | Hover/active tint, focus rings, Shiro court chips, **running state rings/backgrounds**. **Derived at runtime** from a custom Branding primary (8% of it toward white) unless the operator picked a soft colour of their own; the stock pair leaves this token alone, because the derivation only approximates the hand-tuned value. |
| `--accent-fg` | `#ffffff` | The **on-colour** ink: text and icons that sit on a filled colour surface (`--accent` primarily, but equally the amber announcement banner and the red outage strip, which need the same white and should not each spell it differently). It is also the *fill* of an element that inverts against such a surface, like the white admin pill on the navy hero, where the on-colour value is exactly what is wanted. Only use `--surface` when the white is a neutral page surface (a card, a modal, an input), not part of a colour pairing. |
| `--red` | `#c1121f` | Aka (Red) side fill, danger buttons. **Aka + danger only: never running state** (see Principle 3) |
| `--red-soft` | `#fde7e8` | Aka (Red) side tint (score editor, bracket, pool/schedule rows) |
| `--danger` | `var(--red)` | **Semantic alias of `--red`** for error/destructive intent (error text/borders, the hansoku ▲, invalid-input outlines, **unsaved work: a refused or parked write whose results have not reached the server**). Prefer `--danger` over `--red` when the meaning is "error", not "Aka side": it reads at the call site and keeps the value single-sourced. Never use for running state. **Unsaved results are danger, not caution:** amber is a warning and work at risk of being lost is bigger than that, so a parked-write state takes red even though it also implies an operator action. |
| `--danger-soft` | `var(--red-soft)` | Soft danger tint: faint error backgrounds. Alias of `--red-soft`. |
| `--warn` | `#b45309` | Warning text/icon (amber-700, >=4.5:1 on `--warn-soft`). Caution/attention, **never error** (use `--danger`) and **never running** (use `--accent`). It's the customary colour for a state where the operator has something to do next (a static amber banner such as `.alert--warn`: see Principle 3), but a pulse has no fixed hue, amber or any other single colour: Principle 3 ties motion to attention in general, not to one hue. **Amber's caution meaning doesn't make it the colour of every state that wants an operator action**: a state that also carries error or data-loss meaning takes `--danger` regardless of whether it pulses (see the parked-write case there). |
| `--warn-strong` | `#f59e0b` | Saturated amber-500 accent: the warning toast's ring, a partly checked-in row's box, the pending-write banner's dot, the streaming overlay's DH badge, the calendar's warning dot on the active day tab |
| `--warn-soft` | `#fffbeb` | Warning fill (amber-50): `.alert--warn`, `.tag-badge--warn`, offline pill background |
| `--warn-border` | `#fde68a` | Warning hairline border (amber-200) |
| `--warn-ink` | `#78350f` | Strongest warning text (amber-900, ~8:1 on `--warn-soft`) |
| `--warn-fill` | `#d0700a` | **Saturated** amber fill for a state that stops the operator's work until they act, with `--ink-1` on it (5:1); 3.3:1 against `--bg` and 3.5:1 against white, so it reads in glare where the amber-50 tint does not. Used by the court console's "Control lost" bar (`.shiaijo-control--lost`). Never as a page or card fill. |
| `--ok` | `#16a34a` | **Success / present** green: check-in fills, win accents, progress-done. The "this succeeded / is checked-in / advancing / won" signal. Mirrors the `--warn` ramp; **never** for Aka/danger (use `--danger`) or running (use `--accent`). Distinct from the **status-pipeline knockout** green of the badge (`--emerald-50`, `--emerald-800`, `--emerald-200`). |
| `--ok-strong` | `#15803d` | Stronger success text/border on `--ok-soft` (green-700) |
| `--ok-soft` | `#f0fdf4` | Success fill: checked-in rows, success alerts, hand-over callout (green-50) |
| `--ok-border` | `#dcfce7` | Success hairline border (green-100) |
| `--ok-ink` | `#166534` | Strongest success text, AA on `--ok-soft` (green-800) |
| `--shiro-edge` | `#2a3346` | Defined and unused: no rule or component reads it (Shiro frames use `--accent`) |
| `--shiro-hatch` | `rgba(42,51,70,0.07)` | 45° diagonal hatch on the Shiro side |
| `--aka-bright` | `#ff3b3b` | Luminous Aka red for dark TV/overlay surfaces; used only by the `.tvd-*` rules, which no JSX renders |
| `--white-side` | `#f6f7fb` | Shiro (White) side background: **not** pure white, to keep both sides visually weighted |
| `--ink` | `#1a1d24` | Body text |
| `--ink-1` | `#111827` | **AAA-grade text (~18:1 on white)**: tournament-critical numerals, glossary terms, score displays. Use when `--ink` isn't dark enough. |
| `--ink-2` | `#3a414e` | Secondary text, labels |
| `--ink-3` | `#636a77` | Tertiary text (meta, hints, table heads); at least 4.5:1 on `--line-2`, `--surface-2` and white |
| `--ink-4` | `#6c7480` | **Contrast floor for fine print**: holds **4.7:1 on white (WCAG AA)**. Do not lighten. |
| `--view-fill` | `#7c8798` | **Saturated** slate fill for a view-only state (this screen cannot write because another device or tab does), with `--ink-1` on it (4.9:1); 3.4:1 against `--bg` and 3.6:1 against white. Used by the court console's "View only" bar (`.shiaijo-control--view`). Neutral on purpose: not navy (running), not amber (lost), not red (Aka/danger). |
| `--ink-5` | `#f1f3f6` | **Inverse text/border**: use only on dark (`--ink` / `--ink-1`) backgrounds (e.g. `.sb-draw-toggle--active`). Never use on `--surface` or `--bg`. |
| `--line` | `#e4e6eb` | Default borders, dividers |
| `--line-2` | `#eef0f4` | Subtle dividers, alt rows, hover backgrounds |
| `--line-strong` | `#c7cdd9` | Divider that must read as structure rather than decoration: the bracket's SVG connector strokes, the dashed bye slot, and the quiet-state frame of `.daihyosen-controls`, a control group that has to read as a group on its own `--bg-2` fill. Darker than `--line`; don't reach for it for ordinary borders. |
| `--text-link` | `#2563eb` | Standalone text links outside body copy (`.viewer-display-modes__link`, `.btn--link`). Body links inherit `--accent` instead, so this is only for a link that must read as a link rather than as brand. |
| `--bg` | `#f7f8fa` | Page background |
| `--surface` | `#ffffff` | Cards, modals, inputs |

**No dark mode.** The mobile app is light-only by design: tournaments run under venue lighting and the contrast targets are tuned for that. The legacy `web/` surface has a dark-mode block, but it is not part of the shared system.

**Status palette** (badges only: don't pull these into other components):

| Status | Bg | Text | Border |
|---|---|---|---|
| `setup` (Pending) | `--gray-100` | `--ink-2` | `--line` |
| `pools` | `--orange-50` | `--orange-800` | `--orange-200` |
| `knockout` | `--emerald-50` | `--emerald-800` | `--emerald-200` |
| `completed` | `--accent-soft` | `--accent` | `--accent-line` |
| `archive` | `--slate-50` | `--ink-3` | `--line` |
| `draw-ready` | `--blue-50` | `--blue-700` | `--blue-200` |
| `draw-preparing` (public view of a hidden draw) | `--slate-50` | `--ink-2` | `--line`, dashed |

### Typography

| Token | Stack |
|---|---|
| `--font` | Archivo → BC Symbols → system faces |
| `--font-mono` | JetBrains Mono → BC Symbols → system monospace |
| `--font-display` | Archivo → BC Symbols → SF Pro Display. Page and editor titles; large figures such as stat values and podium places; competitor names in the compact score editor; the draw toggle; the "vs" of the non-compact team sheet. The compact editor draws its "vs" in `--font-mono`. |
| `--font-impact` | Anton → Archivo (used only by the `.tvd-*` scoreboard rules, which no JSX renders) |

Every face the UI draws with ships with the app (`web-mobile/vendor/fonts/`, SIL OFL 1.1), so a page looks the same on every device and in every capture. The CLI web UI uses the same files and stacks. **BC Symbols** holds the symbols the UI writes as text that Archivo has no glyph for (the arrow keys a hint names, ✓ in a pressed toggle's label, the ● ○ ▲ of the score notation, ≥ and the rest). They are subset from Noto Sans Symbols 2 and Noto Sans Math. A new symbol goes into one of those subsets: subset the Noto source font again with fonttools, listing that face's code points plus the new one (`pyftsubset NotoSansSymbols2-Regular.ttf --unicodes=<code points> --flavor=woff2 --layout-features='' --no-hinting --desubroutinize --output-file=symbols-subset.woff2`). Then add the code point to that face's `unicode-range` in both `web-mobile/css/styles.css` and `web/css/styles.css`. A character never stands in for an icon, emoji or not. An icon (a caret, a warning, a pencil, a pin, a close button's ×-shape) is drawn by `Icon` (`web-mobile/js/icon.jsx`). The system faces at the end of each stack draw only what no shipped face holds, such as a name typed in a non-Latin script.

**Labels and meta lines** (operator decisions 2026-11-18, the Hallmark restyle). A label, caption, table head, tag, chip or nav link is the body face a step smaller, in sentence case and untracked. Never `text-transform: uppercase` or small caps, and letter-spacing at most 0.03em at 15px or under and 0.04em above it. TV and lobby display type is read from across a hall, so it is exempt from the letter-spacing limit, never from the capitals rule (operator ruling 2026-11-20). The gate (`web-mobile/js/__tests__/no_tracked_caps.node.test.jsx`) names those screens, since their type is sized by screen height. Nothing sits above a heading to announce it (no eyebrow): its words open the meta line under the heading. A meta line reads as a phrase with its parts separated by commas ("Individual, 11 May 2026, starts 11:00, shiaijo A and B"), never joined by middle dots. A label joined by a single dot keeps it ("Pool A · Match 1", the operator match label). A link or button label carries no arrow (a verb says it goes somewhere), and copy carries no en or em dash; the "–" of an empty score cell is notation and stays.

Base: 16px (`--fs-base`) with `--lh-base` line height. `--fs-title-page` (26px) and `--fs-title-card` (13px) name the page and card title sizes. Sizes the tokens name are `--fs-xs` 11, `--fs-sm` 13, `--fs-base` 16, `--fs-md` 18, `--fs-lg` 22 and `--fs-xl` 26 in `:root`: reference them rather than writing the pixel value. Use the documented sizes below: don't introduce new in-between values. The CSS today contains a few stragglers (12.5, 32); treat them as drift to fold back, not as license to invent more.

| Size | Use |
|---|---|
| 9px | Micro tags/markers (`.pmf__checkin-tag`, scoreboard micro-labels) |
| 10px | Decision chips, encho marker (`.bc-decision-chip`, `.bc-encho`) |
| 10.5px | Pill labels, court tags, table column headers |
| 11px | Dense secondary meta (rail sub-text, row meta, chips) and status badges: load-bearing |
| 12px | Hints, breadcrumbs, secondary meta |
| 13–13.5px | Buttons, bracket sides, card titles (`.card__title`, `--fs-title-card`), `.textarea` (13px, monospace) |
| 14px | Inputs (`.input`, `.select`), compact card/list titles, modal body emphasis |
| 15px | Top bar, pool and viewer titles, large buttons |
| 16px | Body text (`--fs-base`) |
| 16–18px | Tournament card names (`.tcard__name`), modal titles |
| 22px | Large scoreboard numbers (`.sb-name`, `.engi-counter__value`, `.stat-box .v`) |
| 24px | Secondary headings / large modal numerals |
| 26px | Page-head titles |
| 28px | Player-viewer hero (`.my-match__name`): intentionally larger than page-head so the player's name dominates on the viewer screen |
| 34px | The watchlist hero's court letter (`.wl-hero__where-v`), and the champion's name when the Awards view is fullscreen. The court letter is the single token telling a competitor where to walk, on a card read at arm's length in a noisy hall; it tops the scale deliberately (bc-wlhc, operator decision 2026-09-20) |

`9 / 11 / 14 / 24` are real sizes of the scale. The two `8` px rules (`.hansoku-dot--sm`, `.team-header__color`) are used by no component and can be deleted, and the `20` px values (`.auth__title`, `.viewer-nav-card__icon`, `.rd-headline__metric`, `.rd-tag--lg .rd-tag__value`, and the lineup panel's "Lineup for this match" heading, set inline) are not on the scale: reconcile when next touching those.

Common weights: 500 (default UI), 600 (titles, active state), 700 (badges, scores). 800 appears in localized emphasis (for example competitor names and the "vs" in the compact score editor, and the watchlist hero's court letter); 400 in de-emphasis. Prefer the common three unless matching an existing emphasis pattern.

### Spacing

There is no formal scale; the conventions are honest rather than aspirational. Round to **4 / 6 / 8 / 10 / 12 / 14 / 16 / 20 / 24 / 32 px** for new work. The CSS also contains a long tail of `5 / 7 / 9 / 18 / 22 / 28` px values (mostly inside specific component blocks). Those are drift, not exemplars: match the documented set when adding new rules, and don't lean on the strays to justify new ones. The page container is `24px 32px` (collapses to `16px` under 720px).

### Radius

| Token | Value | Use |
|---|---|---|
| `--r-sm` | 6px | Schedule estimate, backup rows, calendar blocks and other small panels |
| `--r` | 10px | Match cards, draft estimate, schedule filters and other mid-size panels |
| `--r-lg` | 14px | Tournament cards, pool wrappers, modals, large cards |
| (literal) | 999px | Pills, chips, the running dot |

### Shadows

Three levels only:

| Token | Use |
|---|---|
| `--shadow-sm` | Subtle (pressed-tab indication, `.seg`, bracket card hover) |
| `--shadow` | Card-on-hover |
| `--shadow-lg` | Modal, popover, dropdown |

Never combine shadow with a solid border on the same side: pick one elevation language per component.

### Rings

Two semantic ring tokens, both `0 0 0 3px var(--accent-soft)` today. They carry the **same value but different intent**, so a future change to one (e.g. an a11y tweak to the focus ring) doesn't silently restyle the other.

| Token | Use |
|---|---|
| `--focus-ring` | Keyboard-focus halo on **text-entry controls** (`.lined-textarea`, the registration desk search, `.editor-modal` inputs) and buttons. Most buttons (`.btn`, `.radio-pill`, `.ipt-btn`, the court chips) take a `2px solid var(--accent)` outline plus this ring, while a few (`.tsm-caret-btn`, `.encho-pill`) draw the ring alone; plain `.input` draws its own 3px `--accent-soft` outline, so changing the token does not restyle it. |
| `--ring-active` | The **running/highlight card** halo (`.bc-match--running` / `--highlight`, `.vsched-item--running`): part of the navy running-signal language (§5). The schedule row `.tw-match--running` / `--highlight` draws its own 2px `--accent-soft` ring with the same navy border, not this token. |

`.dot--running` declares its own static 4px ring inline (`box-shadow: 0 0 0 4px var(--accent-soft)`), not one of these tokens: the dot doesn't pulse (Principle 3), so no keyframe is tied to it.

### Motion

| Token | Value | Use |
|---|---|---|
| `--ease-out` | `cubic-bezier(0.2, 0.8, 0.2, 1)` | Standard ease-out: the default for transitions and entrances. Decelerates hard, no overshoot. |

Durations remain literals (de facto tokens, fold new work toward these):

| Duration (de facto) | Use |
|---|---|
| `120ms` | Color/border transitions on buttons, chips, badges |
| `140ms` | Card hovers (tcard, bc-match, card--action) |
| `160ms` | Match-decision modal entrance (`decision-prompt-in`) |
| `300ms` | Progress bars, toast slide-in |

Keyframes (this is a curated guide, not an index: find each `@keyframes` block in [styles.css](web-mobile/css/styles.css) rather than expecting every one listed here):
- `spin` (0.6s linear infinite): loading spinners
- `toast-in` (300ms): toast entrance
- `decision-prompt-in` (160ms, `var(--ease-out)`): match-decision modal entrance
- `conn-pulse` / `conn-alert-pulse`: the two SSE-connection **warning** pulses (topbar down-dot; the white dot on the sustained-outage strip). Attention pulses per Principle 3.
- `daihyosen-tied-pulse`: **expected-next-action** pulse for a tied team encounter waiting on a daihyosen (`.daihyosen-controls--tied`). Also Principle 3, navy-hued despite being a next-action case: hue follows the token table, not a fixed vocabulary.

Reduced motion is handled by several `@media (prefers-reduced-motion: reduce)` blocks rather than one. Most sit beside the selector they disable, but one shared block (search it for `.conn-alert__dot`) collects selectors from all over the file, so grep before assuming a given animation is ungated. Gate any new non-essential animation, pulses included, the same way: a block of its own beside the keyframe, or an existing one it can join. Keep keyframes in this file, never injected from JSX, so each sits beside the reduced-motion block that gates it; the lobby's page-cycle bar (`.lobby-cycle-bar`, `lobby-cycle-fill`) is hidden under reduced motion.

### Breakpoints

Reuse these queries rather than inventing new ones. Reduced motion is handled separately: see §3 Motion.

| Query | Trigger |
|---|---|
| `@media (pointer: coarse)` | Touch device: bump tap targets |
| `@media (max-width: 720px)` | Tablet → phone: collapse the admin sidebar, drop 4-col strips to 2-col |
| `@media (max-width: 480px)` | Small phone: viewer refinements, and the admin seed row moving its controls to a second line |
| `@media (min-width: 768px)` | Viewer tablet: widen `.viewer__shell` to 768px, relax `.viewer__body` padding |
| `@media (min-width: 1024px)` | Viewer desktop: widen `.viewer__shell` to 1024px, widen `.viewer__body` padding, 2-col `.vsched` grid |
| `@media (max-width: 1139px)` | Participants page only: stack the Participant list card under the Ordering & seeding card. Derived, not device-tied: two columns need ~838px of page content, which is 838 + 64 page padding + 200 rail + 24 gap + 14 row gap = 1140px of viewport, so iPad Air landscape (1180) keeps two columns and portrait (820) stacks |

### Z-index

| Layer | z-index | Examples |
|---|---|---|
| Connectors | 0 | SVG lines under bracket cards |
| Cards | 1 | `.bc-match` |
| Viewer tabs | 11 | `.viewer__tabs` |
| Viewer head | 12 | `.viewer__head` |
| Team sheet footer dock | 20 | `.scoring-panel--team .editor-modal__foot--nav` (its pinned header sits at 9) |
| Draw review swap banner | 25 | `.swap-mode--pinned`, under the top bar |
| Court control strip | 29 | `.shiaijo-control`, just under the top bar |
| Top bar | 30 | `.topbar-stack` |
| Popovers | 50 | `.court-popover` |
| Picker lists | 60 | `.pmf__dropdown`, `.lineup-name__dropdown` |
| Tooltip, participant Edit dialog | 200 | `.tw-tooltip`; the Edit dialog (inline `zIndex`, `admin_participants.jsx`) is a `role="dialog"` that sits here, below the modal band |
| Held-writes indicator | 850 | `.public-held`, below the announcement cards and every modal |
| Announcement cards | 900 | `.announcement-overlay` |
| Modals | 1000 | `.modal-backdrop`, including the score editor overlays, the public match card and the lineup panel; also the calendar's empty-time menu (`.cal-slot-menu__layer`) and dragged block (`.cal-ghost`) |
| Version banner | 1050 | `.version-banner` |
| Dialogs | 1100 | Confirm and other dialogs, above any modal |
| Toast | 1200 | `.toast`: sits above everything else |

If a new overlay doesn't fit one of these, lift the layer for the entire band rather than slotting in a one-off value.

## 4. Components

Each component lives in `web-mobile/css/styles.css` and is composed in [web-mobile/js/](web-mobile/js/) via Preact's `React.createElement` (after esbuild). Class naming is loosely BEM with `--` for variants and `is-active` / `.is-` for boolean states.

> Entries name the class or symbol; search for it in `styles.css` or the linked module.

### Index

Quick lookup: scan, then `Ctrl+F` the class name to jump to its subsection.

| Component | Class | Use |
|---|---|---|
| Buttons | `.btn` + variants | All CTAs and inline actions |
| Cards | `.card`, `.tcard` | Generic + tournament-list containers |
| Form fields | `.field`, `.input` | Labeled inputs (debounced via `StableInput` when in SSE trees) |
| Tables | `.table`, `.pool__table` | Generic + pool tabular data |
| Badges | `.badge--{status}` | Status pills (setup / draw-ready / draw-preparing / pools / knockout / completed / archive) |
| Match cards | `.bc-match` | Bracket-tree card with two sides (Aka top / Shiro bottom) |
| Aka/Shiro side treatment | (cross-cutting) | How Red vs White stays distinguishable on every matchup surface |
| Pools | `.pool`, `.pools-grid` | Pool standings + matchups |
| Modals | `.modal-backdrop`, `.modal` | Overlay dialogs (always wire `useEscapeToClose`) |
| Toasts | `.toast` | Auto-dismissing notifications (single-slot, no stacking) |
| Segmented control | `.seg` | Pill-group mode switcher |
| Viewer head & tabs | `.viewer__head`, `.viewer__tabs` | Sticky viewer chrome |
| Score input | `.sb-match`, `.sb-side`, `.ipt-btn` | Operator ippon entry widget |
| Running strip chip | `.running-strip__chip` | One chip per running match in the running banner |
| Tournament-card add | `.tcard--add` | Dashed action tile at the end of the competition list (Add competition, Import, Backup, Posters, Open another tournament) |
| Called mark | `.called-mark` + variants | A match called to its shiaijo and not yet started. The TV board's lists box it instead (`.tvd-called`) |
| Schedule rows | `.tw-match` (admin and public schedule, home board), `.vsched-item` (viewer match list) | Schedule list items |
| Podium | `.podium-step--{1,2,3}` | Final-standings podium |
| "My Match" hero | `.my-match` | Competition-overview hero card |
| Watchlist hero | `.wl-hero` | Viewer-home watchlist hero card (bc-wlhc). Its own block, NOT a variant of `.my-match`, which `ViewerOverview` still uses |
| Side fill | `.side-fill--{shiro,aka}` | The shared Aka/Shiro tinted-cell pair (bc-sccl). Emitted by `SideCell` (side_cell.jsx) from its `side` prop, together with the `sr-only` label; a surface passes `side` and its own geometry class, never this class by hand; the watchlist hero, which names the side visibly and so takes no `sr-only` label, gets the class from `sideFillClass`, the owner's one other export for it. `density="mid"` picks the 6/7px hatch |
| Registration desk | `.rd-*` | Cross-competition check-in surface (rail + roster + hand-over tag) |

### Buttons: `.btn`

[styles.css](web-mobile/css/styles.css)

| Modifier | Use |
|---|---|
| `.btn` | Default: surface bg, line border |
| `.btn--primary` | Confirm, save, start match |
| `.btn--danger` | Destructive (reset, kiken, archive) |
| `.btn--warn` | The primary answer of a check that found a cost, in the primary's place (the draw swap check's "Swap anyway"): `--warn` fill, `--warn-ink` on hover. Caution, never destructive |
| `.btn--ghost` | Tertiary, inline cancels |
| `.btn--link` | An action inside running text or a hint ("Download CSV template", the viewer's "View full standings"): `--text-link` ink, no box, underline on hover, takes the surrounding text size (a sibling class may set its own). Under a coarse pointer it keeps the 44px floor as an invisible hit area (`::before`) rather than height, so running text around it is not pushed apart |
| `.btn--sm` / `.btn--lg` | Compact rows / hero CTAs |
| `.btn--full` | Full-width (forms, modal footers) |

States: `:hover` brightens border to `--ink-4`; `:disabled` drops to 0.6 opacity. No loading state: show a `.spinner` next to or inside the button instead.

### Cards: `.card`

[styles.css](web-mobile/css/styles.css)

`.card` + `.card__head` / `.card__title` / `.card__sub` / `.card__body`. Modifiers: `.card--pad-lg` (28px padding instead of 20px), `.card--sm` (14px padding) and `.card--action` (a clickable card: pointer cursor, and on hover a darker border, the shadow and a 1px lift). `.card--flat` is in the stylesheet and unused. Tournament-list items use `.tcard` instead (grid item with hover elevation).

### Form fields

`.field > .field__label + .input + .field__hint`. Inputs share padding (`9px 12px`), radius (`8px`), border (`--line`), focus outline (`3px --accent-soft`). A disabled `.input`, `.textarea`, `.select`, `.field__input`, `.radio-pill` or `.checkbox` takes the muted surface (`--surface-2`), `--ink-3` ink and the not-allowed cursor. A disabled pill that is the active choice keeps its navy fill at 0.6 opacity, as a disabled `.btn` fades, so a locked row still shows what was chosen. `.lined-textarea` adds a line-number gutter: see the participant paste box in admin.

A field is optional unless its label carries the red asterisk. `.field__label--required` is the one owner of that mark. Mark exactly the fields the form refuses to save blank. Small boxes with no field label of their own are the exception and carry no mark: the password pop-ups (`promptDialog`), whose sentence asks for the password, and the inline boxes that add or rename a team member. The place boxes for a lots order carry no mark either: they come filled in, and each is labelled only with the competitor's or team's name. Never write "optional" in a label, a placeholder or a hint.

A label that is always required takes the class `field__label field__label--required` directly. For a label whose asterisk depends on state, use `labelClass(required)` from [competition_fields.jsx](web-mobile/js/competition_fields.jsx). Give the input `required` or `aria-required`. A row of pills or tick boxes in a `role="group"` takes `requiredGroup(true)` instead, because `aria-required` is not allowed on that role. `NumberField` and `PillGroup` set both from their `required` prop. A required question answered with radio buttons, none of them chosen at first, takes `role="radiogroup"` and `aria-required="true"` on their container. Its question text keeps its own style and takes `field__label--required` alone.

### Tables: `.table`, `.pool__table`

Sentence-case, untracked column headers and `--line-2` row separators. `.table` uses 12px headers and a 13.5px body, with a `--line-2` tint on row hover. `.pool__table` has no row hover: its headers are 10.5px and its body 13px, except the numeric columns (`.num`), which are 12px in both header and body. Numeric columns get `font-family: var(--font-mono)`. Pool tables add `tr.advancing` (light-green background and a badge) to mark players progressing to the knockout.

### Badges: `.badge`

Variant maps to tournament status, **not** to severity. Use `<StatusBadge status={...}/>` from [ui.jsx](web-mobile/js/ui.jsx): don't write the class manually unless adding a new status type. Running dot via `<span className="dot dot--running"/>`.

### Match cards: `.bc-match`

[styles.css](web-mobile/css/styles.css)

Layout variants (composed by [bracket.jsx](web-mobile/js/bracket.jsx) as `bc-match--v${variant}`):
- **Default**: variant `1` (`.bc-match--v1`), which adds the side tints; a card without the class has no tint
- `bc-match--v2` (filled sides) and `bc-match--v3` (compact): CSS rules only ([styles.css](web-mobile/css/styles.css)). No screen renders either. The viewer's and the admin's brackets pass the app's `cardVariant`, which is `1`. The court console's bracket passes none and takes `BracketTree`'s default, also `1`, so every bracket card is the default.

State modifiers: `bc-match--running` (**navy `--accent` ring**: running state is navy, not red), `bc-match--highlight` (accent ring), and `bc-match--done` (0.75 opacity: completed matches fade back so active ones stand out) all have CSS rules.

Side composition (via `PlayerLine` in [bracket.jsx](web-mobile/js/bracket.jsx)): sides are `bc-side--a` (Aka/Red) and `bc-side--b` (Shiro/White), rendered in that order with a `.bc-divider` between them. In the horizontal bracket-tree layout this places Aka on top and Shiro on bottom. Each side carries a leading colour bar (red for Aka / navy for Shiro) and, on v1, a faint side tint (`--red-soft` / hatched `--white-side`); the Shiro side adds the 45° hatch so white reads as a deliberate side. Winner side gets `bc-side--winner` (bolder name + thicker leading bar). **Never swap side order based on seeding**: the geometry is the rule. TBD/empty rows reuse the same structure with `bc-side--empty` and a `.bc-name--tbd` text node.

Meta-row chips (rendered inside `.bc-match-meta`): `.bc-court`, `.bc-time`, `.bc-running` (**`--accent` navy**, 700-weight "● Now": running state, not red), `.bc-bye-tag` (BYE marker, `--ink-4`), `.bc-draw` (X for hikiwake, `--ink-3`), `.bc-encho` ((E), `--accent`, 10px 700), `.bc-decision-chip` ((DH), `--accent`, 10px 700).

#### Match marks on the card

The marks follow the score sheet's two kinds (refer to [match-results-and-marks.md](.claude/rules/match-results-and-marks.md) "The middle is a closed set"). Source: [bracket.jsx](web-mobile/js/bracket.jsx).

| Mark | Meaning | Where | Class | Color |
|---|---|---|---|---|
| `X` | hikiwake (tie) | `.bc-match-meta` | `.bc-draw` | `--ink-3` |
| `(E)` | encho (overtime) | `.bc-match-meta` | `.bc-encho` | `--accent` |
| `(DH)` | daihyosen (representative bout) | `.bc-match-meta` | `.bc-decision-chip` | `--accent` |
| `Ht` | hantei winner | the winner's score slot | none | inherits |
| `Kiken` | the side that withdrew | that side's score slot | none | inherits |
| `Fus.` | the side that did not appear (fusenpai), or the winner of a fusensho | that side's score slot | none | inherits |

The meta strip carries only the three middle marks, one at a time. A result mark names one competitor, so it rides with that competitor's score and never in the meta strip. Middle marks use either the muted ink-3 (the tie) or the navy accent. **Red is reserved for the Aka side and danger: never for outcome or running state.** If you add a new decision tag, follow the same color rule: don't let red bleed into outcome chips.

### Aka/Shiro side treatment

The one rule that spans **every** surface showing a matchup: scoreboard, score editor, bracket card, pool row, schedule row, match-detail panel. Aka (Red) and Shiro (White) must read as two visibly different sides at the size that surface actually renders.

**The treatments (not just two hues):**

| Side | Fill | Edge / frame | Naming | Position |
|---|---|---|---|---|
| **Shiro** (White) | `--white-side` (`#f6f7fb`) or framed pure-white | `--accent` navy border + 45° `--shiro-hatch` diagonal | no badge: the tint plus the hatch carry it. Name the side in text with an `sr-only` span (never an `aria-label` on a bare `<div>`, where ARIA prohibits naming). One exception, by SIZE: the watchlist hero (`.wl-hero__side-lbl`) is a large personal card, not a dense row, and keeps a visible word | **left** (horizontal) / **bottom** (bracket tree) |
| **Aka** (Red) | `--red-soft` tint, or solid `--red` when emphasized | `--red` | no badge: the tint carries it. Same `sr-only` rule | **right** (horizontal) / **top** (bracket tree) |

The hatch on Shiro is load-bearing: pure white on a white card is invisible, `--white-side` alone is too faint on dense rows, and the hatch is the one NON-COLOUR cue besides position. The diagonal hatch (`repeating-linear-gradient(-45deg, …)`) plus the navy frame/leading-bar is what makes "white" register as a deliberate side.

**Color area scales with the component** (Principle 2):

- **Full scoreboard** ([display_scoreboard.jsx](web-mobile/js/display_scoreboard.jsx)): the board is a white surface sized in vw and vh, so it scales with the screen. Each side takes its colour through its name and its IV/PW figures (`--ink-1` for Shiro, `--red` for Aka), not through a tinted half or a top bar. No side label: position and each name's colour carry it, and a projector has no screen-reader audience (see [match-results-and-marks.md](.claude/rules/match-results-and-marks.md) "Match Colors").
- **Score editor / bracket card / pool row / schedule row**: these are dense: a thin spine reads as decoration, not signal. Give each side **real area**: a tinted cell (`--red-soft` / hatched white) or an always-on colored header (present *before* a winner is chosen). Never a filled badge. Don't rely on a hairline.
- **Smallest rows**: the tinted segment IS the minimum: the compact schedule row tints its two names and carries no `A`/`S` square. Below that, stop shrinking the cue and give the side real area.

**Never** swap side order by seeding: geometry is the rule (see Match cards). And the text label (`sr-only`, or visible on the watchlist hero) and position are redundant with color on purpose: color is never the *only* signal, so the distinction holds for color-blind operators and washed-out projectors. The surfaces that carry no text at all are exactly the TV board and the bracket card, each by its own ruling (see [match-results-and-marks.md](.claude/rules/match-results-and-marks.md) "Match Colors").

> An early mock of the hatch and tint idea: [web-mobile/design/aka-shiro-system.html](web-mobile/design/aka-shiro-system.html) (standalone, not embedded). Its SHIRO/AKA badges, square S/A badges and flooded scoreboard are not the rule: follow the table above.

### Pools: `.pool`, `.pools-grid`

One column, or two in landscape from 580px. Each pool is a card with `.pool__table` inside. `.pool--done` has a rule but no screen sets it.

Row modifiers on `<tr>` inside `.pool__table`:
- `tr.advancing`: light-green background and a badge: player progressing to knockout. It carries no `▲`, which is the hansoku mark.
- `tr.pool__row--me`: translucent navy tint (`color-mix(in oklch, var(--accent) 7%, transparent)`): the followed player (viewer).
- `tr.pool__row--tied`: amber fill (`--warn-soft`), background-only (same row-tint idiom as `pool__row--me`): two or more competitors tied on all ranking criteria. Scoped as `.pool__table tr.pool__row--tied` so the amber wins over `.advancing` (green) and `.pool__row--me` (navy). Appears only once the tie is observable (pool all-complete for pools format; emerging-tie trigger for league format). Clears automatically when the tie resolves. Uses amber tokens only: never `--red` (Aka/danger) or `--accent` (running state).

### Modals: `.modal-backdrop > .modal`

`.modal--lg` widens to 720px (default 460). Always wire `useEscapeToClose(onClose)` from [ui.jsx](web-mobile/js/ui.jsx): every modal in the app supports Escape, and operators rely on it.

### Toasts: `.toast`

Mount via the `<Toast>` primitive (ui.jsx), which only draws what [toast_queue.jsx](web-mobile/js/toast_queue.jsx) holds; `showToast` (app.jsx) hands each toast to its `pushToast`. One toast shows at a time and toasts never stack. A success toast dismisses itself after 2.7s, and a newer toast replaces it at once when none is waiting. An error, a warning or a queue alert other than the "N sent" one is latched: it shows for 8s with a dismiss button, is never replaced, and later toasts wait behind it in arrival order.

### Segmented control: `.seg`

[styles.css](web-mobile/css/styles.css). Pill-group control for a choice between a few modes (the score editor's match status). `.seg button.is-active` lifts to `--surface` background + `--shadow-sm`: the active button is a tile on a tinted track. Use this rather than inventing a new tab pattern.

### Viewer head & tabs: `.viewer__head`, `.viewer__tabs`

[styles.css](web-mobile/css/styles.css): `.viewer__head`, `.viewer__tabs`. Two distinct sticky elements: `.viewer__head` is the title/breadcrumb row (z-12), `.viewer__tabs` is the secondary nav below it (z-11). `.viewer__head--hero` swaps to an `--accent` background on the public home page.

### Score input: `.sb-match`, `.ipt-btn`

[styles.css](web-mobile/css/styles.css): `.scoring-board` and `.ipt-btn`. Operator-critical widget for entering ippon, rendered by the individual score editor ([admin_scoring_individual.jsx](web-mobile/js/admin_scoring_individual.jsx)). Layout: `.scoring-board` wraps `.sb-match`, three columns: `.sb-side` (Shiro), `.sb-center`, `.sb-side` (Aka). Each side is `.sb-side--shiro` or `.sb-side--aka`, which carries the side's tint (see Aka/Shiro side treatment), plus `.sb-name` and the button grid `.sb-points-grid`. There is no visible side badge: the side is named by an `sr-only` `SideLabel` ([side_cell.jsx](web-mobile/js/side_cell.jsx)).

- **Ippon buttons** are `.ipt-btn`, one per letter from `getIpponButtons` ([admin_scoring_shared.jsx](web-mobile/js/admin_scoring_shared.jsx)): M, K, D, T and H, plus S for naginata. H is the hansoku point, so it adds `.ipt-btn--h` (red ink and border, tinted only on hover, since a resting red fill reads as an alert). A button has no filled or active state; what has been scored shows in the centre.
- **The centre** (`.sb-center > .sb-center__marks`) shows the scored marks as `.sb-slot` buttons in `.sb-slots--shiro` and `.sb-slots--aka`, either side of `.sb-vs`. A scored mark is `.sb-slot--filled`, and tapping it removes it. `.sb-draw-toggle` sits below; while it is on, `.sb-vs--quiet` hides the "VS". Fouls show in `.sb-fouls`.
- **The team editor** ([admin_scoring_team.jsx](web-mobile/js/admin_scoring_team.jsx)) reuses `.sb-match`, `.sb-side--{shiro,aka}`, `.sb-name` and `.sb-center`/`.sb-vs` as its header only ([admin_scoring_team_frame.jsx](web-mobile/js/admin_scoring_team_frame.jsx)). Its ippon buttons are `.ipt-btn.ipt-btn--sm` on each bout row ([admin_scoring_team_bout_row.jsx](web-mobile/js/admin_scoring_team_bout_row.jsx)).
- **The engi editor** has its own `.engi-side` cards and `.engi-counter__btn` flag counters, since it counts flags rather than ippon.

Reuse `.ipt-btn` and the `.sb-side--{shiro,aka}` tints if you add a new score-entry surface, rather than inventing a parallel button or side style.

### Running strip chip: `.running-strip__chip`

[styles.css](web-mobile/css/styles.css). **Navy (`--accent`)-bordered** pill rendered inside `.running-strip__chips` (running state is navy). Each chip represents one running match and is clickable to jump to the corresponding match. When adding a running-state entry-point, surface it here rather than introducing a parallel chip strip.

### Tournament-card add: `.tcard--add`

[styles.css](web-mobile/css/styles.css). The dashed-border action tile at the end of the competition-list grid (Add competition, Import competitions, Backup and restore, Posters, Open another tournament). Use this pattern when adding an action tile inline with a list of cards.

### Called mark: `.called-mark`

The megaphone of **Call to court** and the word **Called**: a match called to its shiaijo that has not started. Draw it with `<CalledMark variant={...}/>` from [called_mark.jsx](web-mobile/js/called_mark.jsx), and ask that module whether to: `isMatchCalled(m)` on the court console, `isCalledInHall(m)` on the hall screens and phones, which leave out a match with a barred competitor.

- **Colour**: `--warn-soft` fill, `--warn` border, `--warn-ink` text (8.75:1). Amber because it is something to do next; never navy, which means running. It does not pulse.
- **Sizes**: none for the console and the phones (the phone rows shrink it from their own class), `tv` for the TV board's top line, `lobby` for the lobby screen.
- **Placement**: never between the two sides, and never where it makes a row taller, with two exceptions. The public Schedule row gives it a line of its own. On the court console, a queue row or Next card whose top line does not fit beside the held room (below) wraps onto a second line, blank until the call. That row is taller before the call too, so calling still moves nothing. The watchlist hero takes an amber band, "Called to court" (`.wl-hero__called`), where a match on court has the navy one.
- **On the TV board's lists** (its rows, the Next line and Up next) there is no mark: a called match is boxed, a `--yellow-100` fill with a `--warn` edge (`.tvd-called`). The mark stays in the top line of a board a team match fills.
- **On the console**, **Undo call** (`.called-undo`) stands beside it in `.called-state`, away from the Call button. Where a match can be called, both hold their room before the call (`.holds-space`), so calling moves no button.

### Schedule rows: `.tw-match` (schedule and home board), `.vsched-item` (viewer match list)

[styles.css](web-mobile/css/styles.css). `.tw-match` is the row of the admin schedule (`admin_schedule_page.jsx`), the public schedule (`viewer_schedule.jsx`) and the home board's slot (`viewer_home.jsx`, with `.court-slot`). Grid: `minmax(65px, 110px) (time and phase) | 1fr (matchup) | auto (court button, admin only)`. `--by-side` drops the third column on the public schedule and puts each side's score in its own cell. The home board's slot (`.court-slot`) has its own two-column grid, `84px | minmax(0, 1fr)`, with no third column, and the public schedule row sets `border: none`, so on that row `--running` and `--highlight` show only the ring. `--running` and `--highlight` draw the **navy `--accent` border with a 2px `--accent-soft` ring** (running state, not red); `--done` sits on the `--surface-2` grey fill instead of fading. `.sched-row` is unused CSS: no screen renders it, so do not build on it.

### Podium: `.podium-step--{1,2,3}`

A league's awards use a three-column layout with `order:` reordering so 1st sits in the middle (visual hierarchy: 2-1-3 left-to-right). The steps use flat token fills: `--yellow-100`, `--surface` and `--orange-50`, and each step has a 4px top border in its place accent. Other competitions use `.awards-hero` for 1st and `.awards-row` for 2nd and the joint 3rds, where the accent colours the icon only. The place accents (the trophy and medal icons, and the league's top borders) are `--gold`, `--silver` and `--bronze` in `:root`.

### "My Match" hero: `.my-match`

Player-viewer-only. Solid `--accent` background, `--accent-fg` text. On a called match the Called mark stands beside the "Your next match" label in `.my-match__head`, outside the label, whose fade would dim it.

### Registration desk: `.rd-*`

Admin-only cross-competition check-in surface ([admin_registration_desk.jsx](web-mobile/js/admin_registration_desk.jsx)). Reuses the `.workspace` shell (rail + main), `.badge`, `.tag-badge`, `.input`, `.select`, `.btn`, `.modal`, and `--focus-ring`. Structure:

- `.rd-rail` / `.rd-rail__item`: competition selector with a per-competition check-in progress meter (`.rd-rail__bar-fill`, navy → `--ok` when complete). Collapses to a horizontal scroller under 860px.
- `.rd-search`: the surface's visual anchor (16px, autofocused); Enter checks in the top fuzzy hit.
- `.rd-row`: roster row: `.rd-check` toggle (role=checkbox, `--ok` when checked, `--warn-strong` when partial), identity block, and the **player tag** (`.rd-tag--number` / `.rd-tag--team`): the number/team-name handed to the competitor (nothing is shown before the draw assigns a number).
- `.rd-handoff`: `--ok-soft` callout shown after a check-in, surfacing the tag large enough to read against a placard.
- `.rd-chip`: a person's other-competition entries; checked chips use the `--ok` family.
- `.rd-walkup` (inline add, setup-only) and the edit modal reuse the standard field/modal vocabulary.

**Colour:** checked-in = `--ok` family (this desk is the only check-in surface; the participants page's Ordering & seeding rows carry no check-in state); the active rail item and search focus use `--accent`; partial presence uses `--warn-strong`. No red (Aka/danger) appears here. The desk lists only competitions whose Check-in tracking setting is on.

## 5. Patterns

### Page shell

```
.app
  ├── .topbar-stack            (sticky z-30)
  │   ├── .topbar              (logo + nav + actions)
  │   └── .running-strip          (soft-navy strip with navy chips, only when any match is running)
  └── .page                    (max-width 1280, 24×32 padding)
      └── route content
```

### Admin workspace

`.workspace` is `grid-template-columns: 200px minmax(0, 1fr)` (sidebar + main; the rail's widest content, the "Other competitions" header, needs ~175px). Sidebar is `.side-nav` with sticky positioning. Under 720px the grid collapses to a single column and the sidebar becomes a horizontal scroller.

### Viewer shell

The spectator/player viewer is mobile-first but adapts at two breakpoints:

| Viewport | `.viewer__shell` max-width | `.viewer__body` padding |
|---|---|---|
| Mobile (< 768px) | 480px | `14px 16px 80px` |
| Tablet (768px – 1023px) | 768px | `16px 20px 80px` |
| Desktop (≥ 1024px) | 1024px | `20px 28px 80px` |

The mobile constraint still holds for phone-sized screens: content layout, typography, and component density are tuned around a single column. Tablet and desktop simply widen the gutter so the same column doesn't feel pinched on larger displays. The desktop tier also switches `.vsched` from a flex list to a 2-column grid so the schedule packs more matches per row.

The Bracket tab is the one exception: `.viewer__shell--bracket` allows 1440px from 768px up, because a bracket is a wide diagram rather than a reading column.

If you add new viewer surfaces, design for the 480px-shell mobile case first and let the tablet/desktop breakpoints relax the container: don't introduce desktop-only layouts inside the viewer.

### Running signal

A running match is signalled in four ways, and each page carries the ones that suit it:
1. On the admin pages, except the court console (which hides it), `.running-strip` appears in the topbar stack with one chip per running match (six at most, then "+N more"). Its label carries a `.dot--running`.
2. The relevant `.bc-match`, `.tw-match`, `.vsched-item` carry the `--running` modifier. The public schedule rows show this modifier alone, with no dot. Other rows, such as the numbered pool match rows, carry the shared `.is-running` class.
3. A `.dot--running` (static navy dot, see Principle 3) marks the running state where a label names it: the "Shiaijo X" label of each running slot on the public home page, the "On now" and "Now · N" headings of the public competition page's Overview, and the "Now" chip of the court console.
4. The navy "● Now" text (`.bc-running`) marks a running match on bracket cards, on the public match card and in the shiaijo headings of the admin and public schedules.

The `StatusBadge` dot is not a match signal. On the public home and competition pages (`showRunningDot`) it marks a competition in its pools or knockout phase, whether or not a match is running.

No page has to carry all four. A missing dot or strip where the list above does not name one is not a bug; a card or row of a running match without its `--running` modifier or `.is-running` class is, with two exceptions: the admin Swiss round table marks a running row only with a navy "Now" cell, and the league matrix marks a running cell with `league-matrix__cell--running`.

Match-decision visual suffixes are documented in [§4 Match cards](#match-cards-bc-match).

## 6. Accessibility

- **Contrast**: `--ink-4` is the floor at 4.7:1 on `--surface` (WCAG AA). For tournament-critical surfaces that must survive venue glare, use `--ink-1` (~18:1, AAA). Don't introduce new gray tokens without re-checking contrast.
- **Keyboard**: every modal honors Escape via `useEscapeToClose`. The admin score editor supports `←` / `→` to navigate between matches **on the same shiaijo**: see [CLAUDE.md](CLAUDE.md) and the note in [admin_schedule_score_editor.jsx](web-mobile/js/admin_schedule_score_editor.jsx). The court console adds `N` / `P` (highlight the next or previous match of the queue), `C` (call it to court) and `R` (start it): [admin_shiaijo_keys.jsx](web-mobile/js/admin_shiaijo_keys.jsx) owns the keys and when they stay quiet, and none of them may be a key of a score editor. The highlighted match has a navy frame (`.is-key-target`) with `C` and `R` drawn on its own buttons (`.keycap`), so it never rests on colour. When adding keyboard shortcuts, gate them on `!isTextEntry(e.target)` (defined in [ui.jsx](web-mobile/js/ui.jsx)) so they don't clobber inputs, and have a new letter key also ask `letterKeysOn()` ([letter_keys.jsx](web-mobile/js/letter_keys.jsx)), so the operator's **Keyboard letter shortcuts** switch turns it off too.
- **Touch**: `@media (pointer: coarse)` blocks bump padding on dense controls. The internal floor is ≥ 36px on shared surfaces and ≥ 44px under coarse pointers: note that platform guidance (Apple HIG, WCAG 2.5.5 AAA) wants 44px universally; the 36px floor is a pragmatic choice for laptop-mouse admin surfaces, not a target to aim for. Test any new dense surface on a tablet before merging.
- **Focus rings**: most buttons take a `2px solid var(--accent)` outline plus the `--focus-ring` token (a few draw the token alone), text-entry controls use the token, and plain `.input` draws its own 3px `--accent-soft` outline. Don't suppress `:focus-visible`: operators tab through forms. See §3 Rings.
- **Motion**: every ambient animation is gated behind `prefers-reduced-motion: reduce`, but there is no single global block to add to. Gate any new animation as described in §3 Motion, with its keyframes in `styles.css`.

## 7. Frontend conventions

### Naming

- Components: BEM-ish: `.block`, `.block__elem`, `.block--mod`, plus `.is-active` / `.is-done` for boolean state.
- Domain blocks: keep the short prefix (`bc-` = bracket, `pool-`, `tw-` = schedule row, `vsched-` = viewer schedule, `tcard-` = tournament card). New domain concepts get their own short prefix.
- Don't reach for utility classes (no `.mt-4`, no `.flex-1`): add semantic class names instead.

### Which JSX owns which surface

When a screenshot lands on your desk, this is where to start reading:

| Surface | File |
|---|---|
| App shell, routing, toast host | [app.jsx](web-mobile/js/app.jsx) |
| Admin tournament list & landing | [admin_shell.jsx](web-mobile/js/admin_shell.jsx) (`AdminDashboard`) |
| Admin competition CRUD (config, participants, pools setup) | [admin_competition.jsx](web-mobile/js/admin_competition.jsx), [admin_setup.jsx](web-mobile/js/admin_setup.jsx), [admin_participants.jsx](web-mobile/js/admin_participants.jsx), [admin_pools.jsx](web-mobile/js/admin_pools.jsx) |
| Admin scoring & schedule | [admin_schedule_page.jsx](web-mobile/js/admin_schedule_page.jsx), [admin_schedule_score_editor.jsx](web-mobile/js/admin_schedule_score_editor.jsx), [admin_scoring_individual.jsx](web-mobile/js/admin_scoring_individual.jsx), [admin_scoring_engi.jsx](web-mobile/js/admin_scoring_engi.jsx), [admin_scoring_team.jsx](web-mobile/js/admin_scoring_team.jsx) (with its `admin_scoring_team_*.jsx` modules), [admin_lineup.jsx](web-mobile/js/admin_lineup.jsx) |
| Admin chrome (nav, side-nav, breadcrumbs) | [admin_shell.jsx](web-mobile/js/admin_shell.jsx) |
| Spectator/player viewer | [viewer_home.jsx](web-mobile/js/viewer_home.jsx), [viewer_competition.jsx](web-mobile/js/viewer_competition.jsx), [viewer_schedule.jsx](web-mobile/js/viewer_schedule.jsx), [viewer_match.jsx](web-mobile/js/viewer_match.jsx), [viewer_standings.jsx](web-mobile/js/viewer_standings.jsx), [viewer_awards.jsx](web-mobile/js/viewer_awards.jsx) (podiums) |
| Bracket tree rendering | [bracket.jsx](web-mobile/js/bracket.jsx) |
| Read-only display boards (scoreboard, lobby, streaming overlay) | [display_scoreboard.jsx](web-mobile/js/display_scoreboard.jsx), [display_lobby.jsx](web-mobile/js/display_lobby.jsx), [streaming_overlay.jsx](web-mobile/js/streaming_overlay.jsx) |
| Glossary popover (kendo terms) | [glossary.jsx](web-mobile/js/glossary.jsx) |
| Auth/reset page | [reset.jsx](web-mobile/js/reset.jsx) |

### Preact primitives

Shared primitives live in [web-mobile/js/ui.jsx](web-mobile/js/ui.jsx) and are also exposed on `window` for legacy callers:

| Primitive | Purpose |
|---|---|
| `StatusBadge` | Render `.badge--<status>` with optional running dot. Use for any tournament-status pill. |
| `StableInput` | Debounced controlled input: keeps a local value during typing and pushes to the parent on debounce/blur. Reach for it when an input lives inside a tree that re-renders on SSE; the parent's setState can otherwise drop characters. |
| `Toast` | Auto-dismissing notification. |
| `useEscapeToClose` | Hook every modal needs. |
| `isTextEntry`, `isInteractiveTarget` | Guards for global keyboard shortcuts. |
| `formatDate`, `pluralize` | Display helpers. |

### Build pipeline

`make go/build` runs `make frontend/build`, which bundles `web-mobile/js/bundle_viewer.jsx` and `bundle_operator.jsx` into `web-mobile/dist/` (two bundles, `vendor.js`, `app.css`). The `//go:embed web-mobile/...` lines in `main.go` then embed `dist/`, `index.html`, the two icons and `vendor/fonts` in the binary. **Edits to JSX or CSS require a rebuild to take effect** in a running server: `make run-mobile` rebuilds automatically.

## 8. Bracket generator (`web/`)

The legacy surface is a Bootstrap 5.3 form. Keep changes there scoped to:
- CSV upload UX
- Validation feedback (`.validation-panel`)
- The format-guide explainer

Don't import mobile-app components or tokens: the file size budget is intentionally small (it's served as a single page) and the visual language is Bootstrap's, with light overrides in [web/css/styles.css](web/css/styles.css). It is the only place the project supports a `[data-theme="dark"]` override.

## 9. Adding to the system

Before introducing a new component, color, or pattern:

1. **Reuse first.** Check the component list in §4: there is almost always a match (especially for status badges, cards, table rows).
2. **Extend, don't fork.** A new button shape is a `.btn--<modifier>`, not a new `.action-button`.
3. **Token-only colors.** No rule in [styles.css](web-mobile/css/styles.css) outside `:root` holds a hex literal: add a token there and reference it. The one exception is [posters.css](web-mobile/css/posters.css), whose printed posters keep fixed paper colours (`--poster-*` on `.poster`, plus a few plain `#fff` and `#000`) that must not follow the app theme. If a hue repeats across components, make it a token, as the `--ok*` ramp does. Status, podium and side colours stay in their own components.
4. **Domain-specific is fine.** Match-side colors and the podium fills live inside their component blocks intentionally. Don't generalize them.
5. **Verify visually.** UI changes are validated in a running browser via `make run-mobile`, not by diff inspection: see [CLAUDE.md](CLAUDE.md) "Common Pitfalls".
6. **Match the prefix.** Pick the existing prefix that covers your concept (`bc-`, `pool-`, `tw-`, `vsched-`, `tcard-`, `viewer-`, `score-`, `running-`, `my-match-`, `wl-`) before inventing a new one.

When in doubt, read the equivalent block in `styles.css` and copy its structure. This system favors visible consistency over abstraction.
