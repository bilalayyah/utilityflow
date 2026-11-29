#!/usr/bin/env tsx
// Guard: every tool page's rendered <title> / meta description must fit
// Google's display limits (title <= 60 code points, description <= 160).
// Run: tsx scripts/check-tool-meta-lengths.ts
//
// The rendered title/description come from the tool's seo block verbatim
// (SeoHead sets document.title / og:title / meta description from it), so
// this checks the EFFECTIVE seo per locale exactly the way the app
// resolves it (see getLocalizedTool in src/locales/tools.ts): the locale
// override's seo when one exists, otherwise the English registry seo.
// Lengths are counted in Unicode code points ([...s].length) — the same
// decoded lengths Google renders, not raw HTML bytes (&amp; counts as 1).
//
// Added after the 2026-11-29 metadata fix: the Heat Index Calculator and
// Online Hourly Calculator titles ran 61-82 chars in 12 / 6 locales
// (Name - Verb Name template repeats the tool name) and 10 descriptions
// ran 162-185 chars. Exit 0 on pass, 1 on any violation (prints every
// violation, not just the first). Wired as `prebuild` in package.json so
// an over-long title/description fails the build instead of shipping.
import { TOOLS_REGISTRY } from '../src/registry/toolsRegistry';
import { SUPPORTED_LOCALES } from '../src/locales/config';
import type { LocaleData } from '../src/locales/types';
import arData from '../src/locales/ar/index';
import bnData from '../src/locales/bn/index';
import deData from '../src/locales/de/index';
import esData from '../src/locales/es/index';
import frData from '../src/locales/fr/index';
import hiData from '../src/locales/hi/index';
import idData from '../src/locales/id/index';
import itData from '../src/locales/it/index';
import jaData from '../src/locales/ja/index';
import koData from '../src/locales/ko/index';
import ptData from '../src/locales/pt/index';
import ruData from '../src/locales/ru/index';
import trData from '../src/locales/tr/index';
import urData from '../src/locales/ur/index';
import viData from '../src/locales/vi/index';
import zhData from '../src/locales/zh/index';

const LOCALE_DATA: Record<string, LocaleData> = {
  ar: arData,
  bn: bnData,
  de: deData,
  es: esData,
  fr: frData,
  hi: hiData,
  id: idData,
  it: itData,
  ja: jaData,
  ko: koData,
  pt: ptData,
  ru: ruData,
  tr: trData,
  ur: urData,
  vi: viData,
  zh: zhData,
};

const TITLE_LIMIT = 60;
const DESCRIPTION_LIMIT = 160;

/** Decoded code-point length, matching what Google renders. */
const codePoints = (s: string): number => [...s].length;

const failures: string[] = [];
let checked = 0;

for (const tool of TOOLS_REGISTRY) {
  for (const { code } of SUPPORTED_LOCALES) {
    const seo =
      code === 'en'
        ? tool.seo
        : (LOCALE_DATA[code]?.toolOverrides[tool.id]?.seo ?? tool.seo);
    checked += 1;
    if (!seo?.title) {
      failures.push(`${code} ${tool.id}: missing seo title`);
    } else if (codePoints(seo.title) > TITLE_LIMIT) {
      failures.push(
        `${code} ${tool.id}: title ${codePoints(seo.title)} chars > ${TITLE_LIMIT}: ${seo.title}`
      );
    }
    if (!seo?.description) {
      failures.push(`${code} ${tool.id}: missing seo description`);
    } else if (codePoints(seo.description) > DESCRIPTION_LIMIT) {
      failures.push(
        `${code} ${tool.id}: description ${codePoints(seo.description)} chars > ${DESCRIPTION_LIMIT}: ${seo.description}`
      );
    }
  }
}

if (failures.length > 0) {
  console.error(
    `check-tool-meta-lengths: FAIL — ${failures.length} violation(s) in ${checked} tool/locale seo pairs:`
  );
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(
  `check-tool-meta-lengths: OK — ${checked} tool/locale seo pairs, all titles <= ${TITLE_LIMIT} and descriptions <= ${DESCRIPTION_LIMIT} code points.`
);
