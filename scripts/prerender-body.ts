// scripts/prerender-body.ts
//
// Audit Fix H-1 (re-audit 2026-11-15): prerendering was head-only — every
// dist/<route>/index.html had the correct <title>/meta/canonical/hreflang/
// JSON-LD but a body of just `<div id="root"></div>` (0 words, no H1), so
// non-JS crawlers saw all 1,111 URLs as empty pages and LCP waited for the
// full JS chain.
//
// This module renders a STATIC body for every route from the same source
// data the React pages render from (locale files + registries), and
// scripts/prerender-meta.ts injects it inside <div id="root"> at build
// time. No browser is involved, so it runs on Cloudflare Pages builds.
//
// React mount behaviour (verified locally, see audit-2026-11-15/
// h1-prerender-body.md): src/main.tsx uses createRoot().render(), which
// REPLACES the root container's existing children on mount — the static
// body is visible pre-JS (crawlers + first paint) and is gone once the
// app boots, with no duplicate H1/content. The static markup therefore
// mirrors the React page's headings and text but carries NO interactive
// behaviour (no tool workspace, no form, no accordion JS); the workspace
// slot carries the same "loading workspace" text the Suspense fallback
// shows, so the pre/post-mount paint is continuous.
//
// SSR-FLASH FIX (Option B, 2026-12-05 — see
// ~/workspace/utilityflow/ssr-flash-audit-2026-12-05/report.md): the old
// static body was a simplified <main> ONLY — no header, footer, search,
// icons or dark-mode styles — while React renders the full SiteLayout
// chrome around <main>. On a slow connection the simplified design was
// visible for seconds before createRoot() replaced it. This file now
// renders the FULL page shell (skip link + header + main + footer) with
// the same classes React uses, so the static first paint is visually
// identical to the hydrated page and the mount swap is invisible.
// - Every string comes from the locale data / registries — never invented.
// - Escape every interpolated string (escapeText in text, escapeAttr in
//   attributes/hrefs). Locale strings are plain text, never HTML.
// - Heading order mirrors the React page: exactly one <h1> per page,
//   sections <h2>, genuine items <h3> (FAQ questions, Why items, how-to
//   steps, examples, About principles). Card names (tool cards, category
//   cards) are link labels, not headings — L-4 (2026-12-05) renders them
//   as <p> with identical visual classes, in both this file and React.
// - Interactive controls render in their DEFAULT closed state (mobile
//   menu closed, search closed, language menu closed, first FAQ answer
//   open only) to match React's initial state exactly.
// - Dark mode: every static class string carries the same `dark:`
//   variants React uses (the inline theme script in index.html sets
//   `.dark` on <html> before paint, so the static shell follows it).
//   Classes that React leaves without `dark:` variants (slate/indigo
//   utilities) are re-themed by the html.dark remaps in src/index.css.
// - Icons are inlined from scripts/static-icons.ts (generated from the
//   installed lucide-react package — same SVGs React renders).
// - When a React page's content changes, update the matching builder here.
//   The regression guard (scripts/check-static-shell.mjs) compares the
//   static HTML against the hydrated DOM and fails on drift.

import { SITE_CONFIG, buildCanonicalUrl } from '../src/config/site';
import { workbenchFallbackMinH } from '../src/config/workbenchFallback';
import {
  categoryHref,
  getLocaleInfo,
  localeTag,
  localizeStaticPath,
  toolHref,
} from '../src/locales/config';
import type { LocaleCode } from '../src/locales/config';
import {
  getLocalizedCategories,
  getLocalizedCategory,
  getLocalizedTool,
  getLocalizedTools,
  getToolById,
} from '../src/locales/tools';
import type { FullLocaleData, LocaleData } from '../src/locales/types';
import { formatString } from '../src/locales/ui';
import type { UiStrings } from '../src/locales/ui';
import { getAllTools, getRelatedTools } from '../src/registry/toolsRegistry';
import type { ToolCategory, ToolDefinition } from '../src/types/tool';
import { buildToolNameEntries, linkifyToolNames } from '../src/utils/linkifyToolNames';
import { PASTEL_PALETTES, pastelForKey } from '../src/components/tool/pastel';
import { staticIcon } from './static-icons';

// ---------------------------------------------------------------------------
// Escaping (same rules as prerender-meta.ts).
// ---------------------------------------------------------------------------

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---------------------------------------------------------------------------
// Icons + logo (mirrors the inline SVGs React renders).
// ---------------------------------------------------------------------------

/** The 4-square brand mark (Header.tsx / Footer.tsx, 24px in the header). */
function logoSvg(size: number): string {
  return (
    `<svg width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" aria-hidden="true" class="shrink-0">` +
    `<rect width="32" height="32" rx="7" fill="#0E8A66" />` +
    `<rect x="7" y="7" width="8" height="8" rx="1.5" fill="#FFFFFF" />` +
    `<rect x="17" y="7" width="8" height="8" rx="1.5" fill="#FFFFFF" />` +
    `<rect x="7" y="17" width="8" height="8" rx="1.5" fill="#FFFFFF" />` +
    `<rect x="17" y="17" width="8" height="8" rx="1.5" fill="#FFFFFF" />` +
    `</svg>`
  );
}

/** CategoryIcon name (PascalCase, from the registry) -> static-icons key. */
const CATEGORY_ICON_KEY: Record<string, string> = {
  FileText: 'file-text',
  Code2: 'code-2',
  Calculator: 'calculator',
  Share2: 'share-2',
  FileSpreadsheet: 'file-spreadsheet',
  SearchCheck: 'search-check',
  Image: 'image',
};

function categoryIconSvg(iconName: string, className: string): string {
  return staticIcon(CATEGORY_ICON_KEY[iconName] ?? 'file-text', className);
}

// ---------------------------------------------------------------------------
// Shared fragments.
// ---------------------------------------------------------------------------

const H1 = 'text-3xl sm:text-4xl font-bold tracking-tight text-slate-900';
const H2 = 'text-2xl font-bold text-slate-900 mb-4';
const H2_SM = 'text-xl font-bold text-slate-900 mb-4';
const BODY_P = 'mt-3 text-base sm:text-lg leading-relaxed text-slate-600';
const LINK = 'font-semibold text-indigo-600 hover:underline';

/**
 * Search bar mirroring src/components/tool/ToolSearchBar.tsx (initial
 * state: empty query, unfocused, no dropdown, no clear button).
 * `variant` — 'hero' for the homepage hero, 'default' for the header and
 * the 404 page. The placeholder defaults to t.search.placeholder; the
 * header passes t.nav.searchPlaceholder.
 */
function searchBar(
  t: UiStrings,
  variant: 'hero' | 'default',
  placeholder?: string
): string {
  const isHero = variant === 'hero';
  const inputClass = isHero
    ? 'w-full rounded-2xl border border-[#E5E5EA] bg-white py-4 ps-12 pe-32 text-base text-[#1D1D1F] placeholder:text-[#64748B] shadow-sm transition-colors focus:border-[#0E8A66] focus:outline-none focus:ring-2 focus:ring-[#0E8A66]/20 no-native-clear'
    : 'w-full rounded-xl border border-[#E5E5EA] bg-white py-3.5 ps-12 pe-28 text-sm sm:text-base text-[#1D1D1F] placeholder:text-[#64748B] shadow-sm transition-colors focus:border-[#0E8A66] focus:outline-none focus:ring-2 focus:ring-[#0E8A66]/20 no-native-clear';
  const submitClass = isHero
    ? 'absolute end-2 rounded-xl bg-[#0B7A59] px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#0B7557] sm:px-5 whitespace-nowrap shrink-0 cursor-pointer'
    : 'absolute end-2 rounded-lg bg-[#0B7A59] px-3.5 py-2 text-xs sm:text-sm font-semibold text-white transition-colors hover:bg-[#0B7557] whitespace-nowrap shrink-0 cursor-pointer';
  return (
    `<div class="relative w-full max-w-2xl">` +
    `<form role="search" aria-label="${escapeAttr(t.search.ariaLabel)}">` +
    `<div class="relative flex items-center">` +
    staticIcon('search', 'pointer-events-none absolute start-4 w-5 h-5 text-[#64748B]') +
    `<input type="search" placeholder="${escapeAttr(placeholder ?? t.search.placeholder)}" aria-label="${escapeAttr(t.search.ariaLabel)}" class="${inputClass}" />` +
    `<button type="submit" class="${submitClass}">${escapeText(t.common.search)}</button>` +
    `</div></form></div>`
  );
}

/**
 * Site header mirroring src/components/layout/Header.tsx in its DEFAULT
 * state (mobile menu closed, search closed, language menu closed — the
 * same state React renders on first mount).
 * `active` — which nav item is current on this page ('tools' | 'about' |
 * 'contact' | null); the active item gets the green text + aria-current.
 */
