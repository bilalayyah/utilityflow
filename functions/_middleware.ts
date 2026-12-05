// functions/_middleware.ts — Cloudflare Pages Functions middleware
// (Audit Fix #2 soft 404s + Fix #15 trailing-slash redirect).
//
// - Unknown page paths get a real HTTP 404 status (static 404 body with
//   the site chrome, so the client-side 404 page still renders) instead
//   of the fallback's 200.
// - Known routes requested without a trailing slash 301 to the slash
//   version (except `/`).
// - The three known dead/guessed URLs 301 to their real pages here too:
//   _redirects carries the same rules, but whether _redirects or Functions
//   runs first is not guaranteed, so both layers redirect them.
// - Everything else passes through untouched: /api/*, /assets/*, files
//   with an extension, sitemap/robots/ads.txt, favicon, og-image.
// - L-14: /og/* is NOT a blind passthrough. Real images return 200; a
//   guessed /og/* path that Pages would serve the SPA fallback for
//   (text/html) gets a plain 404 instead, so crawlers never see a 200
//   for a non-existent OG image.
// - EXCEPTION: the Google/Yandex verification files are NOT passed
//   through. Cloudflare Pages always 308-redirects *.html URLs to the
//   extensionless URL (no setting disables it), and the extensionless
//   path then 404s — so these files can never return 200 as static
//   assets. The middleware serves their exact bytes directly instead:
//   a Function-served response bypasses Pages' static-asset routing
//   (and _redirects), so no 308 happens.

import { KNOWN_ROUTES } from './known-routes';

const PASSTHROUGH_PREFIXES = ['/api/', '/assets/', '/og/'];

const PASSTHROUGH_EXACT = new Set([
  '/sitemap.xml',
  '/robots.txt',
  '/ads.txt',
  '/favicon.svg',
  '/og-image.jpg',
]);

// Search-engine verification files — byte-identical to the files in
// public/ (same names). NO trailing newline on either file. Keep both in
// sync if the verification files ever change.
const VERIFICATION_FILES: Record<string, string> = {
  '/googlec9e8a7a2828e1238.html':
    'google-site-verification: googlec9e8a7a2828e1238.html',
  '/yandex_1e4f4374733f0a22.html':
    '<html>\n    <head>\n        <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">\n    </head>\n    <body>Verification: 1e4f4374733f0a22</body>\n</html>',
};

// Same six redirects as public/_redirects (both slash forms).
const LEGACY_REDIRECTS: Record<string, string> = {
  '/privacy/': '/privacy-policy/',
  '/privacy': '/privacy-policy/',
  '/pdf-merger/': '/merge-pdf/',
  '/pdf-merger': '/merge-pdf/',
  '/categories/text-writing/': '/category/text-writing-tools/',
  '/categories/text-writing': '/category/text-writing-tools/',
};

interface MiddlewareContext {
  request: Request;
  next: () => Promise<Response>;
}

function hasFileExtension(pathname: string): boolean {
  const last = pathname.split('/').pop() ?? '';
  return last.includes('.');
}

function redirectTo(url: URL, pathname: string): Response {
  const target = new URL(url.toString());
  target.pathname = pathname;
  return Response.redirect(target.toString(), 301);
}

// M-1: dedicated 404 <head> for unknown paths. The SPA shell returned by
// context.next() is the HOME prerender, so its raw HTML carries the home
// title, `index, follow`, home canonical, hreflang links and home JSON-LD
// — all wrong on a 404 URL. Rewrite ONLY the <head>: swap in a 404 title /
// description / `noindex, follow`, and strip every SEO tag that points at
// the home page (canonical, hreflang, keywords, og:*, twitter:*, JSON-LD).
// The functional head tags are kept verbatim — theme inline script, fonts
// preconnect + stylesheet, AdSense script, gtag inline stub, entry module
// script, modulepreload links, CSS link — so the client-side 404 page
// still renders. No asset hashes are hardcoded: everything below is a
// targeted string replacement/removal on the shell HTML at runtime, so it
// survives rebuilds. Matching is attribute-order agnostic.
const NOT_FOUND_TITLE = 'Page Not Found (404) | UtilityFlow';
const NOT_FOUND_DESCRIPTION =
  "The page you're looking for doesn't exist or was moved. Browse all 87 free UtilityFlow tools instead.";

