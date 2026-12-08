---
version: alpha
name: Hollawall Finance
description: A calm, trustworthy financial operating workspace grounded in Hollawall orange, cyan, and navy.
colors:
  primary: "#B85C00"
  primaryHover: "#974B00"
  secondary: "#087F8A"
  brandOrange: "#FB9202"
  brandCyan: "#18B8C6"
  brandNavy: "#163746"
  canvas: "#F4F7F7"
  surface: "#FFFFFF"
  surfaceMuted: "#EEF4F5"
  text: "#173443"
  textSecondary: "#526B76"
  border: "#C9DADE"
  positive: "#14735D"
  negative: "#A83E3A"
  warning: "#8A5500"
  categoryTeal: "#008891"
  categoryBlue: "#3978CC"
  categoryViolet: "#8662C1"
  categoryGreen: "#3A9170"
  categoryAmber: "#C17A24"
  categoryRose: "#B05A8B"
  categoryCoral: "#BE6058"
  categorySlate: "#6C7C93"
  categorySea: "#5192A0"
  categoryOlive: "#879344"
  categoryEarth: "#9A6C4A"
  categoryIndigo: "#6877B7"
  categoryLagoon: "#3A8793"
  categoryClay: "#8C665C"
  categoryPlum: "#AA619F"
  categoryPeriwinkle: "#667FBE"
  categoryLeaf: "#718B3B"
  categoryOchre: "#A56D19"
  categoryStone: "#7A7887"
  categoryMaterial: "#A16A3B"
  categoryBonus: "#8B6BB4"
  categoryAccommodation: "#4D879B"
  categoryTool: "#748A49"
typography:
  display:
    fontFamily: Montserrat
    fontSize: 2.4375rem
    fontWeight: 800
    lineHeight: 1.06
    letterSpacing: "-0.035em"
  heading:
    fontFamily: Montserrat
    fontSize: 1.5rem
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  body:
    fontFamily: Montserrat
    fontSize: 0.9375rem
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: Montserrat
    fontSize: 0.75rem
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "0.06em"
rounded:
  sm: 8px
  md: 12px
  lg: 16px
  pill: 999px
spacing:
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
  section: 40px
components:
  application:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.text}"
  brand-mark:
    backgroundColor: "{colors.brandOrange}"
    textColor: "{colors.brandNavy}"
    rounded: "{rounded.sm}"
    size: 40px
  focus-indicator:
    backgroundColor: "{colors.brandCyan}"
    textColor: "{colors.brandNavy}"
    rounded: "{rounded.sm}"
    size: 3px
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "#FFFFFF"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: 12px
    height: 42px
  button-primary-hover:
    backgroundColor: "{colors.primaryHover}"
    textColor: "#FFFFFF"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: 12px
    height: 42px
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: 12px
    height: 42px
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
    padding: 16px
  card-muted:
    backgroundColor: "{colors.surfaceMuted}"
    textColor: "{colors.textSecondary}"
    rounded: "{rounded.md}"
    padding: 16px
  divider:
    backgroundColor: "{colors.border}"
    textColor: "{colors.text}"
    height: 1px
  status-positive:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.positive}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: 8px
  status-negative:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.negative}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: 8px
  status-warning:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.warning}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: 8px
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: 12px
    height: 42px
---

## Overview

Hollawall Finance is an operating workspace, not a promotional page. It should feel calm, legible, precise, and dependable. Visual hierarchy comes from spacing, typography, and restrained surfaces. Orange identifies the brand and primary action. Cyan supports navigation, focus, and analytical data. Navy anchors text and high-contrast financial context.

## Colors

- **Action orange (`#B85C00`)** is the accessible interactive version of Hollawall orange. Use it for the single primary action and active emphasis.
- **Brand orange (`#FB9202`)** is decorative. Do not place white body text on it.
- **Action cyan (`#087F8A`)** supports focus, selected analytical controls, and chart series.
- **Navy (`#163746`)** is the identity anchor for text and high-emphasis finance panels.
- Green, red, and amber are semantic only: positive, negative/destructive, and warning.
- Do not use color alone. Pair every status color with text, iconography, shape, or sign.

## Typography

Montserrat is the sole interface family. Financial values use tabular numerals. Default body text should remain at least 13px, with 15px preferred for reading copy. Text below 11px is prohibited. All-caps labels are short, sparse, and secondary.

## Layout

Use an 8px rhythm with 4px only for compact internal relationships. Desktop content uses a fluid gutter up to 36px. Mobile controls are at least 44px high. A page should expose one title, one concise description, and one primary action before its data.

## Elevation & Depth

Borders and spacing provide most separation. Shadows remain subtle and appear only on raised interactive or summary surfaces. Avoid glass effects, stacked shadows, and decorative gradients in operational screens.

## Shapes

Controls use 8px corners. Panels use 12px. Large modal or summary surfaces may use 16px. Pills are reserved for compact status chips, never general containers.

## Components

