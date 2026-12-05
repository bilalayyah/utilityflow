import { Suspense } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { ToolPageLayout } from '../components/tool/ToolPageLayout';
import { pastelForKey } from '../components/tool/pastel';
import { workbenchFallbackMinH } from '../config/workbenchFallback';
import { useLocale } from '../locales/LocaleContext';
import { toolHref } from '../locales/config';
import { formatString } from '../locales/ui';
import { getLocalizedTool, getToolByLocalizedSlug } from '../locales/tools';
import { NotFoundPage } from './NotFoundPage';

export function ToolPage() {
  const { locale, t } = useLocale();
  const { toolSlug = '' } = useParams<{ toolSlug: string }>();
  const tool = getToolByLocalizedSlug(toolSlug, locale);

  if (!tool) {
    return <NotFoundPage />;
  }

  // Cross-locale slug guard: an English slug visited under /es/ (or vice
  // versa) redirects to the correct localized URL instead of serving a
  // duplicate page under the wrong slug.
  const localized = getLocalizedTool(tool, locale);
  if (localized.slug !== toolSlug) {
    return <Navigate to={toolHref(localized.slug, locale)} replace />;
  }

  const ToolComponent = localized.component;
  const palette = pastelForKey(localized.id);

  // CLS (2026-11-24, re-measured 2026-12-04 for Audit D H-1): the Suspense
  // fallback reserves workbench space while the lazy tool chunk loads.
  // The reserve lives in src/config/workbenchFallback.ts (SHARED with the
  // prerender replica in scripts/prerender-body.ts — the two must agree
  // or hydration itself jumps). Values are MEASURED settled section
  // heights converted with border-box arithmetic (min-h = section height
  // − section padding: 32 mobile / 48 desktop; the fallback div's p-12
  // is INSIDE min-height under Tailwind's border-box preflight). The
  // Nov 24 values assumed content-box and undershot: merge-pdf rendered
  // a 152px fallback section against a 198px tool (+46px), and the
  // prerender hardcoded 480px (512px section) — a 360px hydration jump.
  // With the corrected reserves the prerender, first commit, and settled
  // tool all paint the section at the same height (198px for merge-pdf).
  const fallbackMinH = workbenchFallbackMinH(localized.id);

  return (
    <ToolPageLayout tool={localized}>
      <Suspense
        fallback={
          // CLS guard (Audit Fix #11): the lazy tool chunk arrives late on
          // slow networks, and the loaded workspace (700–1,300px on mobile)
          // is far taller than this fallback (~120px). Without reserved
          // space the whole guide section below jumps down (measured CLS
          // 0.291 on /word-counter/ mobile, Slow 4G). The min-height
          // reserves typical workspace space so the swap barely moves
          // anything; the text is vertically centred in the reserved box.
          // Desktop workspaces are shorter, so the reserve is smaller there.
          <div
            className={`rounded-2xl ${palette.card} p-12 text-center text-sm text-slate-500 shadow-sm ${fallbackMinH} flex items-center justify-center`}
          >
            {formatString(t.toolPage.loadingWorkspace, { name: localized.name })}
          </div>
        }
      >
        <ToolComponent />
      </Suspense>
    </ToolPageLayout>
  );
}
