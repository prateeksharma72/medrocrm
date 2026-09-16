# Medro CRM — Glass design system

One system, one source of truth. Every surface in the app is built from the
tokens and primitives below; nothing is styled inline, and no screen carries a
colour or a blur value of its own.

Tokens are authored in `packages/design-system/tokens/*.json` and built into
`src/styles/tokens.css` (CSS custom properties) and `src/generated/tokens.ts`
(typed values for the places CSS variables cannot reach — Recharts props and
media queries). Run `pnpm --filter @medro/design-system build:tokens` after any
token change; both artefacts are committed.

## The canvas

The app sits on a fixed, full-viewport gradient (`--color-canvas-from` →
`--color-canvas-to`) with three heavily blurred, low-opacity blobs — cool blue,
faint lilac and warm white — and a ≤3% noise overlay. The blobs exist so the
glass has something to refract; without them frosted panels read as flat grey.

## The three glass tiers

| Tier | Used for | Fill | Blur | Radius | Shadow |
|---|---|---|---|---|---|
| `glass-1` | Sidebar, topbar, page panels, filter bar | white 62% | 24px, saturate 160% | `xl` (20px) | `md` |
| `glass-2` | Nested surfaces: table containers, cards, stat cards, kanban columns | white 45% | 16px | `lg` (16px) | `sm` |
| `glass-3` | Floating overlays: menus, popovers, dialogs, drawers, toasts, command palette | white 82% | 32px | `lg`–`xl` | `lg` |

Each tier is a utility class (`.glass-1`, `.glass-2`, `.glass-3`) defined once in
`packages/design-system/src/styles/index.css`. Borders are hairline and
white-translucent, with a faint dark edge (`--color-glass-edge`) so a panel still
reads against a light part of the canvas.

**Blur is a surface property, never a content property.** Rows, badges, chips and
inputs sit *on* glass with solid or tinted fills; they do not blur. A page should
never show more than about ten blurred layers at once — `backdrop-filter` is the
most expensive thing on the page.

## Colour

| Token | Value | Use |
|---|---|---|
| `--color-action-primary` | `#0B1220` | The one dark CTA per view ("New lead") |
| `--color-accent-500` | `#2563EB` | Links, active nav, progress, selected tab text |
| `--color-text-primary` | `#0F172A` | Body and headings |
| `--color-text-secondary` | `#475569` | Labels, secondary cells |
| `--color-text-muted` | `#64748B` | Meta, timestamps, placeholders |

Semantic pairs are pastel background + saturated foreground, and every status
enum in the app maps to one of them — no grey fallbacks for real statuses:
`success` green, `info` blue, `warning` amber, `danger` red, `violet` (lead
"Working"), `neutral` grey.

## Scales

- **Radius:** `sm` 8 · `md` 12 · `lg` 16 · `xl` 20 · `2xl` 24 · `full`. Badges,
  filter chips and segmented tabs are pills.
- **Spacing:** one step is 4px (`space.1`); the numeric utilities are derived
  from it, and a step the preset does not define fails the design-system test
  rather than silently doing nothing.
- **Type:** page title 28–32 semibold, section 18 semibold, body and cells 14,
  meta 12–13.
- **Motion:** 150–200ms ease-out for hover and press, 200–250ms for overlays
  (fade plus a 4–8px rise). Everything respects `prefers-reduced-motion`.

## Accessibility

Glass is not an excuse for low contrast. Every text colour is checked against
the glass tier it actually sits on, over the canvas, not against white. Focus is
a 2px accent ring at 30% opacity plus a border shift, visible on every
interactive element. Menus, dialogs, tabs and the table are fully keyboard
navigable, and the axe suite runs over every route in light and dark.

## Using it

Import the primitives from `@medro/design-system`. If a screen needs something
the system does not have, the component is added to the system — a one-off style
in a feature folder is a lint error (`no-restricted-syntax` on raw colour and
spacing literals), and `packages/design-system/src/test/tailwind-scale.test.ts`
fails the build if a utility outside the scale appears anywhere in `web/src`.

## The correction pass

The first glass pass produced flat off-white cards on flat grey: the canvas was
a single colour, so `backdrop-filter` had nothing to refract, and eight pages
still wrapped their header in an opaque strip glued to the topbar. What changed:

- **A real canvas.** `CanvasBackdrop` paints three 120px-blurred colour blobs —
  cool blue, pale lilac, warm white — over a three-stop gradient, with a 2.5%
  noise overlay. Fixed, inert, `-z-10`, painted once.
- **Tiers as specified.** `glass-1` 58% / blur 24 / radius 22, `glass-2` 45% /
  blur 16 / radius 16, `glass-3` 80% / blur 32 / radius 18, each with the inner
  white top highlight that makes a panel look lit from above.
- **One page pattern.** `PageHeader` sits on the canvas; the opaque header strip
  is gone from every route.
- **Overlay scrollbars.** 8px, inset, transparent track; the page itself does
  not scroll — only the content region does.
- **Charts from tokens.** Palette `#2563EB / #7C3AED / #0EA5E9 / #F59E0B`,
  horizontal dashed grid only, rounded 6px bar caps at 48px max width, a 1px
  vertical guide instead of the grey hover block, a `glass-3` tooltip with a
  colour dot per series, and legend chips under the chart.
- **Controls.** `Segmented` (one glass track, the active segment lifted in near
  solid white) replaces every hand-rolled button row; checkboxes are 18px
  rounded squares; `Kbd` is sans, and identifiers are tabular figures rather
  than monospace.

## Verification (correction pass)

- **Canvas:** an abstract mesh SVG (`packages/design-system/src/assets/canvas-*.svg`)
  is the document background, light and dark. It is the background of `body`
  rather than an element, so nothing can paint over it and no stacking context
  can lose it. Panels visibly pick up its blue, lilac and mint as they move over
  it.
- **Blur budget:** five backdrop-filtered layers on the deal board (sidebar,
  topbar, page strip, column, card), well inside the ≤12 target.
- **Scrollbars:** 8px overlay thumbs, inset, transparent track; the page itself
  does not scroll — only the content region and the panels inside it.
- **Monospace:** none outside code. Identifiers use tabular figures.
- **Charts:** every colour comes from `color.chart.categorical` in the token
  file. Curves are used where the x axis is time (Forecast); categories (line of
  business, stage funnel) stay as bars, because a curve between MedroWorks and
  IT services would draw a relationship that does not exist.
- **Contrast:** the active-nav link on the selected tint was 3.6:1 with
  `#2563EB`; `--color-text-link` is now `#1D4ED8`, which passes on white (6.3:1)
  and on the tint (5.1:1). All twelve axe suites pass in light and dark.
- **Grep:** `bg-white`, `bg-gray`, `bg-slate`, `border-gray`, `#4A78A8` and
  `#E08A3C` — zero occurrences in `web/src` and `packages/design-system/src`.
- **Screenshots:** `docs/screenshots/glass/` — 24 routes at 1440×900 and six at
  390×844.