function renderHeader(
  t: UiStrings,
  locale: LocaleCode,
  active: 'tools' | 'about' | 'contact' | null
): string {
  const homePrefix = getLocaleInfo(locale).pathPrefix;
  const navBase =
    'text-sm font-medium whitespace-nowrap shrink-0 transition-colors duration-150 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E8A66] rounded-sm';
  const navInactive =
    'text-[#6E6E73] hover:text-[#1D1D1F] dark:text-[#CBD5E1] dark:hover:text-[#F1F5F9]';
  const navActive = 'text-[#0B7A59] dark:text-[#34D399]';
  const navItem = (
    label: string,
    href: string,
    key: 'tools' | 'about' | 'contact' | 'categories'
  ): string => {
    const isActive = active !== null && key === active;
    return (
      `<a href="${escapeAttr(href)}"${isActive ? ' aria-current="page"' : ''} class="${navBase} ${isActive ? navActive : navInactive}">${escapeText(label)}</a>`
    );
  };
  return (
    `<header class="sticky top-0 z-40 border-b border-[#E5E5EA] bg-[#FFFFFF]/90 backdrop-blur-md dark:border-[#243247] dark:bg-[#0C1322]/90">` +
    `<div class="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 max-[379px]:gap-2 sm:gap-8 px-4 max-[379px]:px-2 sm:px-6 lg:px-8">` +
    `<a href="${escapeAttr(localizeStaticPath('/', locale))}" class="inline-flex items-center gap-2.5 text-lg max-[379px]:text-base font-bold tracking-tight text-[#1D1D1F] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E8A66] rounded-md dark:text-[#F1F5F9]">` +
    logoSvg(24) +
    `<span>${escapeText(SITE_CONFIG.name)}</span></a>` +
    `<nav aria-label="Primary" class="hidden lg:flex min-w-0 items-center gap-6 lg:gap-7">` +
    navItem(t.nav.tools, localizeStaticPath('/tools/', locale), 'tools') +
    navItem(t.nav.categories, `${homePrefix}/#categories`, 'categories') +
    navItem(t.nav.about, localizeStaticPath('/about/', locale), 'about') +
    navItem(t.nav.contact, localizeStaticPath('/contact/', locale), 'contact') +
    `</nav>` +
    `<div class="hidden xl:block min-w-0 flex-1 max-w-xs">${searchBar(t, 'default', t.nav.searchPlaceholder)}</div>` +
    `<div class="flex items-center gap-2 max-[379px]:gap-1.5 sm:gap-3 shrink-0">` +
    `<button type="button" aria-expanded="false" aria-label="${escapeAttr(t.nav.searchTools)}" class="inline-flex xl:hidden items-center justify-center rounded-lg border border-[#E5E5EA] p-2 text-[#6E6E73] hover:bg-[#F5F5F7] hover:text-[#1D1D1F] min-h-[40px] min-w-[40px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E8A66] cursor-pointer dark:border-[#243247] dark:text-[#CBD5E1] dark:hover:bg-[#131D31] dark:hover:text-[#F1F5F9]">` +
    staticIcon('search', 'w-5 h-5') +
    `</button>` +
    // Language switcher (closed): globe + current locale code + chevron.
    `<div class="relative shrink-0"><button type="button" aria-expanded="false" aria-haspopup="menu" aria-label="${escapeAttr(`${getLocaleInfo(locale).code.toUpperCase()} — ${t.nav.chooseLanguage}`)}" class="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 max-[379px]:px-2 py-2 min-h-[40px] text-sm font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 cursor-pointer">` +
    staticIcon('globe', 'w-4 h-4 text-slate-500') +
    `<span class="hidden sm:inline">${escapeText(getLocaleInfo(locale).code.toUpperCase())}</span>` +
    staticIcon('chevron-down', 'w-3.5 h-3.5 max-[379px]:hidden transition-transform') +
    `</button></div>` +
    // Theme toggle (closed, light/system default — the Sun icon; a
    // dark-mode user sees the Moon icon after mount, a documented
    // one-icon swap, see the file header).
    `<div class="relative"><button type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Change theme" class="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E5EA] bg-[#FFFFFF] px-2.5 max-[379px]:px-2 sm:px-3 py-2 text-xs sm:text-sm font-medium text-[#6E6E73] hover:bg-[#F5F5F7] hover:text-[#1D1D1F] transition-colors min-h-[40px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E8A66] cursor-pointer dark:border-[#243247] dark:bg-[#131D31] dark:text-[#CBD5E1] dark:hover:bg-[#0C1322] dark:hover:text-[#F1F5F9]">` +
    staticIcon('sun', 'w-4 h-4 shrink-0 text-[#0E8A66]') +
    staticIcon('chevron-down', 'w-3.5 h-3.5 max-[379px]:hidden text-[#64748B] transition-transform duration-150 dark:text-[#CBD5E1]') +
    `</button></div>` +
    `<a href="${escapeAttr(localizeStaticPath('/tools/', locale))}" class="hidden xl:inline-flex items-center justify-center rounded-full bg-[#0B7A59] px-4 py-2 text-sm font-semibold text-white transition-colors duration-150 hover:bg-[#0B7557] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E8A66] focus-visible:ring-offset-2">${escapeText(t.nav.allTools)}</a>` +
    `<button type="button" aria-expanded="false" aria-controls="mobile-navigation" aria-label="${escapeAttr(t.nav.openMenu)}" class="inline-flex lg:hidden items-center justify-center rounded-lg border border-[#E5E5EA] p-2 text-[#6E6E73] hover:bg-[#F5F5F7] hover:text-[#1D1D1F] min-h-[40px] min-w-[40px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E8A66] cursor-pointer dark:border-[#243247] dark:text-[#CBD5E1] dark:hover:bg-[#131D31] dark:hover:text-[#F1F5F9]">` +
    staticIcon('menu', 'w-5 h-5') +
    `</button>` +
    `</div></div></header>`
  );
}

/** Site footer mirroring src/components/layout/Footer.tsx. */
function renderFooter(
  t: UiStrings,
  locale: LocaleCode,
  data: FullLocaleData
): string {
  const categories = getLocalizedCategories(locale, data);
  const year = new Date().getFullYear();
  const footerLink =
    'hover:text-[#0B7A59] transition-colors underline-offset-4 hover:underline dark:hover:text-[#34D399]';
  const footerH2 =
    'text-sm font-semibold text-[#1D1D1F] mb-3 dark:text-[#F1F5F9]';
  const deployedNote = t.footer.deployedNote
    .split(/(Bilal|Shaheen)/g)
    .map((part) =>
      part === 'Bilal' || part === 'Shaheen'
        ? `<span class="font-script text-base pe-1">${escapeText(part)}</span>`
        : escapeText(part)
    )
    .join('');
  const categoryLinks = categories
    .slice(0, 6)
    .map(
      (category) =>
        `<li><a href="${escapeAttr(categoryHref(category.id, locale))}" class="${footerLink}">${escapeText(category.name)}</a></li>`
    )
    .join('');
  return (
    `<footer class="border-t border-[#E5E5EA] bg-[#FFFFFF] text-[#6E6E73] dark:border-[#243247] dark:bg-[#131D31] dark:text-[#CBD5E1]">` +
    `<div class="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8 lg:py-16">` +
    `<div class="grid grid-cols-1 gap-10 md:grid-cols-2 lg:grid-cols-4">` +
    `<div class="space-y-3">` +
    `<a href="${escapeAttr(localizeStaticPath('/', locale))}" class="inline-flex items-center gap-2.5 text-lg font-bold tracking-tight text-[#1D1D1F] dark:text-[#F1F5F9]">` +
    logoSvg(22) +
    `<span>${escapeText(SITE_CONFIG.name)}</span></a>` +
    `<p class="text-sm leading-relaxed text-[#6E6E73] max-w-sm dark:text-[#CBD5E1]">${escapeText(t.footer.tagline)}</p>` +
    `<p class="text-xs text-[#64748B] dark:text-[#CBD5E1]">${escapeText(t.nav.contact)}: <a href="mailto:${escapeAttr(SITE_CONFIG.contactEmail)}" class="text-[#1D1D1F] hover:text-[#0B7A59] underline-offset-4 hover:underline dark:text-[#F1F5F9] dark:hover:text-[#34D399]">${escapeText(SITE_CONFIG.contactEmail)}</a></p>` +
    `</div>` +
    `<div><h2 class="${footerH2}">${escapeText(t.footer.categories)}</h2><ul class="space-y-2 text-sm">${categoryLinks}</ul></div>` +
    `<div><h2 class="${footerH2}">${escapeText(t.footer.explore)}</h2><ul class="space-y-2 text-sm">` +
    `<li><a href="${escapeAttr(localizeStaticPath('/tools/', locale))}" class="${footerLink}">${escapeText(t.footer.allToolsDirectory)}</a></li>` +
    `<li><a href="${escapeAttr(localizeStaticPath('/about/', locale))}" class="${footerLink}">${escapeText(t.footer.aboutUs)}</a></li>` +
    `<li><a href="${escapeAttr(localizeStaticPath('/contact/', locale))}" class="${footerLink}">${escapeText(t.footer.contact)}</a></li>` +
    `</ul></div>` +
    `<div><h2 class="${footerH2}">${escapeText(t.footer.trustLegal)}</h2><ul class="space-y-2 text-sm">` +
    `<li><a href="${escapeAttr(localizeStaticPath('/privacy-policy/', locale))}" class="${footerLink}">${escapeText(t.footer.privacyPolicy)}</a></li>` +
    `<li><a href="${escapeAttr(localizeStaticPath('/terms-of-service/', locale))}" class="${footerLink}">${escapeText(t.footer.termsOfService)}</a></li>` +
    `<li><button type="button" class="${footerLink}">${escapeText(t.consent.cookieSettings)}</button></li>` +
    `<li><a href="/sitemap.xml" class="${footerLink}">${escapeText(t.footer.xmlSitemap)}</a></li>` +
    `</ul></div>` +
    `</div>` +
    `<div class="mt-10 border-t border-[#E5E5EA] pt-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-[#64748B] dark:border-[#243247] dark:text-[#CBD5E1]">` +
    `<p>© ${year} ${escapeText(SITE_CONFIG.name)}. ${escapeText(t.footer.rightsReserved)}</p>` +
    `<p>${deployedNote}</p>` +
    `</div></div></footer>`
  );
}

/**
 * Open a page body: SiteLayout root + skip link + header + <main>.
 * Mirrors src/components/layout/SiteLayout.tsx — the static <main> is
 * `flex-1` (children carry their own containers), NOT the old
 * max-w-6xl wrapper.
 */
