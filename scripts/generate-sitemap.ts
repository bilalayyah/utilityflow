import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITE_CONFIG, STATIC_ROUTES, buildCanonicalUrl } from '../src/config/site';
import type { LocaleCode } from '../src/locales/config';
import {
  CATEGORY_LOCALE_SLUGS,
  CATEGORY_PATH_SEGMENT,
  STATIC_PATHS,
  SUPPORTED_LOCALES,
  localeTag,
} from '../src/locales/config';
import { PT_TOOL_OVERRIDES } from '../src/locales/pt/tools';
import { FR_TOOL_OVERRIDES } from '../src/locales/fr/tools';
import { ES_TOOL_OVERRIDES } from '../src/locales/es/tools';
import { DE_TOOL_OVERRIDES } from '../src/locales/de/tools';
import { ID_TOOL_OVERRIDES } from '../src/locales/id/tools';
import { IT_TOOL_OVERRIDES } from '../src/locales/it/tools';
import { RU_TOOL_OVERRIDES } from '../src/locales/ru/tools';
import { JA_TOOL_OVERRIDES } from '../src/locales/ja/tools';
import { KO_TOOL_OVERRIDES } from '../src/locales/ko/tools';
import { ZH_TOOL_OVERRIDES } from '../src/locales/zh/tools';
import { HI_TOOL_OVERRIDES } from '../src/locales/hi/tools';
import { AR_TOOL_OVERRIDES } from '../src/locales/ar/tools';
import { TR_TOOL_OVERRIDES } from '../src/locales/tr/tools';
import { VI_TOOL_OVERRIDES } from '../src/locales/vi/tools';
import { BN_TOOL_OVERRIDES } from '../src/locales/bn/tools';
import { UR_TOOL_OVERRIDES } from '../src/locales/ur/tools';
import type { ToolLocaleOverride } from '../src/locales/types';
import { CATEGORIES } from '../src/registry/categories';
import { TOOLS_REGISTRY } from '../src/registry/toolsRegistry';

interface SitemapAlternate {
  hreflang: string;
  href: string;
}

interface SitemapEntry {
  loc: string;
  /** Build date (M-1, Report C) — pages have no per-page content date
   * in the data, so the sitemap carries the date the page was
   * (re)generated. */
  lastmod?: string;
  changefreq: string;
  priority: string;
  alternates: SitemapAlternate[];
}