function rewrite404Head(html: string): string {
  const headMatch = html.match(/<head[^>]*>([\s\S]*?)<\/head>/i);
  if (!headMatch) return html;
  let head = headMatch[1];

  // Title: replace if present, otherwise insert at the top of <head>.
  const titleTag = `<title>${NOT_FOUND_TITLE}</title>`;
  if (/<title>[\s\S]*?<\/title>/i.test(head)) {
    head = head.replace(/<title>[\s\S]*?<\/title>/i, titleTag);
  } else {
    head = `${titleTag}\n    ${head}`;
  }

  // Description + robots: replace if present, otherwise insert after <title>.
  const descriptionTag = `<meta name="description" content="${NOT_FOUND_DESCRIPTION}" />`;
  if (/<meta[^>]*\bname="description"[^>]*>/i.test(head)) {
    head = head.replace(/<meta[^>]*\bname="description"[^>]*>/i, descriptionTag);
  } else {
    head = head.replace(/<\/title>/i, `</title>\n    ${descriptionTag}`);
  }
  const robotsTag = '<meta name="robots" content="noindex, follow" />';
  if (/<meta[^>]*\bname="robots"[^>]*>/i.test(head)) {
    head = head.replace(/<meta[^>]*\bname="robots"[^>]*>/i, robotsTag);
  } else {
    head = head.replace(/<\/title>/i, `</title>\n    ${robotsTag}`);
  }

  // Strip every SEO tag that belongs to the home page (no canonical at
  // all on a 404 — there is no /404/ page to point at).
  head = head.replace(/<link[^>]*\brel="canonical"[^>]*>/gi, '');
  head = head.replace(/<link[^>]*\brel="alternate"[^>]*>/gi, '');
  head = head.replace(/<meta[^>]*\bname="keywords"[^>]*>/gi, '');
  head = head.replace(/<meta[^>]*\bproperty="og:[^"]*"[^>]*>/gi, '');
  head = head.replace(/<meta[^>]*\bname="twitter:[^"]*"[^>]*>/gi, '');
  head = head.replace(/<script[^>]*\btype="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/gi, '');

  const openTag = headMatch[0].slice(0, headMatch[0].indexOf(headMatch[1]));
  const start = headMatch.index!;
  return html.slice(0, start) + openTag + head + '</head>' + html.slice(start + headMatch[0].length);
}

// DELETE-ALL-BLOG (2026-12-02): the whole /blog/ section was removed.
// Removed blog URLs get a real HTTP 410 Gone (same shell-rewrite approach
// as the 404 above — dedicated Gone title/description, home SEO tags
// stripped, no canonical). NOTE: Cloudflare Pages _redirects does NOT
// support 410 (only 301/302/303/307/308 + 200 rewrites; a 410 line there
// is silently ignored), so the middleware Function is the ONLY 410 path.
const GONE_TITLE = 'Page Gone (410) | UtilityFlow';
const GONE_DESCRIPTION =
  'This blog page was removed. Browse all 87 free UtilityFlow tools instead.';

function rewrite410Head(html: string): string {
  const headMatch = html.match(/<head[^>]*>([\s\S]*?)<\/head>/i);
  if (!headMatch) return html;
  let head = headMatch[1];

  const titleTag = `<title>${GONE_TITLE}</title>`;
  if (/<title>[\s\S]*?<\/title>/i.test(head)) {
    head = head.replace(/<title>[\s\S]*?<\/title>/i, titleTag);
  } else {
    head = `${titleTag}\n    ${head}`;
  }

  const descriptionTag = `<meta name="description" content="${GONE_DESCRIPTION}" />`;
  if (/<meta[^>]*\bname="description"[^>]*>/i.test(head)) {
    head = head.replace(/<meta[^>]*\bname="description"[^>]*>/i, descriptionTag);
  } else {
    head = head.replace(/<\/title>/i, `</title>\n    ${descriptionTag}`);
  }
  const robotsTag = '<meta name="robots" content="noindex, follow" />';
  if (/<meta[^>]*\bname="robots"[^>]*>/i.test(head)) {
    head = head.replace(/<meta[^>]*\bname="robots"[^>]*>/i, robotsTag);
  } else {
    head = head.replace(/<\/title>/i, `</title>\n    ${robotsTag}`);
  }

  head = head.replace(/<link[^>]*\brel="canonical"[^>]*>/gi, '');
  head = head.replace(/<link[^>]*\brel="alternate"[^>]*>/gi, '');
  head = head.replace(/<meta[^>]*\bname="keywords"[^>]*>/gi, '');
  head = head.replace(/<meta[^>]*\bproperty="og:[^"]*"[^>]*>/gi, '');
  head = head.replace(/<meta[^>]*\bname="twitter:[^"]*"[^>]*>/gi, '');
  head = head.replace(/<script[^>]*\btype="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/gi, '');

  const openTag = headMatch[0].slice(0, headMatch[0].indexOf(headMatch[1]));
  const start = headMatch.index!;
  return html.slice(0, start) + openTag + head + '</head>' + html.slice(start + headMatch[0].length);
}

const GONE_H1 =
  '<h1 class="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900">Page Gone</h1>';

// O-2 (revised, Report C L-1): the SPA shell returned by context.next()
// is the HOME prerender, so its body carries the home hero H1 ("Free
// Online Tools Built for Speed and Privacy.") — wrong on a 404 URL for
// any crawler that reads the body. The old text-matched strip targeted a
// stale hero string ("Practical online utilities…") and never fired.
// Replace the FIRST <h1>...</h1> in the shell (the homepage has exactly
// one H1, the hero) with a dedicated 404 H1, so the static 404 body
// carries a correct heading even before React mounts and renders the
// client-side 404 page ("We couldn't find that page."). Applied ONLY in
// the unknown-path branch below; known routes are untouched.
const NOT_FOUND_H1 =
  '<h1 class="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900">Page Not Found</h1>';

function replaceHomeHeroH1(html: string, h1: string): string {
  return html.replace(/<h1[^>]*>[\s\S]*?<\/h1>/i, h1);
}

// SSR-FLASH FIX, Option B (2026-12-05): the shell returned by
// context.next() is the HOME prerender, so its <main> carries the home
// hero, pills and 87 tool cards — wrong on a 404/410 URL for any crawler
// that reads the body (and a visible flash of the homepage for a
// no-JS visitor). Replace the WHOLE <main> block with a dedicated
// static 404/Gone body that mirrors src/pages/NotFoundPage.tsx in its
// EN strings (the same English-only convention as the head rewrites
// above — non-EN unknown URLs already got the EN home body). The header
// and footer chrome come from the shell, so only the <main> content is
// duplicated here — if NotFoundPage.tsx changes, update this builder too.
// Icons are the same lucide SVGs scripts/static-icons.ts inlines
// (copied from the generated file — same source, same wrapper).
// Palette classes are the single neutral palette from
// src/components/tool/pastel.ts (all 12 palettes are identical now).
function lucideSvg(inner: string, className: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="${className}" aria-hidden="true">${inner}</svg>`;
}

const NOT_FOUND_CATEGORIES: Array<{ name: string; href: string; icon: string }> = [
  { name: 'Text &amp; Writing Tools', href: '/category/text-writing-tools/', icon: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>' },
  { name: 'Developer Tools', href: '/category/developer-tools/', icon: '<path d="m18 16 4-4-4-4"/><path d="m6 8-4 4 4 4"/><path d="m14.5 4-5 16"/>' },
  { name: 'Calculators', href: '/category/calculators/', icon: '<rect width="16" height="20" x="4" y="2" rx="2"/><line x1="8" x2="16" y1="6" y2="6"/><line x1="16" x2="16" y1="14" y2="18"/><path d="M16 10h.01"/><path d="M12 10h.01"/><path d="M8 10h.01"/><path d="M12 14h.01"/><path d="M8 14h.01"/><path d="M12 18h.01"/><path d="M8 18h.01"/>' },
  { name: 'Social Media Tools', href: '/category/social-media-tools/', icon: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" x2="15.42" y1="13.51" y2="17.49"/><line x1="15.41" x2="8.59" y1="6.51" y2="10.49"/>' },
  { name: 'PDF Tools', href: '/category/pdf-tools/', icon: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M8 13h2"/><path d="M14 13h2"/><path d="M8 17h2"/><path d="M14 17h2"/>' },
  { name: 'SEO Tools', href: '/category/seo-tools/', icon: '<path d="m8 11 2 2 4-4"/><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>' },
  { name: 'Image &amp; File Tools', href: '/category/image-file-tools/', icon: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>' },
];

const NOT_FOUND_CARD = 'bg-white border border-[#E5E5EA] dark:bg-[#131D31] dark:border-[#243247]';
const NOT_FOUND_ICON = 'bg-[#E7F3EE] text-[#0E8A66] dark:bg-emerald-500/15 dark:text-emerald-300';

/** Static 404 (isGone=false) or Gone (isGone=true) <main>, EN strings. Exported for the regression guard (scripts/check-static-shell.mjs). */
export function notFoundMain(isGone: boolean): string {
  const eyebrow = isGone ? '410 Gone' : '404 · Not Found';
  const heading = isGone ? 'Page Gone' : 'We couldn’t find that page.';
  const description = isGone
    ? GONE_DESCRIPTION
    : 'The URL may have moved, or this utility has not been released yet. Search below or browse our categories to find what you need.';
  const cards = NOT_FOUND_CATEGORIES.map(
    (category) =>
      `<a href="${category.href}" class="flex items-center gap-2.5 rounded-2xl ${NOT_FOUND_CARD} px-3.5 py-2.5 text-sm font-medium text-slate-800 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">` +
      `<span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${NOT_FOUND_ICON}">${lucideSvg(category.icon, 'w-4 h-4')}</span>` +
      `<span>${category.name}</span></a>`
  ).join('');
  return (
    `<main id="main-content" data-prerendered-body="true" class="flex-1">` +
    `<div class="mx-auto max-w-4xl px-4 py-16 sm:px-6 sm:py-24 lg:px-8">` +
    `<p class="font-mono text-sm font-semibold text-indigo-600 mb-3">${eyebrow}</p>` +
    `<h1 class="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900">${heading}</h1>` +
    `<p class="mt-3 text-base text-slate-600 max-w-xl leading-relaxed">${description}</p>` +
    `<div class="mt-8"><div class="relative w-full max-w-2xl"><form role="search" aria-label="Search tools or categories"><div class="relative flex items-center">` +
    lucideSvg('<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>', 'pointer-events-none absolute start-4 w-5 h-5 text-[#64748B]') +
    `<input type="search" placeholder="Search tools or categories (e.g., word counter, JSON, PDF, calculators)..." aria-label="Search tools or categories" class="w-full rounded-xl border border-[#E5E5EA] bg-white py-3.5 ps-12 pe-28 text-sm sm:text-base text-[#1D1D1F] placeholder:text-[#64748B] shadow-sm transition-colors focus:border-[#0E8A66] focus:outline-none focus:ring-2 focus:ring-[#0E8A66]/20 no-native-clear" />` +
    `<button type="submit" class="absolute end-2 rounded-lg bg-[#0B7A59] px-3.5 py-2 text-xs sm:text-sm font-semibold text-white transition-colors hover:bg-[#0B7557] whitespace-nowrap shrink-0 cursor-pointer">Search</button>` +
    `</div></form></div></div>` +
    `<div class="mt-8 flex flex-wrap gap-3">` +
    `<a href="/" class="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:from-indigo-700 hover:to-violet-700">` +
    lucideSvg('<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>', 'w-4 h-4 rtl:rotate-180') +
    `Return Home</a>` +
    `<a href="/tools/" class="inline-flex items-center rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 shadow-sm hover:border-indigo-300 hover:text-indigo-700 transition-colors">Browse Directory</a>` +
    `</div>` +
    `<div class="mt-12 pt-8 border-t border-slate-200">` +
    `<h2 class="text-sm font-semibold text-slate-900 mb-4">Browse Categories</h2>` +
    `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">${cards}</div>` +
    `</div></div></main>`
  );
}

const MAIN_OPEN = '<main id="main-content" data-prerendered-body="true" class="flex-1">';

/**
 * Replace the shell's whole <main>...</main> block with the given static
 * main. Returns the input unchanged when the block is not found (e.g. a
 * stale shell) — callers fall back to the H1-only rewrite in that case.
 * Exported for the regression guard (scripts/check-static-shell.mjs).
 */
export function replaceMainBody(html: string, mainHtml: string): string {
  const start = html.indexOf(MAIN_OPEN);
  if (start === -1) return html;
  const end = html.indexOf('</main>', start);
  if (end === -1) return html;
  return html.slice(0, start) + mainHtml + html.slice(end + '</main>'.length);
}

// DELETE-ALL-BLOG (2026-12-02): every path under /blog/ in any locale is
// gone (EN /blog/... + /<locale>/blog/... for the 16 non-EN locales).
// No legitimate /blog/ URL remains, so the pattern is exactly the
// removed set. Checked AFTER the KNOWN_ROUTES passthrough (blog URLs are
// no longer known routes) and BEFORE the 404 block.
const NON_EN_LOCALES = [
  'es',
  'pt',
  'de',
  'fr',
  'ja',
  'id',
  'it',
  'ru',
  'ko',
  'zh',
  'ar',
  'hi',
  'tr',
  'vi',
  'bn',
  'ur',
];

function isRemovedBlogPath(pathname: string): boolean {
  if (pathname === '/blog' || pathname === '/blog/') return true;
  if (pathname.startsWith('/blog/')) return true;
  for (const locale of NON_EN_LOCALES) {
    if (pathname === `/${locale}/blog` || pathname === `/${locale}/blog/`) return true;
    if (pathname.startsWith(`/${locale}/blog/`)) return true;
  }
  return false;
}

export async function onRequest(context: MiddlewareContext): Promise<Response> {
  const { request } = context;
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return context.next();

  const url = new URL(request.url);
  const pathname = url.pathname;

  // Verification files: serve exact bytes directly (see note above).
  const verification = VERIFICATION_FILES[pathname];
  if (verification !== undefined) {
    return new Response(verification, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=UTF-8' },
    });
  }

  if (PASSTHROUGH_EXACT.has(pathname)) return context.next();

  // L-14: /og/* — real images pass through, guessed paths 404. Pages
  // serves the SPA fallback (text/html) for a missing /og/* file, so
  // check what context.next() actually returned: image/* means the
  // file exists, text/html means the fallback fired and the file does
  // not exist. No hardcoded file list — existence is decided by the
  // response content-type. /og-image.jpg (root) is unaffected: it is
  // in PASSTHROUGH_EXACT above and its path does not start with /og/.
  if (pathname.startsWith('/og/')) {
    const res = await context.next();
    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('text/html')) {
      return new Response('Not Found', {
        status: 404,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
        },
      });
    }
    return res;
  }

  if (PASSTHROUGH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return context.next();
  }
  if (hasFileExtension(pathname)) return context.next();

  const legacy = LEGACY_REDIRECTS[pathname];
  if (legacy) return redirectTo(url, legacy);

  // Known route without trailing slash -> 301 to the slash version.
  // Runs BEFORE the KNOWN_ROUTES passthrough below, which would
  // otherwise swallow slash-less known routes.
  if (
    pathname !== '/' &&
    !pathname.endsWith('/') &&
    KNOWN_ROUTES.has(`${pathname}/`)
  ) {
    return redirectTo(url, `${pathname}/`);
  }

  if (KNOWN_ROUTES.has(pathname)) return context.next();

  // Removed blog URL: serve the SPA shell with a real 410 Gone status
  // (same approach as the 404 below — dedicated Gone head + static Gone
  // body, no-store, drop the shell's stale content-length). The
  // client-side router has no blog routes, so the shell's NotFound page
  // would otherwise render under a 410; the rewritten head + static
  // Gone body carry the correct Gone message for crawlers even before
  // React mounts. If the <main> swap misses (stale shell), fall back to
  // the H1-only rewrite.
  if (isRemovedBlogPath(pathname)) {
    const goneRes = await context.next();
    const goneHeaders = new Headers(goneRes.headers);
    goneHeaders.set('cache-control', 'no-store');
    goneHeaders.delete('content-length');
    const goneShell = await goneRes.text();
    const goneHead = rewrite410Head(goneShell);
    const goneSwapped = replaceMainBody(goneHead, notFoundMain(true));
    return new Response(goneSwapped === goneHead ? replaceHomeHeroH1(goneHead, GONE_H1) : goneSwapped, {
      status: 410,
      headers: goneHeaders,
    });
  }

  // Unknown path: serve the SPA shell with a real 404 status (and don't
  // let edge caches keep the 404 around). The shell's <head> is rewritten
  // to a dedicated 404 head (M-1) so crawlers never see the home page's
  // SEO tags on a 404 URL; the functional head tags stay verbatim so the
  // client-side 404 page still renders. Option B: the whole <main> is
  // swapped for a static 404 body (notFoundMain) so the 404 page carries
  // no home content at all. The rewritten body differs in length, so drop
  // the shell's stale content-length header. If the <main> swap misses
  // (stale shell), fall back to the H1-only rewrite (O-2).
  const res = await context.next();
  const headers = new Headers(res.headers);
  headers.set('cache-control', 'no-store');
  headers.delete('content-length');
  const shell = await res.text();
  const head404 = rewrite404Head(shell);
  const swapped404 = replaceMainBody(head404, notFoundMain(false));
  return new Response(swapped404 === head404 ? replaceHomeHeroH1(head404, NOT_FOUND_H1) : swapped404, { status: 404, headers });
}