- A page has at most one orange primary button in its main header.
- Secondary buttons use a neutral surface and visible border.
- Destructive actions remain red and require explicit labels.
- Cards need a clear information purpose; do not wrap every section in a card.
- Tables align money right, use tabular numerals, and retain labels on small screens.
- Loading, empty, warning, error, and read-only states share the same spacing and tone hierarchy.

## Do's and Don'ts

- Do create hierarchy in grayscale before adding semantic color.
- Do keep financial position and required action visible near the top.
- Do use orange and cyan intentionally, not simultaneously on every component.
- Do preserve keyboard focus and a 44px mobile target.
- Don't introduce another font family, color palette, shadow style, or breakpoint without extending this system.
- Don't use hardcoded white surfaces; use semantic surface tokens for dark-mode safety.
- Don't duplicate page headings or primary actions between the shell and workspace.

## Local operating workspace refinement

The finance dashboard is used repeatedly to understand cash, trace transactions, and manage Projects. The first screen groups consolidated cash with the wallets that make up that position; operational measures follow on the same reading path. Keep navigation, financial totals, and Project tabs easy to find before adding visual emphasis.

- Keep the Hollawall orange, cyan, and navy identity. In the dark theme, use a charcoal-navy canvas (`#101d22`), distinct working surfaces (`#182b31` and `#1d3339`), and legible secondary text (`#bdcdca`). Orange (`#f7b65d`) highlights primary actions; cyan (`#78cbd0`) marks selection and charts.
- Separate related data with alignment, space, and quiet rules. A panel is appropriate when it groups a real task, table, or chart; do not wrap each individual number in another panel.
- Retain the full Project navigation. On small screens tabs scroll horizontally and include a visible hint; keyboard selection must not scroll the whole page unexpectedly.
- Preserve semantic financial colors and text, mobile table access, visible focus, and reduced-motion behavior. Do not turn demo figures into production claims.
- Show the Project search and register before the lifecycle analysis; give the selected wallet and its transactions priority over the cross-wallet distribution chart. Preserve all analysis and financial actions.
- Transaction categories use the recorded category name with a small, stable color marker; color does not imply financial status or replace text. Unrecorded categories remain explicitly unrecorded. Keep transaction table headings aligned to their cells, and use at least 14px for transaction descriptions and amounts.
- The local Project Ringkasan presents total cash in, cash out and their difference, then a full-width statement grouped by transaction direction and category. Categories can reveal their recorded transactions; category totals and the accumulated cash use the existing transaction calculation. Donut segments are percentages of cash out; the center identifies lifetime cash in separately. Optional transaction evidence belongs on its transaction row, with review and expense classification still accessible there.
- In the local document workspace, offer direct paths to a contract, quotation, invoice, recorded payment, and receipt. A payment started from an invoice carries that invoice into an optional receipt step; selecting save-and-issue is explicit, while a saved draft remains recoverable if issuing fails. Do not imply invoice issuance records cash or that an unissued receipt settles an invoice.

### Production parity in local development

- Local development and production use the same complete Project record form: client identity, canonical wallet/unit binding, dates, address, and contract notes. The local adapter persists these fields without replacing the production component with a reduced demo form.
- Project detail keeps the production navigation (`Keuangan`, `Transaksi`, `Pinjaman`, `Presensi`, `Quotation & Invoice`, `Audit`). Local data supplies each panel; production APIs remain unchanged.
- A transaction opened inside a Project shows the action, Project name, and available client details as separate lines; its wallet and business unit are inherited when saving. A labeled two-option selector places expenses on the left and income on the right, with semantic color and a checked state. The local fixture offers Bahan, Gaji, Konsumsi, Bonus, Akomodasi, and Alat for expenses, while live writes retain the categories accepted by the current production contract. Local writes use isolated browser storage.
- Preserve the refined local visual system while restoring feature parity. Do not bring back legacy demo styling when production flow is added.
- Present lifecycle analysis in two steps on every viewport: a four-company workload overview, then one focused company timeline. On mobile, use a company selector; on desktop, use quiet text tabs. Keep all companies available and touch instructions accurate. Show transaction and debt amounts with their records rather than placing them off-screen in wide tables.
- Presensi summaries use four aligned measures on desktop and two columns on mobile; check populated and empty states, including legible evidence links in dark mode.
- Action feedback appears in a prominent top-center notification with a clear close control. Distinguish confirmed success, information, and failure; keep uncertain financial outcomes visible until dismissed. Keep inline validation and avoid claiming success before a response confirms it.
- Destructive actions use the shared confirmation dialog: identify the selected record and actual consequence, make cancellation easy, and preserve the exact typed confirmation required for permanent Project deletion. The dialog supports keyboard focus and works in both themes.
- Local development uses the writable browser workspace at `http://127.0.0.1:5173/?fixture=demo`. Project and transaction changes persist in local storage without any production write; the regular development entry remains read-only. The additional stress fixture remains available through `?fixture=stress`.
- Local Project detail reuses the production attendance and finance panels with clearly identified example attendance, browser-only expense review, and browser-only evidence files. Local document downloads are readable previews, not the server's official branded PDF renderer.