const TOOL_OVERRIDES_BY_LOCALE: Record<string, Record<string, ToolLocaleOverride>> = {
  es: ES_TOOL_OVERRIDES,
  pt: PT_TOOL_OVERRIDES,
  fr: FR_TOOL_OVERRIDES,
  de: DE_TOOL_OVERRIDES,
  it: IT_TOOL_OVERRIDES,
  id: ID_TOOL_OVERRIDES,
  ru: RU_TOOL_OVERRIDES,
  ja: JA_TOOL_OVERRIDES,
  ko: KO_TOOL_OVERRIDES,
  zh: ZH_TOOL_OVERRIDES,
  hi: HI_TOOL_OVERRIDES,
  ar: AR_TOOL_OVERRIDES,
  tr: TR_TOOL_OVERRIDES,
  vi: VI_TOOL_OVERRIDES,
  bn: BN_TOOL_OVERRIDES,
  ur: UR_TOOL_OVERRIDES,
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function generateSitemap(): void {
  const envOrigin = (process.env.VITE_SITE_URL || process.env.SITE_URL || '').replace(
    /\/+$/,
    ''
  );
  // A stray env value must never silently re-domain the whole sitemap: the
  // canonical origin is https://utilityflow.online, full stop.
  if (envOrigin && envOrigin !== SITE_CONFIG.defaultOrigin) {
    throw new Error(
      `Refusing to generate sitemap: VITE_SITE_URL/SITE_URL is "${envOrigin}" but the canonical origin is "${SITE_CONFIG.defaultOrigin}". Unset the env var or set it to the canonical origin.`
    );
  }
  const siteOrigin = envOrigin || SITE_CONFIG.defaultOrigin;

  // M-1 (Master Audit Report C): pages (home, tools, hubs, categories,
  // static) previously carried no <lastmod> at all (1,768 URLs). They
  // have no per-page content date in the data, so they are stamped with
  // the build date — the date this sitemap (and the prerendered page)
  // was generated.
  const buildDate = new Date().toISOString().slice(0, 10);

  const entries: SitemapEntry[] = [];

  /**
   * Push the EN entry and one twin per translated locale, each carrying
   * hreflang alternates for every locale (en + translated + x-default).
   * localizedPaths maps locale code -> localized path (EN path is the key).
   * lastmod is the build date (M-1, Report C) — pages have no per-page
   * content date in the data.
   */
  const addMultilingual = (
    enPath: string,
    localizedPaths: Partial<Record<LocaleCode, string>>,
    changefreq: string,
    priority: string,
    lastmod?: string
  ) => {
    const urls: Partial<Record<LocaleCode, string>> = { en: enPath, ...localizedPaths };
    const alternates: SitemapAlternate[] = [];
    for (const locale of SUPPORTED_LOCALES) {
      const path = urls[locale.code];
      if (path) {
        alternates.push({
          // Regional tags (en-US, pt-BR, zh-CN) so hreflang matches <html lang>.
          hreflang: localeTag(locale.code),
          href: buildCanonicalUrl(path, siteOrigin),
        });
      }
    }
    alternates.push({ hreflang: 'x-default', href: buildCanonicalUrl(enPath, siteOrigin) });
    for (const locale of SUPPORTED_LOCALES) {
      const path = urls[locale.code];
      if (!path) continue;
      entries.push({
        loc: buildCanonicalUrl(path, siteOrigin),
        ...(lastmod ? { lastmod } : {}),
        changefreq,
        priority,
        alternates,
      });
    }
  };

  for (const route of STATIC_ROUTES) {
    const localized: Partial<Record<LocaleCode, string>> = {};
    for (const locale of SUPPORTED_LOCALES) {
      if (locale.code === 'en') continue;
      const p = STATIC_PATHS[route.path]?.[locale.code];
      if (p) localized[locale.code] = p;
    }
    addMultilingual(route.path, localized, route.changefreq, route.priority, buildDate);
  }

  for (const category of CATEGORIES) {
    const localized: Partial<Record<LocaleCode, string>> = {};
    for (const locale of SUPPORTED_LOCALES) {
      if (locale.code === 'en') continue;
      const slug = CATEGORY_LOCALE_SLUGS[locale.code]?.[category.id];
      if (slug) {
        localized[locale.code] =
          `${locale.pathPrefix}/${CATEGORY_PATH_SEGMENT[locale.code]}/${slug}/`;
      }
    }
    addMultilingual(`/category/${category.slug}/`, localized, 'weekly', '0.8', buildDate);
  }

  for (const tool of TOOLS_REGISTRY) {
    const localized: Partial<Record<LocaleCode, string>> = {};
    for (const locale of SUPPORTED_LOCALES) {
      if (locale.code === 'en') continue;
      const slug = TOOL_OVERRIDES_BY_LOCALE[locale.code]?.[tool.id]?.slug;
      if (slug) localized[locale.code] = `${locale.pathPrefix}/${slug}/`;
    }
    addMultilingual(`/${tool.slug}/`, localized, 'weekly', '0.8', buildDate);
  }

  // Build-time completeness assertions: a silently incomplete sitemap
  // (a locale dropped, a tool missing its slug) must fail the build
  // instead of shipping. Every page exists in every locale, so the counts
  // are exact, not approximate.
  // DELETE-ALL-BLOG (2026-12-02): the whole /blog/ section is gone
  // (4,369 URLs: 4,233 articles + 119 categories + 17 homes). No blog
  // pages are enumerated above, so the counts below are tools +
  // categories + static routes only.
  //
  // EN-only static routes (none currently) exist in EN only, not in every
  // locale — count them as 1 URL each, not 17. All other base pages exist
  // in every locale, so they are counted x17.
  const enOnlyRoutes = STATIC_ROUTES.filter(
    (route) => 'enOnly' in route && route.enOnly === true
  );
  const enOnlyPaths = enOnlyRoutes.map((route) => route.path);
  const basePages =
    STATIC_ROUTES.length - enOnlyRoutes.length + CATEGORIES.length + TOOLS_REGISTRY.length;
  const expectedTotal = basePages * SUPPORTED_LOCALES.length + enOnlyRoutes.length;
  if (entries.length !== expectedTotal) {
    throw new Error(
      `Sitemap incomplete: ${entries.length} URLs, expected ${expectedTotal} (${basePages} base pages x ${SUPPORTED_LOCALES.length} locales + ${enOnlyRoutes.length} EN-only URLs). A page or locale is missing slugs — check the locale overrides.`
    );
  }
  const nonEnPrefixes = SUPPORTED_LOCALES.filter((l) => l.code !== 'en').map(
    (l) => `${l.pathPrefix}/`
  );
  for (const locale of SUPPORTED_LOCALES) {
    const expectedForLocale = basePages + (locale.code === 'en' ? enOnlyRoutes.length : 0);
    const n =
      locale.code === 'en'
        ? entries.filter((e) => !nonEnPrefixes.some((p) => e.loc.includes(p))).length
        : entries.filter((e) => e.loc.includes(`${locale.pathPrefix}/`)).length;
    if (n !== expectedForLocale) {
      throw new Error(
        `Sitemap incomplete for locale ${locale.code}: ${n} URLs, expected ${expectedForLocale}.`
      );
    }
  }
  for (const entry of entries) {
    // EN-only static pages (none currently) have 2 alternates (en-US +
    // x-default). All other entries must have one alternate per locale
    // + x-default.
    const isEnOnlyStatic = enOnlyPaths.some((p) => entry.loc.endsWith(p));
    if (isEnOnlyStatic) {
      const hasEn = entry.alternates.some((a) => a.hreflang === 'en-US');
      const hasXDefault = entry.alternates.some((a) => a.hreflang === 'x-default');
      if (entry.alternates.length !== 2 || !hasEn || !hasXDefault) {
        throw new Error(
          `Sitemap EN-only entry ${entry.loc} has ${entry.alternates.length} hreflang alternates (expected 2: en-US + x-default).`
        );
      }
    } else if (entry.alternates.length !== SUPPORTED_LOCALES.length + 1) {
      throw new Error(
        `Sitemap entry ${entry.loc} has ${entry.alternates.length} hreflang alternates, expected ${SUPPORTED_LOCALES.length + 1} (${SUPPORTED_LOCALES.length} locales + x-default).`
      );
    }
  }

  const xmlLines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...entries.map(
      (entry) =>
        `  <url>\n` +
        `    <loc>${escapeXml(entry.loc)}</loc>\n` +
        entry.alternates
          .map(
            (alt) =>
              `    <xhtml:link rel="alternate" hreflang="${alt.hreflang}" href="${escapeXml(alt.href)}" />`
          )
          .join('\n') +
        (entry.lastmod ? `\n    <lastmod>${entry.lastmod}</lastmod>\n` : '\n') +
        `    <changefreq>${entry.changefreq}</changefreq>\n` +
        `    <priority>${entry.priority}</priority>\n` +
        `  </url>`
    ),
    '</urlset>',
    '',
  ];

  const __filename = fileURLToPath(import.meta.url);
  const __dirname = dirname(__filename);
  const publicDir = resolve(__dirname, '../public');
  mkdirSync(publicDir, { recursive: true });

  const sitemapPath = resolve(publicDir, 'sitemap.xml');
  writeFileSync(sitemapPath, xmlLines.join('\n'), 'utf8');

  const robotsPath = resolve(publicDir, 'robots.txt');
  // L-5: Disallow /admin/ (belt-and-braces alongside the admin page's
  // noindex — crawlers should not fetch the admin page or its data).
  // NOTE: this script REWRITES public/robots.txt on every build, so the
  // Disallow must live here — editing public/robots.txt by hand is lost
  // on the next build.
  const robotsContent = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin/',
    '',
    `Sitemap: ${siteOrigin}/sitemap.xml`,
    '',
  ].join('\n');
  writeFileSync(robotsPath, robotsContent, 'utf8');

  const counts = SUPPORTED_LOCALES.map((locale) => {
    const n =
      locale.code === 'en'
        ? entries.filter((e) => !nonEnPrefixes.some((p) => e.loc.includes(p))).length
        : entries.filter((e) => e.loc.includes(`${locale.pathPrefix}/`)).length;
    return `${n} ${locale.code.toUpperCase()}`;
  }).join(' + ');
  console.log(
    `Generated sitemap.xml (${entries.length} URLs: ${counts}, all with hreflang alternates)`
  );
}

generateSitemap();