function openPage(
  t: UiStrings,
  locale: LocaleCode,
  active: 'tools' | 'about' | 'contact' | null
): string {
  return (
    `<div class="min-h-screen flex flex-col bg-[var(--bg-canvas)] text-slate-900">` +
    `<a href="#main-content" class="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:start-3 focus:z-50 focus:rounded-lg focus:bg-[#0B7A59] focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white">${escapeText(t.nav.skipToContent)}</a>` +
    renderHeader(t, locale, active) +
    `<main id="main-content" data-prerendered-body="true" class="flex-1">`
  );
}

/** Close a page body: </main> + footer + root </div>. */
function closePage(t: UiStrings, locale: LocaleCode, data: FullLocaleData): string {
  return `</main>${renderFooter(t, locale, data)}</div>`;
}

/** Breadcrumb trail mirroring src/components/common/Breadcrumbs.tsx. */
function breadcrumbs(
  items: Array<{ label: string; href?: string }>,
  locale: LocaleCode
): string {
  const lis = items
    .map((item, i) => {
      const isLast = i === items.length - 1;
      const chevron =
        i > 0
          ? staticIcon('chevron-right', 'w-3.5 h-3.5 text-[#64748B] shrink-0 dark:text-[#CBD5E1] rtl:rotate-180')
          : '';
      const inner =
        item.href && !isLast
          ? `<a href="${escapeAttr(item.href)}" class="hover:text-[#0B7A59] transition-colors underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E8A66] rounded-sm dark:hover:text-[#34D399]">${escapeText(item.label)}</a>`
          : `<span${isLast ? ' class="text-[#1D1D1F] font-medium dark:text-[#F1F5F9]" aria-current="page"' : ''}>${escapeText(item.label)}</span>`;
      return `<li class="inline-flex items-center gap-1.5">${chevron}${inner}</li>`;
    })
    .join('');
  return `<nav aria-label="Breadcrumb" class="text-sm text-[#6E6E73] dark:text-[#CBD5E1] mb-6"><ol class="flex flex-wrap items-center gap-1.5">${lis}</ol></nav>`;
}

/** One tool card mirroring src/components/tool/ToolCard.tsx exactly:
 * whole-card link, border, icon tile (CategoryIcon SVG in bg-[#E7F3EE]),
 * name as <p> (L-4 — a link label, not a heading), line-clamp-2
 * description, "Open tool →" row. */
function toolCard(
  tool: ToolDefinition,
  locale: LocaleCode,
  t: UiStrings,
  data: FullLocaleData
): string {
  const category = getLocalizedCategory(tool.categoryId, locale, data);
  return (
    `<a href="${escapeAttr(toolHref(tool.slug, locale))}" class="group flex flex-col justify-between rounded-2xl border border-[#E5E5EA] bg-white p-5 shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:border-[#BFE3D3] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E8A66] sm:p-6 dark:border-[#243247] dark:bg-[#131D31] dark:hover:border-[#34D399]">` +
    `<div>` +
    `<div class="flex h-12 w-12 items-center justify-center rounded-xl bg-[#E7F3EE] text-[#0E8A66] dark:bg-[rgba(16,185,129,.14)] dark:text-[#34D399]">` +
    categoryIconSvg(category ? category.iconName : 'FileText', 'w-6 h-6') +
    `</div>` +
    `<p class="mt-4 text-lg font-bold text-[#1D1D1F] dark:text-[#F1F5F9]">${escapeText(tool.name)}</p>` +
    `<p class="mt-1 text-sm leading-relaxed text-[#6E6E73] line-clamp-2 dark:text-[#CBD5E1]">${escapeText(tool.shortDescription)}</p>` +
    `</div>` +
    `<div class="mt-4 flex items-center gap-1.5 text-sm font-semibold text-[#0B7A59] dark:text-[#34D399]">` +
    `<span>${escapeText(t.common.openTool)}</span>` +
    staticIcon('arrow-right', 'w-4 h-4 transition-transform duration-150 group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5') +
    `</div></a>`
  );
}

function toolCards(
  tools: ToolDefinition[],
  locale: LocaleCode,
  t: UiStrings,
  data: FullLocaleData
): string {
  return (
    `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">` +
    tools.map((tool) => toolCard(tool, locale, t, data)).join('') +
    `</div>`
  );
}

/** FAQ accordion mirroring src/components/common/FAQAccordion.tsx initial
 * state: ONLY the first answer is open (defaultOpenIndex = 0); every other
 * item renders its question button + chevron with NO answer panel. The old
 * static list showed all answers, so the page was taller statically and
 * shrank on mount. `linkify` (tool/category pages) renders answers with
 * the same contextual internal links React renders.
 * Note: React's useId() trigger/panel ids are runtime-generated and cannot
 * be predicted statically — deterministic ids are used instead (visual
 * output is identical; the guard allowlists id differences). */
function faqList(
  items: Array<{ question: string; answer: string }>,
  linkify?: (text: string) => string
): string {
  return (
    `<div class="space-y-2.5">` +
    items
      .map((faq, index) => {
        const isOpen = index === 0;
        const answer = linkify ? linkify(faq.answer) : escapeText(faq.answer);
        return (
          `<div class="rounded-2xl border border-[#E5E5EA] bg-white px-4 transition-all dark:border-[#243247] dark:bg-[#131D31] shadow-sm${isOpen ? '' : ' hover:border-[#BFE3D3] dark:hover:border-[#34D399]'}">` +
          `<h3><button id="faq-trigger-${index}" type="button" aria-expanded="${isOpen ? 'true' : 'false'}" aria-controls="faq-panel-${index}" class="flex w-full items-center justify-between gap-4 py-4 text-start text-base font-semibold text-[#1D1D1F] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E8A66] rounded-xl cursor-pointer dark:text-[#F1F5F9]">` +
          `<span>${escapeText(faq.question)}</span>` +
          staticIcon(
            'chevron-down',
            `w-4 h-4 shrink-0 transition-transform duration-150 ${isOpen ? 'rotate-180 text-[#0E8A66] dark:text-[#34D399]' : 'text-[#64748B]'}`
          ) +
          `</button></h3>` +
          (isOpen
            ? `<div id="faq-panel-${index}" role="region" aria-labelledby="faq-trigger-${index}" class="pb-5 pe-8 text-sm sm:text-base leading-relaxed break-words text-[#6E6E73] dark:text-[#CBD5E1]">${answer}</div>`
            : '') +
          `</div>`
        );
      })
      .join('') +
    `</div>`
  );
}

// ---------------------------------------------------------------------------
// Tool pages — 87 tools x 17 locales (mirrors ToolPageLayout.tsx).
// `tool` must already be localized for `locale`.
// ---------------------------------------------------------------------------

