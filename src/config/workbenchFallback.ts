/**
 * Workbench Suspense-fallback reserves (CLS fix, Audit D H-1, 2026-12-04).
 *
 * Shared by the client fallback (src/pages/ToolPage.tsx) and the
 * prerender replica (scripts/prerender-body.ts) so the prerendered
 * workbench, the first client commit, and the settled tool all paint
 * the workbench section at EXACTLY the same height. Any mismatch moves
 * the guide grid below it and, on short-workbench tools, shifts content
 * that is already inside the mobile viewport (measured CLS 0.124 on
 * /merge-pdf/ before this fix).
 *
 * BORDER-BOX ARITHMETIC (the Nov 24 values were wrong — read this
 * before changing a number): Tailwind v4 preflight sets
 * `box-sizing: border-box` globally, so `min-height` on the fallback
 * div INCLUDES its p-12 padding (96px), it is NOT added on top.
 * The fallback div's rendered height is therefore
 * max(text ~22px + 96px padding, min-h) = min-h whenever min-h > 118px.
 * The section adds its own padding plus its 1px border:
 * p-4 (32px) + border (2px) on mobile, sm:p-6 (48px) + border (2px)
 * on desktop. So for a settled section height H:
 *   mobile min-h  = H - 34,   desktop min-h = H - 50.
 * (The prerender replica carries the same border classes, so the same
 * value yields the same height there too.)
 *
 * Settled section heights below are MEASURED on the live site
 * (Playwright, 2026-12-04 — mobile 390px / desktop 1440px, after the
 * tool chunk + guide detail loaded). The old Nov 24 map assumed
 * content-box (min-h + 96 padding) and undershot every entry:
 * merge-pdf rendered a 152px fallback section against a 198px tool
 * (+46px jump), and the prerender replica hardcoded 480px for every
 * tool (512px section) — a 360px hydration jump on top of it.
 *
 * Tools not listed keep the default reserve (tall text tools; their
 * guide sits below the fold through the transition, so the undershoot
 * never shifts visible content — word-counter CLS 0 measured).
 */
export const WORKBENCH_FALLBACK_DEFAULT = 'min-h-[680px] lg:min-h-[480px]';

/**
 * Per-tool fallback min-height classes (mobile / desktop).
 * Values are the fallback DIV's min-height (= settled section height
 * minus section padding, see above).
 */
export const WORKBENCH_FALLBACK_MIN_H: Record<string, string> = {
  // PDF tools — compact drop-zone workbenches.
  // Settled 198px both widths (6 tools):
  'merge-pdf': 'min-h-[164px] lg:min-h-[148px]',
  'split-pdf': 'min-h-[164px] lg:min-h-[148px]',
  'pdf-to-images': 'min-h-[164px] lg:min-h-[148px]',
  'images-to-pdf': 'min-h-[164px] lg:min-h-[148px]',
  'pdf-page-rotator': 'min-h-[164px] lg:min-h-[148px]',
  'pdf-watermark': 'min-h-[164px] lg:min-h-[148px]',
  // Settled 218px mobile / 198px desktop (4 tools — taller drop zone):
  'add-pdf-page-numbers': 'min-h-[184px] lg:min-h-[148px]',
  'pdf-metadata-editor': 'min-h-[184px] lg:min-h-[148px]',
  'pdf-text-extractor': 'min-h-[184px] lg:min-h-[148px]',
  'reorder-delete-pdf-pages': 'min-h-[184px] lg:min-h-[148px]',
  // Settled 534px mobile / 332px desktop (was 406/188 under the old
  // content-box arithmetic — undershot by 96px both widths; harmless
  // for CLS only because the guide sat just below the fold, fixed here
  // so the first commit matches the settled height exactly).
  'bmi-calculator': 'min-h-[500px] lg:min-h-[282px]',
};

export function workbenchFallbackMinH(toolId: string): string {
  return WORKBENCH_FALLBACK_MIN_H[toolId] ?? WORKBENCH_FALLBACK_DEFAULT;
}