## Anti-slop refinement — 1 December 2026

The canonical visual direction is an operational cash ledger, not a generic card dashboard. Navigation selection uses a quiet rail rather than the same filled orange treatment as primary actions. Financial surfaces use square-to-subtle corners, rules, and alignment; orange remains reserved for task completion, while cyan identifies analysis and navigation. Analytical mode and unit selectors read as tabs, not repeated calls to action. Project lifecycle analysis is one complete, interactive Portfolio Tape; its chrome is compact, flat, and secondary to the Project register.

- Use Indonesian business terms in visible copy. Avoid internal labels such as “Section” and repeated uppercase eyebrow labels.
- Keep one bordered surface only when it represents one coherent instrument, such as the consolidated cash workbench or report preview.
- Do not restore gradients, elevated shadows, decorative badges, or filled active controls to lifecycle analysis.
- Preserve the register-before-analysis order on Project, bounded report tables, a four-company overview leading to one shared annual timeline, keyboard access, and reduced motion.

## Portfolio Tape — 12 January 2027

Project lifecycle uses progressive disclosure instead of four competing mini-terminals. The default overview compares workload across Holla, Hojja, Texturin Bali, and Texturin Surabaya without rendering four charts. Choosing a company opens one tape with one sticky 12-month axis and one horizontal viewport. Project columns remain ordered from older to newer start dates. The vertical lifecycle bar shows start-to-snapshot or start-to-completion duration; a thin rail with endpoint dots shows first-to-last transaction activity; completed work uses a labeled end-cap.

- Do not restore per-company toolbars, per-company month axes, nested vertical scrolling, chart pagination, gradients, or oversized candlesticks.
- Desktop uses quiet company tabs; mobile uses a 44px selector. Both start at `Semua perusahaan`, where four neutral summaries answer which portfolio needs attention. Both show only one company when the timeline opens, without changing the selected year or source data.
- Company identity is carried by name and copy, not four competing hues. Color remains semantic: Project age, completion, selection, positive/negative cashflow, and warnings.
- Company summaries expose total, active, completed, and oldest active Project. Project labels use a stable sequence index, a status symbol, a semantic age/status accent, and up to three name lines. Hover or keyboard focus reveals the complete name. Project identity never uses random decorative colors.
- One toolbar controls horizontal scale, `Pas tahun`, and `Terbaru`. Ordinary vertical wheel input remains page scrolling; horizontal wheel or drag pans the tape; modified wheel and pinch adjust column scale.
- A single click or keyboard activation selects a Project. The selection dock exposes period, transaction range, net cashflow, `Buka Project`, and—only for active work—`Selesaikan Project`. Double-click remains a pointer shortcut to detail, never the only route.
- Month labels, status text, start markers, transaction endpoint dots, and completion end-caps keep status understandable without relying on color alone.
- The tape never creates document-level horizontal overflow. Internal overflow is horizontal only. Reduced-motion mode disables inertial panning.

## QA Record — 11 November 2026

- Production build passed with TypeScript checking and Vite bundling.
- All 30 test files and 213 tests passed on Node 24.22.2.
- Light and dark themes were reviewed at 1440 × 1000 and 390 × 844.
- Ringkasan, Proyek, and Laporan were reviewed with a representative production-shaped snapshot.
- Mobile navigation, stacked actions, local table scrolling, long headings, and status messages were checked for viewport containment.
- Keyboard focus, skip navigation, 44px mobile targets, reduced motion, loading, error, read-only, and empty-state treatments remain covered by the canonical layer.
- React `act()` and JSDOM `scrollTo` / navigation warnings remain non-fatal test-environment limitations.

## QA Record — 1 December 2026

- The production-shaped local fixture was reviewed in Chrome at 1440 × 1000, 768 × 1024, 390 × 844, and 320 × 720 in light and dark themes.
- Dashboard, Project, and Reports were checked for horizontal overflow, hierarchy, bounded tables, navigation selection, mobile targets, reduced motion, and console errors.
- All 44 Vitest files passed: 374 tests passed and 2 were skipped. The production build passed with the existing main-chunk warning at approximately 924 kB.
- The focused Playwright color-surface acceptance passed with the Windows Chrome path configured explicitly.

## QA Record — Portfolio Tape

- Production build passed with TypeScript checking and Vite bundling; the existing main-chunk warning remains at approximately 923 kB.
- All 89 Vitest suites passed: 375 tests passed and 2 were skipped. Lifecycle coverage includes the default portfolio overview, focused company selection, one shared axis, selection-first actions, mouse/keyboard/touch input, completion end-caps, and transaction rails.
- Chrome acceptance passed at 1440 × 1000, 1024 × 768, 390 × 844, and 320 × 720 in light and dark themes with reduced motion enabled.
- Browser checks confirmed four overview summaries followed by one selected company tape on desktop and mobile, 12 shared month labels, horizontal-only internal overflow where needed, no document overflow, 44px mobile controls, Project route restoration, and zero console, page, or request errors.