export function renderToolBody(
  tool: ToolDefinition,
  t: UiStrings,
  locale: LocaleCode,
  data: FullLocaleData
): string {
  const category = getLocalizedCategory(tool.categoryId, locale, data);
  const howToTitle = formatString(t.toolPage.howToUse, { name: tool.name });
  const modeLabel = tool.requiresExternalApi
    ? t.toolPage.externalApi
    : t.toolPage.runsLocally;
  const related = getRelatedTools(tool, 4).map((item) =>
    getLocalizedTool(item, locale, data)
  );
  // M-5: contextual internal links in guide prose — same linkifier the
  // React page uses (src/utils/linkifyToolNames.ts), so the static HTML
  // crawlers see matches the post-mount React render exactly. The map is
  // built from the localized light records for this locale; the current
  // tool is excluded inside the linkifier (a tool never links to itself).
  // JSON-LD (scripts/prerender-meta.ts) keeps using the raw strings.
  const toolNameEntries = buildToolNameEntries(getLocalizedTools(locale, data), locale);
  const linkifyGuideText = (text: string): string =>
    linkifyToolNames(text, toolNameEntries, { excludeToolId: tool.id });
  const palette = pastelForKey(tool.id);
  const useCasesPalette = pastelForKey(`usecases:${tool.id}`);
  const parts: string[] = [];
  parts.push(openPage(t, locale, null));
  parts.push('<article class="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10 lg:px-8">');
  parts.push(
    breadcrumbs(
      [
        { label: t.footer.home, href: localizeStaticPath('/', locale) },
        ...(category
          ? [{ label: category.name, href: categoryHref(category.id, locale) }]
          : []),
        { label: tool.name },
      ],
      locale
    )
  );
  parts.push('<header class="max-w-3xl mb-8">');
  parts.push(
    `<div class="flex flex-wrap items-center gap-2 text-xs text-slate-600 mb-3">` +
      `<span class="rounded-full px-2.5 py-0.5 font-semibold ${palette.soft}">${category ? escapeText(category.name) : 'Utility'}</span>` +
      `<span aria-hidden="true">·</span>` +
      `<span>${escapeText(modeLabel)}</span></div>`
  );
  parts.push(`<h1 class="${H1} text-balance">${escapeText(tool.name)}</h1>`);
  parts.push(`<p class="${BODY_P}">${escapeText(tool.intro)}</p>`);
  // L-12: author byline + last-updated line (E-E-A-T).
  parts.push(
    `<p class="mt-3 text-xs text-slate-600">${escapeText(t.toolPage.bylineAuthor)} · ${escapeText(t.toolPage.lastUpdated)}</p>`
  );
  if (tool.requiresExternalApi && tool.apiNotice) {
    parts.push(
      `<div class="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">` +
        staticIcon('info', 'w-4 h-4 text-amber-700 shrink-0 mt-0.5') +
        `<p>${escapeText(tool.apiNotice)}</p></div>`
    );
  }
  parts.push('</header>');

  // Workspace slot: same "loading workspace" text the Suspense fallback
  // shows, in a min-height box so the pre/post-mount paint does not jump.
  // Audit D H-1 (2026-12-04): the reserve MUST be the shared per-tool
  // value from src/config/workbenchFallback.ts — the old hardcoded
  // min-h-[480px] (512px section) disagreed with the client fallback
  // (152px section under the old content-box arithmetic) by 360px, so
  // hydration itself jumped the guide into the viewport and set up the
  // 0.124 CLS on short-workbench tools. Same classes, same value, same
  // height as the client fallback and the settled tool.
  parts.push(
    `<section aria-label="${escapeAttr(tool.name)} workspace" class="rounded-2xl ${palette.card} p-4 sm:p-6 shadow-sm">` +
      `<div class="p-12 text-center text-sm text-slate-500 ${workbenchFallbackMinH(tool.id)} flex items-center justify-center">` +
      `${escapeText(formatString(t.toolPage.loadingWorkspace, { name: tool.name }))}` +
      `</div></section>`
  );

  // Structured guide: 12-col grid (col-span-8 guide + col-span-4 sidebar),
  // mirroring ToolPageLayout.tsx. The old static layout was a single
  // column with benefits/useCases as full-width sections — a different
  // page from the React render.
  parts.push('<div class="mt-12 grid grid-cols-1 lg:grid-cols-12 gap-10">');
  parts.push('<div class="lg:col-span-8 space-y-12">');
  if ((tool.instructions ?? []).length > 0) {
    parts.push('<section aria-labelledby="how-to-use-heading">');
    parts.push(`<h2 id="how-to-use-heading" class="${H2}">${escapeText(howToTitle)}</h2>`);
    parts.push('<ol class="space-y-4">');
    for (const [index, step] of (tool.instructions ?? []).entries()) {
      const stepPalette = PASTEL_PALETTES[index % PASTEL_PALETTES.length];
      parts.push(
        `<li class="flex gap-4 rounded-2xl ${stepPalette.card} p-4 shadow-sm">` +
          `<span class="font-mono text-sm font-semibold tabular-nums shrink-0 mt-0.5 ${stepPalette.link}">${String(index + 1).padStart(2, '0')}.</span>` +
          `<div><h3 class="text-base font-semibold text-slate-900">${escapeText(step.title)}</h3>` +
          `<p class="mt-1 text-sm leading-relaxed text-slate-600">${linkifyGuideText(step.description)}</p></div></li>`
      );
    }
    parts.push('</ol></section>');
  }
  // Phase 18: How It Works — EN-only heading (fields exist only in the EN
  // detail modules; other locales render nothing until they add them).
  if ((tool.howItWorks ?? []).length > 0) {
    parts.push('<section aria-labelledby="how-it-works-heading">');
    parts.push(`<h2 id="how-it-works-heading" class="${H2}">How It Works</h2>`);
    parts.push('<div class="space-y-3">');
    for (const paragraph of tool.howItWorks ?? []) {
      parts.push(`<p class="text-sm leading-relaxed text-slate-600 break-words">${linkifyGuideText(paragraph)}</p>`);
    }
    parts.push('</div></section>');
  }
  if ((tool.examples ?? []).length > 0) {
    parts.push('<section aria-labelledby="examples-heading">');
    parts.push(`<h2 id="examples-heading" class="${H2}">${escapeText(t.toolPage.practicalExamples)}</h2>`);
    parts.push('<div class="space-y-4">');
    for (const [index, example] of (tool.examples ?? []).entries()) {
      const examplePalette = PASTEL_PALETTES[index % PASTEL_PALETTES.length];
      parts.push(`<div class="rounded-2xl ${examplePalette.card} p-5 space-y-3 shadow-sm">`);
      parts.push(`<h3 class="text-base font-semibold text-slate-900">${escapeText(example.title)}</h3>`);
      parts.push('<div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono">');
      parts.push(
        `<div class="rounded-xl bg-slate-50 border border-slate-200 p-3">` +
          `<div class="font-sans font-semibold mb-1 ${examplePalette.link}">${escapeText(t.toolPage.input)}</div>` +
          `<pre class="whitespace-pre-wrap break-words text-slate-800">${escapeText(example.input)}</pre></div>`
      );
      parts.push(
        `<div class="rounded-xl bg-slate-50 border border-slate-200 p-3">` +
          `<div class="font-sans font-semibold mb-1 ${examplePalette.link}">${escapeText(t.toolPage.output)}</div>` +
          `<pre class="whitespace-pre-wrap break-words text-slate-800">${escapeText(example.output)}</pre></div>`
      );
      parts.push('</div>');
      if (example.explanation) {
        parts.push(`<p class="text-sm text-slate-600">${linkifyGuideText(example.explanation)}</p>`);
      }
      parts.push('</div>');
    }
    parts.push('</div></section>');
  }
  // Phase 18: Supported Formats — EN-only heading, see above.
  if ((tool.supportedFormats ?? []).length > 0) {
    parts.push('<section aria-labelledby="supported-formats-heading">');
    parts.push(`<h2 id="supported-formats-heading" class="${H2}">Supported Formats</h2>`);
    parts.push('<ul class="flex flex-wrap gap-2">');
    for (const format of tool.supportedFormats ?? []) {
      parts.push(
        `<li class="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">${escapeText(format)}</li>`
      );
    }
    parts.push('</ul></section>');
  }
  // Phase 18: Accuracy & Limitations — EN-only heading, see above.
  if ((tool.limitations ?? []).length > 0) {
    parts.push('<section aria-labelledby="limitations-heading">');
    parts.push(`<h2 id="limitations-heading" class="${H2}">Accuracy &amp; Limitations</h2>`);
    parts.push('<ul class="space-y-2 text-sm text-slate-600 list-disc ps-4">');
    for (const limitation of tool.limitations ?? []) {
      parts.push(`<li>${linkifyGuideText(limitation)}</li>`);
    }
    parts.push('</ul></section>');
  }
  if ((tool.faqs ?? []).length > 0) {
    parts.push('<section aria-labelledby="tool-faq-heading">');
    parts.push(`<h2 id="tool-faq-heading" class="${H2}">${escapeText(t.toolPage.faqs)}</h2>`);
    parts.push(faqList(tool.faqs ?? [], linkifyGuideText));
    parts.push('</section>');
  }
  parts.push('</div>');

  parts.push('<aside class="lg:col-span-4 space-y-8">');
  if ((tool.benefits ?? []).length > 0) {
    parts.push(`<section class="rounded-2xl ${palette.card} p-5 shadow-sm">`);
    parts.push(`<h2 class="text-lg font-bold text-slate-900 mb-3">${escapeText(t.toolPage.keyBenefits)}</h2>`);
    parts.push('<ul class="space-y-2.5 text-sm text-slate-700">');
    for (const benefit of tool.benefits ?? []) {
      parts.push(
        `<li class="flex items-start gap-2.5">` +
          staticIcon('check', `w-4 h-4 shrink-0 mt-0.5 ${palette.link}`) +
          `<span>${linkifyGuideText(benefit)}</span></li>`
      );
    }
    parts.push('</ul></section>');
  }
  if ((tool.useCases ?? []).length > 0) {
    parts.push(`<section class="rounded-2xl ${useCasesPalette.card} p-5 shadow-sm">`);
    parts.push(`<h2 class="text-lg font-bold text-slate-900 mb-3">${escapeText(t.toolPage.commonUseCases)}</h2>`);
    parts.push('<ul class="space-y-2 text-sm text-slate-600 list-disc ps-4">');
    for (const useCase of tool.useCases ?? []) {
      parts.push(`<li>${linkifyGuideText(useCase)}</li>`);
    }
    parts.push('</ul></section>');
  }
  parts.push('</aside>');
  parts.push('</div>');

  // Related tools (mirrors RelatedTools.tsx).
  if (related.length > 0 || category) {
    parts.push('<div class="mt-12">');
    parts.push('<section aria-labelledby="related-tools-heading" class="pt-10 border-t border-[#E5E5EA] dark:border-[#243247]">');
    parts.push('<div class="flex flex-col sm:flex-row sm:items-end justify-between gap-3 mb-6"><div>');
    parts.push(`<h2 id="related-tools-heading" class="text-xl sm:text-2xl font-bold text-[#1D1D1F] dark:text-[#F1F5F9]">${escapeText(t.toolPage.relatedTitle)}</h2>`);
    parts.push(`<p class="mt-1 text-sm text-[#6E6E73] dark:text-[#CBD5E1]">${escapeText(t.toolPage.relatedDescription)}</p>`);
    parts.push('</div>');
    if (category) {
      parts.push(
        `<a href="${escapeAttr(categoryHref(category.id, locale))}" class="text-sm font-semibold text-[#0B7A59] hover:text-[#0B7557] underline-offset-4 hover:underline whitespace-nowrap shrink-0 dark:text-[#34D399] dark:hover:text-[#6EE7B7]">${escapeText(formatString(t.toolPage.browseAll, { name: category.name }))}</a>`
      );
    }
    parts.push('</div>');
    if (related.length > 0) {
      parts.push(toolCards(related, locale, t, data));
    } else if (category) {
      parts.push(
        `<div class="rounded-2xl border border-[#E5E5EA] bg-white p-5 text-sm text-[#6E6E73] shadow-sm dark:border-[#243247] dark:bg-[#131D31] dark:text-[#CBD5E1]">` +
          `${escapeText(t.toolPage.moreToolsIn)} ` +
          `<a href="${escapeAttr(categoryHref(category.id, locale))}" class="font-semibold text-[#0B7A59] hover:underline dark:text-[#34D399]">${escapeText(category.name)}</a> ` +
          `${escapeText(t.toolPage.willAppear)}</div>`
      );
    }
    parts.push('</section></div>');
  }
  parts.push('</article>');
  parts.push(closePage(t, locale, data));
  return parts.join('');
}

// ---------------------------------------------------------------------------
// Home page — mirrors HomePage.tsx exactly. Audit §2 (2026-12-05): the old
// static home was a DIFFERENT page (Metrics, Popular, Categories — React
// never renders them; hero search, pills, CTAs, How-It-Works all missing),
// so the mount swap was a full-page flash. Those sections are deleted here;
// the React sections (hero, directory, why, how-it-works, FAQ, trust)
// are rendered instead, with the same classes.
// ---------------------------------------------------------------------------

