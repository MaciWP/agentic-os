---
target: toda la app Agentic OS
total_score: 24
max_score: 40
na_heuristics: 
p0_count: 0
p1_count: 4
target_identity: "url:http://agentic-os.localhost:4317/"
timestamp: 2026-11-04T08-44-06Z
slug: agentic-os-localhost
---
Method: dual-agent (A: design review · B: detector + browser)

## Score: 24/40 (Acceptable)
H1 3 · H2 3 · H3 2 · H4 2 · H5 2 · H6 2 · H7 3 · H8 2 · H9 3 · H10 2

## Specificity
Mostly authored (Deck rail, Days-in-column strip, env-remove flow, harness colours). Generic layer: Health KPI tiles + sparklines, Usage 4 KPI cards + 8 icon tabs, Home big-number cards, Notes double heatmap, Agents kanban with empty columns, brand-mark gradient/glow (tokens.css:351).
Detector: 4 warnings (side-tab x2, layout-transition, border-accent-on-rounded), all false positives or state-bearing. Browser overlay blocked by CSP (script-src 'self').

## Priority issues
- [P1] Accent hue collides with status: --blk-rose h15 vs --bad h25, --blk-amber = --warn h75, --blk-green = --ok h155 (tokens.css:38-40, 18-20). bg-primary used on agenda blocks and data series. Fix: move block hues off status hues; never bg-primary for data.
- [P1] Waiting counts disagree: Home "2 asking", rail "Waiting on you 8", Agents "12 waiting", tab "(5)". Fix: one vocabulary (asks vs finished) everywhere.
- [P1] Home overdue task rows lose title (task-row.tsx:111-127). Fix: truncate the mono item, min-w on title.
- [P1] Stop unconfirmed and no resume (terminals/window.tsx:421, monitor/parts.tsx:208). Fix: confirm while working (in-app popover) or Undo with resume.
- [P2] Home agent rows lack session/ticket identity (home/side.tsx:217); ticket CTA "Start ticket" on a ticket already in PR; Mosaic auto-fill leaves empty third.

## Persona red flags
Alex: no next-asking-agent key; Stop in tab order unguarded. Sam: Mosaic state in title only; ink-2/60 3.07:1, ink-2/70 3.80:1; 10px text; nested main; duplicate accessible names. Real user: counts disagree, ask buried under agenda and 145 mails.

## Minor
Locale mix (es separators, English copy) and PRODUCT.md vs DESIGN_SYSTEM.md language conflict; eyebrow labels in 5 places; Usage chart scaled to prior period; /projects redirects; Tickets nav sixth.