export function renderHomeBody(
  t: UiStrings,
  locale: LocaleCode,
  data: FullLocaleData
): string {
  const tools = getLocalizedTools(locale, data);
  const categories = getLocalizedCategories(locale, data);
  const heroLead =
    locale === 'ur' ? 'leading-[1.9]' : locale === 'bn' || locale === 'hi' ? 'leading-[1.35]' : 'leading-[1.08]';
  const parts: string[] = [];
  parts.push(openPage(t, locale, null));

  // Hero.
  parts.push('<section class="mx-auto max-w-6xl px-4 pt-14 pb-12 sm:px-6 sm:pt-20 lg:px-8">');
  parts.push('<div class="mx-auto max-w-3xl text-center">');
  parts.push(
    `<p class="mb-4 inline-flex items-center gap-2 rounded-full border border-[#D9EADF] bg-white px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wide text-[#0B7A59] shadow-sm dark:border-[#1E3A32] dark:bg-[#131D31] dark:text-[#34D399]">` +
      `<span class="h-1.5 w-1.5 shrink-0 rounded-full bg-[#0E8A66] dark:bg-[#34D399]" aria-hidden="true"></span>` +
      `<span>${escapeText(formatString(t.home.eyebrow, { count: tools.length }))}</span></p>`
  );
  parts.push(
    `<h1 class="text-4xl sm:text-6xl lg:text-7xl font-extrabold tracking-tight text-[#1D1D1F] dark:text-[#F1F5F9] text-balance ${heroLead}">` +
      `<span class="text-[#0E8A66] dark:text-[#34D399]">${escapeText(t.home.h1Lead)}</span>` +
      `${escapeText(t.home.h1Rest)}</h1>`
  );
  parts.push(`<p class="mx-auto mt-5 max-w-2xl text-base sm:text-lg leading-relaxed text-[#6E6E73] dark:text-[#CBD5E1] max-w-2xl text-balance">${escapeText(formatString(t.home.heroDescription, { count: tools.length }))}</p>`);
  parts.push(`<div class="mt-8 flex justify-center">${searchBar(t, 'hero')}</div>`);
  // Category filter pills (All + 7 categories by shortName; 'all' selected).
  parts.push('<div class="mt-5 flex flex-wrap items-center justify-center gap-2">');
  parts.push(
    `<button type="button" aria-pressed="true" class="rounded-full px-4 py-1.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer bg-[#0B7A59] text-white shadow-sm">${escapeText(t.home.directory.allCategories)}</button>`
  );
  for (const category of categories) {
    parts.push(
      `<button type="button" aria-pressed="false" class="rounded-full px-4 py-1.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer border border-[#E5E5EA] bg-white text-[#1D1D1F] shadow-sm hover:border-[#BFE3D3] hover:text-[#0B7A59] dark:border-[#243247] dark:bg-[#131D31] dark:text-[#F1F5F9] dark:hover:border-[#34D399] dark:hover:text-[#34D399]">${escapeText(category.shortName)}</button>`
    );
  }
  parts.push('</div>');
  // CTAs.
  parts.push('<div class="mt-8 flex flex-wrap items-center justify-center gap-3">');
  parts.push(
    `<a href="#directory" class="inline-flex items-center gap-2 rounded-full bg-[#0B7A59] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#0B7557] whitespace-nowrap shrink-0">` +
      `${escapeText(t.home.exploreCategories)}` +
      staticIcon('arrow-right', 'w-4 h-4 rtl:rotate-180') +
      `</a>`
  );
  parts.push(
    `<a href="${escapeAttr(localizeStaticPath('/tools/', locale))}" class="inline-flex items-center gap-2 rounded-full border border-[#D2D2D7] bg-white px-5 py-2.5 text-sm font-semibold text-[#1D1D1F] shadow-sm transition-colors hover:bg-[#F5F5F7] whitespace-nowrap shrink-0 dark:border-[#243247] dark:bg-[#131D31] dark:text-[#F1F5F9] dark:hover:bg-[#182239]">${escapeText(t.home.openDirectory)}</a>`
  );
  parts.push('</div></div></section>');

  // Directory section: full grid of all 87 tools.
  parts.push('<section id="directory" aria-labelledby="directory-heading" class="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:px-8">');
  parts.push('<div class="mb-8">');
  parts.push(`<h2 id="directory-heading" class="text-2xl sm:text-3xl font-bold tracking-tight text-[#1D1D1F] dark:text-[#F1F5F9]">${escapeText(t.home.directory.title)}</h2>`);
  parts.push(`<p class="mt-1.5 text-sm sm:text-base text-[#6E6E73] dark:text-[#CBD5E1]">${escapeText(t.home.directory.description)}</p>`);
  parts.push('</div>');
  parts.push('<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-10">');
  for (const tool of tools) {
    parts.push(toolCard(tool, locale, t, data));
  }
  parts.push('</div></section>');

  // Why section (mirrors HomePage.tsx — 4 features).
  parts.push('<section aria-labelledby="why-choose-heading" class="py-14 sm:py-16">');
  parts.push('<div class="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8"><div class="max-w-2xl mb-10">');
  parts.push(`<h2 id="why-choose-heading" class="text-2xl sm:text-3xl font-bold tracking-tight text-[#1D1D1F] dark:text-[#F1F5F9]">${escapeText(t.home.why.title)}</h2>`);
  parts.push(`<p class="mt-2 text-sm sm:text-base text-[#6E6E73] dark:text-[#CBD5E1]">${escapeText(t.home.why.description)}</p>`);
  parts.push('</div>');
  parts.push('<div class="grid grid-cols-1 sm:grid-cols-2 gap-6">');
  const whyIcons = ['lock', 'zap', 'layers', 'shield-check'];
  for (const [index, feature] of (t.home.why.items ?? []).entries()) {
    const palette = PASTEL_PALETTES[index % PASTEL_PALETTES.length];
    parts.push(`<div class="rounded-2xl ${palette.card} p-6 shadow-sm">`);
    parts.push(
      `<div class="flex items-center justify-between gap-4 mb-3">` +
        `<span class="font-mono text-sm font-semibold ${palette.link} tabular-nums">${String(index + 1).padStart(2, '0')}.</span>` +
        `<span class="flex h-10 w-10 items-center justify-center rounded-full ${palette.icon}">` +
        staticIcon(whyIcons[index] ?? 'lock', 'w-5 h-5') +
        `</span></div>`
    );
    parts.push(`<h3 class="text-lg font-bold text-[#1D1D1F] dark:text-[#F1F5F9]">${escapeText(feature.title)}</h3>`);
    parts.push(`<p class="mt-2 text-sm leading-relaxed text-[#6E6E73] dark:text-[#CBD5E1]">${escapeText(feature.description)}</p>`);
    parts.push('</div>');
  }
  parts.push('</div></div></section>');

  // How-it-works section.
  parts.push('<section aria-labelledby="how-it-works-heading" class="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:px-8">');
  parts.push('<div class="max-w-2xl mb-10">');
  parts.push(`<h2 id="how-it-works-heading" class="text-2xl sm:text-3xl font-bold tracking-tight text-[#1D1D1F] dark:text-[#F1F5F9]">${escapeText(t.home.howItWorks.title)}</h2>`);
  parts.push(`<p class="mt-2 text-sm sm:text-base text-[#6E6E73] dark:text-[#CBD5E1]">${escapeText(t.home.howItWorks.description)}</p>`);
  parts.push('</div>');
  parts.push('<div class="grid grid-cols-1 sm:grid-cols-3 gap-4">');
  for (const [index, step] of (t.home.howItWorks.steps ?? []).entries()) {
    parts.push('<div class="rounded-2xl border border-[#E5E5EA] bg-white p-6 shadow-sm dark:border-[#243247] dark:bg-[#131D31]">');
    parts.push(
      `<span class="flex h-10 w-10 items-center justify-center rounded-full bg-[#E7F3EE] text-sm font-bold text-[#0B7A59] dark:bg-[rgba(16,185,129,.14)] dark:text-[#34D399]">${index + 1}</span>`
    );
    parts.push(`<h3 class="mt-4 text-lg font-bold text-[#1D1D1F] dark:text-[#F1F5F9]">${escapeText(step.title)}</h3>`);
    parts.push(`<p class="mt-2 text-sm leading-relaxed text-[#6E6E73] dark:text-[#CBD5E1]">${escapeText(step.description)}</p>`);
    parts.push('</div>');
  }
  parts.push('</div></section>');

  // FAQ section.
  parts.push('<section aria-labelledby="home-faq-heading" class="mx-auto max-w-4xl px-4 py-14 sm:px-6 lg:px-8">');
  parts.push('<div class="mb-8">');
  parts.push(`<h2 id="home-faq-heading" class="text-2xl sm:text-3xl font-bold tracking-tight text-[#1D1D1F] dark:text-[#F1F5F9]">${escapeText(t.home.faq.title)}</h2>`);
  parts.push(`<p class="mt-2 text-sm sm:text-base text-[#6E6E73] dark:text-[#CBD5E1]">${escapeText(t.home.faq.description)}</p>`);
  parts.push('</div>');
  parts.push(faqList(t.home.faqs ?? []));
  parts.push('</section>');

  // Trust strip.
  parts.push('<div class="mx-auto max-w-6xl px-4 pb-14 sm:px-6 lg:px-8">');
  parts.push(
    `<p class="flex items-center justify-center gap-2 text-center text-sm text-[#6E6E73] dark:text-[#CBD5E1]">` +
      staticIcon('shield-check', 'w-4 h-4 shrink-0 text-[#0E8A66] dark:text-[#34D399]') +
      `<span>${escapeText(t.home.trustLine)}</span></p></div>`
  );
  parts.push(closePage(t, locale, data));
  return parts.join('');
}

// ---------------------------------------------------------------------------
// Tools directory — mirrors src/pages/ToolsDirectoryPage.tsx.
// ---------------------------------------------------------------------------

export function renderDirectoryBody(
  t: UiStrings,
  locale: LocaleCode,
  data: FullLocaleData
): string {
  const tools = getLocalizedTools(locale, data);
  const categories = getLocalizedCategories(locale, data);
  const parts: string[] = [];
  parts.push(openPage(t, locale, 'tools'));
  parts.push('<div class="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10 lg:px-8">');
  parts.push(
    breadcrumbs(
      [
        { label: t.footer.home, href: localizeStaticPath('/', locale) },
        { label: t.nav.allTools },
      ],
      locale
    )
  );
  parts.push('<header class="mb-8">');
  parts.push('<p class="text-xs font-semibold uppercase tracking-wide text-[#6E6E73] dark:text-[#94A3B8]">Browse</p>');
  parts.push('<div class="mt-3 flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">');
  parts.push(
    `<h1 class="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-[#1D1D1F] dark:text-[#F1F5F9]">${escapeText(t.nav.allTools)} ` +
      `<span class="whitespace-nowrap text-2xl font-semibold text-[#6E6E73] sm:text-3xl dark:text-[#CBD5E1]">· ${tools.length} ${escapeText(t.search.tools.toLowerCase())}</span></h1>`
  );
  parts.push(`<div class="w-full lg:w-96 lg:shrink-0"><label for="tools-page-search" class="sr-only">${escapeText(t.directory.searchPlaceholder)}</label>`);
  parts.push(
    `<input id="tools-page-search" type="search" placeholder="${escapeAttr(t.directory.searchPlaceholder)}" class="w-full rounded-xl border border-[#E5E5EA] bg-white px-4 py-2.5 text-sm text-[#1D1D1F] shadow-sm placeholder:text-[#64748B] focus:border-[#0E8A66] focus:outline-none focus:ring-2 focus:ring-[#0E8A66]/20" />`
  );
  parts.push('</div></div>');
  parts.push(`<p class="mt-4 max-w-2xl text-base sm:text-lg text-[#6E6E73] leading-relaxed dark:text-[#CBD5E1]">${escapeText(formatString(t.directory.description, { count: tools.length }))}</p>`);
  parts.push('</header>');

  // Tab list (mirrors ToolsDirectoryPage.tsx — role="tablist", selected 'All').
  parts.push('<div role="tablist" aria-label="Filter by category" class="flex flex-wrap items-center gap-2 mb-6">');
  parts.push(
    `<button type="button" role="tab" aria-selected="true" class="px-4 py-2 text-xs sm:text-sm font-medium rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm bg-[#0B7A59] text-white">${escapeText(t.directory.all)}</button>`
  );
  for (const category of categories) {
    parts.push(
      `<button type="button" role="tab" aria-selected="false" class="px-4 py-2 text-xs sm:text-sm font-medium rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm border border-[#E5E5EA] bg-white text-[#1D1D1F] hover:border-[#BFE3D3] hover:text-[#0B7A59] dark:border-[#243247] dark:bg-[#131D31] dark:text-[#F1F5F9] dark:hover:border-[#34D399] dark:hover:text-[#34D399]">${escapeText(category.shortName)}</button>`
    );
  }
  parts.push('</div>');
  parts.push(
    `<p class="mb-8 text-sm text-[#6E6E73] tabular-nums dark:text-[#CBD5E1]">${escapeText(formatString(t.directory.showing, { tools: tools.length, categories: categories.length }))}</p>`
  );
  parts.push('<section aria-label="Registered tools" class="mb-12">');
  parts.push(`<h2 class="sr-only">${escapeText(t.directory.availableTools)}</h2>`);
  parts.push(toolCards(tools, locale, t, data));
  parts.push('</section>');
  // Category suites (div cards, NOT links — mirrors ToolsDirectoryPage.tsx).
  parts.push('<section aria-label="Category suites" class="mt-8">');
  parts.push(`<h2 class="text-xl font-bold text-[#1D1D1F] mb-4 dark:text-[#F1F5F9]">${escapeText(t.directory.categorySuites)}</h2>`);
  parts.push('<div class="grid grid-cols-1 md:grid-cols-2 gap-5">');
  for (const category of categories) {
    const liveInCategory = tools.filter((tool) => tool.categoryId === category.id);
    const countLabel =
      liveInCategory.length >= category.plannedToolCount
        ? formatString(t.category.toolsLive, { count: liveInCategory.length })
        : `${liveInCategory.length}/${category.plannedToolCount}`;
    parts.push(
      `<div class="rounded-2xl border border-[#E5E5EA] bg-white p-6 flex flex-col justify-between shadow-sm transition hover:-translate-y-0.5 hover:border-[#BFE3D3] hover:shadow-md dark:border-[#243247] dark:bg-[#131D31] dark:hover:border-[#34D399]">` +
        `<div><div class="flex items-center justify-between gap-3 mb-3"><div class="flex items-center gap-2.5">` +
        `<span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#E7F3EE] text-[#0E8A66] dark:bg-[rgba(16,185,129,.14)] dark:text-[#34D399]">` +
        categoryIconSvg(category.iconName, 'w-5 h-5') +
        `</span><p class="text-lg font-bold text-[#1D1D1F] dark:text-[#F1F5F9]">${escapeText(category.name)}</p></div>` +
        `<span class="text-xs font-mono text-[#64748B] tabular-nums">${escapeText(countLabel)}</span></div>` +
        `<p class="text-sm leading-relaxed text-[#6E6E73] dark:text-[#CBD5E1]">${escapeText(category.description)}</p>` +
        `<p class="mt-3 text-xs text-[#64748B]">${escapeText(formatString(t.directory.plannedToolsInclude, { names: category.sampleToolNames.join(', ') }))}</p></div>` +
        `<div class="mt-5 pt-4 border-t border-[#E5E5EA] dark:border-[#243247]">` +
        `<a href="${escapeAttr(categoryHref(category.id, locale))}" class="text-sm font-semibold text-[#0B7A59] hover:underline underline-offset-4 dark:text-[#34D399]">${escapeText(formatString(t.directory.visitHub, { name: category.name }))}</a></div></div>`
    );
  }
  parts.push('</div></section>');
  parts.push('</div>');
  parts.push(closePage(t, locale, data));
  return parts.join('');
}

// ---------------------------------------------------------------------------
// Category pages — mirrors src/pages/CategoryPage.tsx.
// ---------------------------------------------------------------------------

export function renderCategoryBody(
  category: ToolCategory,
  t: UiStrings,
  locale: LocaleCode,
  data: FullLocaleData
): string {
  const tools = getLocalizedTools(locale, data).filter(
    (tool) => tool.categoryId === category.id
  );
  const otherCategories = getLocalizedCategories(locale, data).filter(
    (item) => item.id !== category.id
  );
  // O-1: same M-5 linkifier as tool pages, applied to category FAQ
  // answers (no excludeToolId — a category page has no single "current
  // tool"). Mirrors CategoryPage.tsx.
  const toolNameEntries = buildToolNameEntries(getLocalizedTools(locale, data), locale);
  const linkifyCategoryFaq = (text: string): string =>
    linkifyToolNames(text, toolNameEntries);
  const parts: string[] = [];
  parts.push(openPage(t, locale, null));
  parts.push('<div class="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10 lg:px-8">');
  parts.push(
    breadcrumbs(
      [
        { label: t.footer.home, href: localizeStaticPath('/', locale) },
        { label: t.nav.tools, href: localizeStaticPath('/tools/', locale) },
        { label: category.name },
      ],
      locale
    )
  );
  parts.push('<header class="mb-10">');
  parts.push(`<p class="text-xs font-semibold uppercase tracking-wide text-[#6E6E73] dark:text-[#94A3B8]">Category · ${escapeText(category.name)}</p>`);
  parts.push(`<h1 class="mt-3 text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-[#1D1D1F] dark:text-[#F1F5F9]">${escapeText(category.name)}</h1>`);
  parts.push(`<p class="mt-4 max-w-2xl text-base sm:text-lg leading-relaxed text-[#6E6E73] dark:text-[#CBD5E1]">${escapeText(category.longDescription)}</p>`);
  if (category.intro) {
    parts.push(`<p class="mt-3 max-w-2xl text-base leading-relaxed text-[#6E6E73] dark:text-[#CBD5E1]">${escapeText(category.intro)}</p>`);
  }
  parts.push('</header>');

  if (tools.length > 0) {
    parts.push(
      `<section aria-label="${escapeAttr(formatString(t.category.availableTools, { name: category.name }))}" class="mb-12">`
    );
    parts.push(`<h2 class="sr-only">${escapeText(formatString(t.category.availableTools, { name: category.name }))}</h2>`);
    parts.push('<div class="overflow-hidden rounded-2xl border border-[#E5E5EA] bg-white shadow-sm dark:border-[#243247] dark:bg-[#131D31]">');
    for (const tool of tools) {
      parts.push(
        `<a href="${escapeAttr(toolHref(tool.slug, locale))}" class="group flex items-center gap-4 border-b border-[#E5E5EA] px-5 py-4 transition-colors last:border-b-0 hover:bg-[#F5F5F7] sm:px-6 sm:py-5 dark:border-[#243247] dark:hover:bg-[#182239]">` +
          categoryIconSvg(category.iconName, 'h-6 w-6 shrink-0 text-[#1D1D1F] dark:text-[#F1F5F9]') +
          `<span class="min-w-0 flex-1"><span class="block truncate text-base font-bold text-[#1D1D1F] group-hover:text-[#0B7A59] dark:text-[#F1F5F9] dark:group-hover:text-[#34D399]">${escapeText(tool.name)}</span>` +
          `<span class="mt-0.5 block truncate text-sm text-[#6E6E73] dark:text-[#CBD5E1]">${escapeText(tool.shortDescription)}</span></span>` +
          staticIcon('chevron-right', 'h-5 w-5 shrink-0 text-[#64748B] transition-transform duration-150 group-hover:translate-x-0.5 rtl:rotate-180 rtl:group-hover:-translate-x-0.5 group-hover:text-[#0E8A66] dark:group-hover:text-[#34D399]') +
          `</a>`
      );
    }
    parts.push('</div></section>');
  } else {
    // Empty-category branch (never renders today — all 7 categories have
    // tools — included so the builder never emits a bare heading).
    // Sample names resolve to slugs exactly as CategoryPage.tsx does
    // (exact, then prefix, then every-word-present against the registry).
    const categoryPalette = pastelForKey('category');
    const allTools = getAllTools();
    const wordsOf = (s: string): string[] =>
      s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ');
    const resolveSampleSlug = (sampleName: string): string | undefined => {
      const lower = sampleName.toLowerCase();
      const exact = allTools.find((item) => item.name.toLowerCase() === lower);
      if (exact) return exact.slug;
      const prefix = allTools.find((item) => item.name.toLowerCase().startsWith(lower));
      if (prefix) return prefix.slug;
      const sampleWords = wordsOf(sampleName);
      const subset = allTools.find((item) => {
        const nameWords = new Set(wordsOf(item.name));
        return sampleWords.every((w) => nameWords.has(w));
      });
      return subset?.slug;
    };
    parts.push(`<section aria-label="Category rollout status" class="rounded-2xl ${categoryPalette.card} p-6 sm:p-8 mb-10 shadow-sm">`);
    parts.push(`<h2 class="text-lg font-bold text-[#1D1D1F] dark:text-[#F1F5F9]">${escapeText(t.category.scheduledTitle)}</h2>`);
    parts.push(`<p class="mt-2 text-sm leading-relaxed text-[#6E6E73] dark:text-[#CBD5E1] max-w-2xl">${escapeText(formatString(t.category.scheduledDescription, { name: category.name }))}</p>`);
    parts.push('<div class="mt-5">');
    parts.push(`<h3 class="text-xs font-semibold text-[#1D1D1F] mb-2 dark:text-[#F1F5F9]">${escapeText(t.category.plannedToolsTitle)}</h3>`);
    parts.push('<ul class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 text-sm text-[#1D1D1F] dark:text-[#F1F5F9]">');
    for (const [index, name] of category.sampleToolNames.entries()) {
      const palette = PASTEL_PALETTES[index % PASTEL_PALETTES.length];
      const slug = resolveSampleSlug(name);
      const inner = slug
        ? `<a href="${escapeAttr(toolHref(slug, locale))}" class="font-semibold text-[#0B7A59] hover:underline dark:text-[#34D399]">${escapeText(name)}</a>`
        : escapeText(name);
      parts.push(
        `<li class="rounded-xl ${palette.card} px-3 py-2 text-[#1D1D1F] shadow-sm dark:text-[#F1F5F9]">${inner}</li>`
      );
    }
    parts.push('</ul></div></section>');
  }

  if ((category.faqs ?? []).length > 0) {
    parts.push('<section aria-labelledby="category-faq-heading" class="mb-12">');
    parts.push(`<h2 id="category-faq-heading" class="text-xl font-bold text-[#1D1D1F] mb-5 dark:text-[#F1F5F9]">${escapeText(t.toolPage.faqs)}</h2>`);
    parts.push(faqList(category.faqs ?? [], linkifyCategoryFaq));
    parts.push('</section>');
  }

  // Other categories.
  parts.push('<section aria-labelledby="other-categories-heading" class="pt-10 border-t border-[#E5E5EA] dark:border-[#243247]">');
  parts.push(`<h2 id="other-categories-heading" class="text-xl font-bold text-[#1D1D1F] mb-5 dark:text-[#F1F5F9]">${escapeText(t.category.exploreOther)}</h2>`);
  parts.push('<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">');
  for (const item of otherCategories) {
    const palette = pastelForKey(`cat:${item.id}`);
    parts.push(
      `<a href="${escapeAttr(categoryHref(item.id, locale))}" class="group flex items-center justify-between gap-3 rounded-2xl ${palette.card} p-4 shadow-sm transition hover:-translate-y-0.5 hover:border-[#BFE3D3] hover:shadow-md dark:hover:border-[#34D399]">` +
        `<div class="flex items-center gap-3 min-w-0"><span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${palette.icon}">` +
        categoryIconSvg(item.iconName, 'w-5 h-5') +
        `</span><div class="min-w-0"><div class="text-sm font-semibold text-[#1D1D1F] truncate dark:text-[#F1F5F9]">${escapeText(item.name)}</div>` +
        `<div class="text-xs text-[#64748B] tabular-nums">${escapeText(formatString(t.category.plannedCount, { count: item.plannedToolCount }))}</div></div></div>` +
        staticIcon('arrow-right', `w-4 h-4 shrink-0 rtl:rotate-180 ${palette.link}`) +
        `</a>`
    );
  }
  parts.push('</div></section>');
  parts.push('</div>');
  parts.push(closePage(t, locale, data));
  return parts.join('');
}

// ---------------------------------------------------------------------------
// Static pages — mirrors src/pages/AboutPage.tsx, ContactPage.tsx,
// PrivacyPolicyPage.tsx, TermsOfServicePage.tsx.
// ---------------------------------------------------------------------------

export function renderStaticBody(
  page: 'about' | 'contact' | 'privacy' | 'terms',
  t: UiStrings,
  locale: LocaleCode,
  data: FullLocaleData
): string {
  const parts: string[] = [];
  const active = page === 'about' ? 'about' : page === 'contact' ? 'contact' : null;
  parts.push(openPage(t, locale, active));
  if (page === 'about') {
    const categories = getLocalizedCategories(locale, data);
    const aboutPalette = pastelForKey('about');
    parts.push('<article class="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8">');
    parts.push(
      breadcrumbs(
        [
          { label: t.footer.home, href: localizeStaticPath('/', locale) },
          { label: t.nav.about },
        ],
        locale
      )
    );
    parts.push('<header class="mb-10">');
    parts.push(`<h1 class="${H1}">${escapeText(t.about.title)}</h1>`);
    parts.push(`<p class="mt-3 text-lg leading-relaxed text-slate-600">${escapeText(t.about.intro)}</p>`);
    parts.push('</header>');
    parts.push('<div class="space-y-10 text-base leading-relaxed text-slate-700">');
    parts.push('<section>');
    parts.push(`<h2 class="text-xl font-bold text-slate-900 mb-3">${escapeText(t.about.whyTitle)}</h2>`);
    parts.push(`<p>${escapeText(t.about.whyP1)}</p>`);
    parts.push(`<p class="mt-3">${escapeText(t.about.whyP2)}</p>`);
    parts.push('</section>');
    parts.push('<section>');
    parts.push(`<h2 class="text-xl font-bold text-slate-900 mb-3">${escapeText(t.about.orgTitle)}</h2>`);
    parts.push(`<p>${escapeText(t.about.orgP1)}</p>`);
    parts.push(`<p class="mt-3">${escapeText(t.about.orgP2)}</p>`);
    parts.push('</section>');
    parts.push('<section>');
    parts.push(`<h2 class="text-xl font-bold text-slate-900 mb-3">${escapeText(t.about.howTitle)}</h2>`);
    parts.push(`<p>${escapeText(t.about.howP1)}</p>`);
    parts.push(`<p class="mt-3">${escapeText(t.about.howP2)}</p>`);
    parts.push('</section>');
    parts.push('<section>');
    parts.push(`<h2 class="text-xl font-bold text-slate-900 mb-3">${escapeText(t.about.whoTitle)}</h2>`);
    parts.push(`<p>${escapeText(t.about.whoP1)}</p>`);
    parts.push('</section>');
    parts.push('<section>');
    parts.push(`<h2 class="text-xl font-bold text-slate-900 mb-3">${escapeText(t.about.principlesTitle)}</h2>`);
    parts.push('<div class="grid grid-cols-1 sm:grid-cols-2 gap-4">');
    for (const [index, principle] of (t.about.principles ?? []).entries()) {
      const palette = PASTEL_PALETTES[index % PASTEL_PALETTES.length];
      parts.push(
        `<div class="rounded-2xl ${palette.card} p-5 shadow-sm">` +
          `<h3 class="text-base font-semibold text-slate-900">${escapeText(principle.title)}</h3>` +
          `<p class="mt-1.5 text-sm text-slate-600">${escapeText(principle.description)}</p></div>`
      );
    }
    parts.push('</div></section>');
    parts.push('<section>');
    parts.push(`<h2 class="text-xl font-bold text-slate-900 mb-3">${escapeText(t.about.categoriesTitle)}</h2>`);
    parts.push('<ul class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-sm">');
    for (const [index, category] of categories.entries()) {
      const palette = PASTEL_PALETTES[index % PASTEL_PALETTES.length];
      parts.push(
        `<li><a href="${escapeAttr(categoryHref(category.id, locale))}" class="flex items-center justify-between rounded-xl ${palette.card} px-4 py-3 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">` +
          `<span class="font-semibold text-slate-900">${escapeText(category.name)}</span>` +
          `<span class="font-mono text-xs text-slate-500 tabular-nums">${escapeText(formatString(t.category.toolsCount, { count: category.plannedToolCount }))}</span></a></li>`
      );
    }
    parts.push('</ul></section>');
    parts.push(`<section class="rounded-2xl ${aboutPalette.card} p-6 shadow-sm">`);
    parts.push(`<h2 class="text-lg font-bold text-slate-900 mb-2">${escapeText(t.about.feedbackTitle)}</h2>`);
    parts.push(
      `<p class="text-sm text-slate-600">${escapeText(t.about.feedbackBefore)} ` +
        `<a href="${escapeAttr(localizeStaticPath('/contact/', locale))}" class="font-semibold ${aboutPalette.link} hover:underline">${escapeText(t.about.feedbackLink)}</a>` +
        `${escapeText(t.about.feedbackAfter)}</p>`
    );
    parts.push('</section>');
    parts.push('</div></article>');
  } else if (page === 'contact') {
    // ContactPage renders the form statically too (initial state: empty
    // fields, first topic selected, not submitted). React attaches the
    // submit handler on mount; the static form is the same DOM shape.
    const contactPalette = pastelForKey('contact');
    const contactInfoPalette = pastelForKey('contact-info');
    const inputClass =
      'w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20';
    const labelClass = 'block text-sm font-semibold text-slate-900 mb-1.5';
    parts.push('<div class="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8">');
    parts.push(
      breadcrumbs(
        [
          { label: t.footer.home, href: localizeStaticPath('/', locale) },
          { label: t.nav.contact },
        ],
        locale
      )
    );
    parts.push('<header class="mb-10">');
    parts.push(`<h1 class="${H1}">${escapeText(t.contact.title)}</h1>`);
    parts.push(`<p class="mt-3 text-base sm:text-lg text-slate-600 leading-relaxed max-w-2xl">${escapeText(t.contact.intro)}</p>`);
    parts.push('</header>');
    parts.push('<div class="grid grid-cols-1 lg:grid-cols-12 gap-8">');
    parts.push('<div class="lg:col-span-8">');
    parts.push(`<form novalidate class="rounded-2xl ${contactPalette.card} p-6 space-y-5 shadow-sm">`);
    parts.push(
      `<div><label for="contact-name" class="${labelClass}">${escapeText(t.contact.name)}</label>` +
        `<input id="contact-name" type="text" aria-invalid="false" class="${inputClass}" placeholder="${escapeAttr(t.contact.namePlaceholder)}" /></div>`
    );
    parts.push(
      `<div><label for="contact-email" class="${labelClass}">${escapeText(t.contact.email)}</label>` +
        `<input id="contact-email" type="email" aria-invalid="false" class="${inputClass}" placeholder="${escapeAttr(t.contact.emailPlaceholder)}" /></div>`
    );
    parts.push(
      `<div><label for="contact-subject" class="${labelClass}">${escapeText(t.contact.topic)}</label>` +
        `<select id="contact-subject" class="${inputClass}">` +
        (t.contact.topics ?? [])
          .map(
            (topic, i) =>
              `<option value="${escapeAttr(topic)}"${i === 0 ? ' selected' : ''}>${escapeText(topic)}</option>`
          )
          .join('') +
        `</select></div>`
    );
    parts.push(
      `<div><label for="contact-message" class="${labelClass}">${escapeText(t.contact.message)}</label>` +
        `<textarea id="contact-message" rows="5" aria-invalid="false" class="${inputClass}" placeholder="${escapeAttr(t.contact.messagePlaceholder)}"></textarea></div>`
    );
    parts.push(
      `<button type="submit" class="inline-flex items-center justify-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:from-indigo-700 hover:to-violet-700 cursor-pointer">${escapeText(t.contact.submit)}</button>`
    );
    parts.push('</form></div>');
    parts.push('<aside class="lg:col-span-4 space-y-5">');
    parts.push(`<div class="rounded-2xl ${contactInfoPalette.card} p-5 space-y-3 shadow-sm">`);
    parts.push(
      `<div class="flex items-center gap-2 text-sm font-bold text-slate-900">` +
        staticIcon('mail', 'w-4 h-4 text-indigo-600') +
        `<span>${escapeText(t.contact.directEmail)}</span></div>`
    );
    parts.push(`<p class="text-sm text-slate-600 leading-relaxed">${escapeText(t.contact.directEmailText)}</p>`);
    parts.push(
      `<a href="mailto:${escapeAttr(SITE_CONFIG.contactEmail)}" class="block font-mono text-xs sm:text-sm font-medium text-indigo-600 hover:underline break-all">${escapeText(SITE_CONFIG.contactEmail)}</a>`
    );
    parts.push('</div></aside>');
    parts.push('</div>');
    parts.push('<div class="mt-12 space-y-10 text-base leading-relaxed text-slate-700">');
    parts.push('<section>');
    parts.push(`<h2 class="text-xl font-bold text-slate-900 mb-3">${escapeText(t.contact.aboutTitle)}</h2>`);
    parts.push(`<p>${escapeText(t.contact.aboutP1)}</p>`);
    parts.push(`<p class="mt-3">${escapeText(t.contact.aboutP2)}</p>`);
    parts.push('</section>');
    parts.push('<section>');
    parts.push(`<h2 class="text-xl font-bold text-slate-900 mb-3">${escapeText(t.contact.responseTitle)}</h2>`);
    parts.push(`<p>${escapeText(t.contact.responseP1)}</p>`);
    parts.push(`<p class="mt-3">${escapeText(t.contact.responseP2)}</p>`);
    parts.push('</section>');
    parts.push('</div></div>');
  } else if (page === 'privacy') {
    const privacyPalette = pastelForKey('privacy');
    parts.push('<article class="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8">');
    parts.push(
      breadcrumbs(
        [
          { label: t.footer.home, href: localizeStaticPath('/', locale) },
          { label: t.footer.privacyPolicy },
        ],
        locale
      )
    );
    parts.push('<header class="mb-10">');
    parts.push(`<h1 class="${H1}">${escapeText(t.privacy.title)}</h1>`);
    parts.push(`<p class="mt-2 text-sm text-slate-500">${escapeText(t.privacy.lastUpdated)}</p>`);
    parts.push('</header>');
    parts.push(`<div class="space-y-8 text-base leading-relaxed text-slate-700 rounded-2xl ${privacyPalette.card} p-6 sm:p-8 shadow-sm">`);
    for (const section of t.privacy.sections ?? []) {
      parts.push('<section>');
      parts.push(`<h2 class="text-xl font-bold text-slate-900 mb-2">${escapeText(section.title)}</h2>`);
      for (const [index, paragraph] of section.paragraphs.entries()) {
        parts.push(`<p${index > 0 ? ' class="mt-3"' : ''}>${escapeText(paragraph)}</p>`);
      }
      parts.push('</section>');
    }
    parts.push('<section>');
    parts.push(`<h2 class="text-xl font-bold text-slate-900 mb-2">${escapeText(t.privacy.contactTitle)}</h2>`);
    parts.push(
      `<p>${escapeText(t.privacy.contactBefore)} ` +
        `<a href="${escapeAttr(localizeStaticPath('/contact/', locale))}" class="font-semibold text-indigo-600 hover:underline">${escapeText(t.privacy.contactLink)}</a> ` +
        `${escapeText(t.privacy.contactMiddle)} ` +
        `<a href="mailto:${escapeAttr(SITE_CONFIG.contactEmail)}" class="font-semibold text-indigo-600 hover:underline">${escapeText(SITE_CONFIG.contactEmail)}</a>.</p>`
    );
    parts.push('</section>');
    parts.push('</div></article>');
  } else {
    const termsPalette = pastelForKey('terms');
    parts.push('<article class="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8">');
    parts.push(
      breadcrumbs(
        [
          { label: t.footer.home, href: localizeStaticPath('/', locale) },
          { label: t.footer.termsOfService },
        ],
        locale
      )
    );
    parts.push('<header class="mb-10">');
    parts.push(`<h1 class="${H1}">${escapeText(t.terms.title)}</h1>`);
    parts.push(`<p class="mt-2 text-sm text-slate-500">${escapeText(t.terms.lastUpdated)}</p>`);
    parts.push('</header>');
    parts.push(`<div class="space-y-8 text-base leading-relaxed text-slate-700 rounded-2xl ${termsPalette.card} p-6 sm:p-8 shadow-sm">`);
    parts.push('<section>');
    parts.push(`<h2 class="text-xl font-bold text-slate-900 mb-2">${escapeText(t.terms.acceptanceTitle)}</h2>`);
    parts.push(
      `<p>${escapeText(t.terms.acceptanceBefore)} ` +
        `<a href="${escapeAttr(localizeStaticPath('/privacy-policy/', locale))}" class="font-semibold text-indigo-600 hover:underline">${escapeText(t.terms.acceptanceLink)}</a>` +
        `${escapeText(t.terms.acceptanceAfter)}</p>`
    );
    parts.push('</section>');
    for (const section of t.terms.sections ?? []) {
      parts.push('<section>');
      parts.push(`<h2 class="text-xl font-bold text-slate-900 mb-2">${escapeText(section.title)}</h2>`);
      for (const [index, paragraph] of section.paragraphs.entries()) {
        parts.push(`<p${index > 0 ? ' class="mt-3"' : ''}>${escapeText(paragraph)}</p>`);
      }
      parts.push('</section>');
    }
    parts.push('<section>');
    parts.push(`<h2 class="text-xl font-bold text-slate-900 mb-2">${escapeText(t.terms.changesTitle)}</h2>`);
    parts.push(
      `<p>${escapeText(t.terms.changesBefore)} ` +
        `<a href="${escapeAttr(localizeStaticPath('/contact/', locale))}" class="font-semibold text-indigo-600 hover:underline">${escapeText(t.terms.changesLink)}</a>` +
        `${escapeText(t.terms.changesAfter)}</p>`
    );
    parts.push('</section>');
    parts.push('</div></article>');
  }
  parts.push(closePage(t, locale, data));
  return parts.join('');
}

// ---------------------------------------------------------------------------
// Injection (unchanged from the head-only build).
// ---------------------------------------------------------------------------

export function injectStaticBody(shell: string, body: string): string {
  const marker = '<div id="root"></div>';
  if (!shell.includes(marker)) {
    throw new Error(
      'Shell has no empty <div id="root"></div> to inject the static body into'
    );
  }
  return shell.replace(marker, () => `<div id="root">${body}</div>`);
}
