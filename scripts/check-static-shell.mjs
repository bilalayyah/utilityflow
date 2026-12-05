#!/usr/bin/env node
// scripts/check-static-shell.mjs
//
// Regression guard for the SSR-flash static-shell fix (Option B,
// 2026-12-05): the static HTML served for a route must match the
// initial hydrated React DOM for that route. Any important design drift
// between scripts/prerender-body.ts and the React pages FAILS this
// guard (exit 1).
//
// What it checks, per representative route (EN + DE):
//   - header / footer / search input present, statically AND hydrated
//   - exactly one <h1>, same text statically and hydrated
//   - H2 / H3 counts equal statically and hydrated
//   - <main> text equal (normalized) statically and hydrated
//   - tool-card counts equal; FAQ first answer open only (1 region)
//   - static HTML carries data-prerendered-body; hydrated DOM does not
//   - no horizontal overflow at 390px and 320px (static + hydrated)
//   - zero console errors / page errors on hydrated load
//   - dark mode (system dark): .dark on <html>, same H1, no overflow
//   - functional spot checks: heat-index 100F/55% -> 123.6F Danger,
//     roman 2026 -> MMXXVI, homepage "87 tools"
//   - static structural sweep across ALL 17 locales (no browser):
//     one H1, header/footer/search present, 7 H2s, 87 tool cards
//   - middleware 404/410 body swap (via scripts/check-middleware-404.ts)
//   - on a preview base (--base <preview-url>): real HTTP 404 + 410
//     statuses with the static 404/Gone body
//
// Usage:
//   node scripts/check-static-shell.mjs [--base <url>] [--port <n>]
//   npm run check-static-shell            (same, local dist)
//   node scripts/check-static-shell.mjs --base https://<branch>.utilityflow.pages.dev
//
// Local runs serve dist/ on 127.0.0.1 (default port 4173) with a tiny
// built-in static server — no build step, no python needed. dist/ must
// exist (run the build first). Preview runs need the sandbox relay
// (127.0.0.1:18080) for public egress; the guard fails loudly if it is
// down — restart it with `nohup node relay.js` from
// ~/workspace/compressmypic/screenshot-tool (never probe it with
// curl '/', that kills it).
//
// Playwright resolution: the repo's node_modules first, then the shared
// install at ~/workspace/compressmypic/screenshot-tool/node_modules.
// If neither exists, install it: `npm i -D playwright` + `npx playwright
// install chromium` (or point the shared install at this repo).
//
// KNOWN / ALLOWLISTED DIFFERENCES (not failures):
//   - Tool workspace slot: static shows the "loading workspace" text;
//     hydrated shows the real tool UI. Main-text comparison excludes the
//     workspace <section> on both sides.
//   - Consent banner: mount-gated, renders after </main> — outside the
//     compared <main> text by construction.
//   - FAQ ids: React useId() values are runtime-generated; the static
//     ids are deterministic (faq-trigger-N / faq-panel-N). Compared
//     structurally (region count), not by id.
//   - Theme-toggle aria-label: React's includes the resolved theme
//     ("Change theme (current: System (Light))"); the static button
//     says "Change theme". One-icon swap for dark-mode users (Sun vs
//     Moon) is likewise accepted — the button is presence-checked only.
//   - AdSense console noise: messages mentioning pagead2 /
//     googlesyndication / doubleclick / adtrafficquality are allowlisted
//     (pre-existing CSP block on the AdSense quality pixel, out of scope).
//   - Contact form: static form has no submit handler until React
//     mounts; the guard compares DOM shape only, never submits it.

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const DIST = join(ROOT, 'dist');

const args = process.argv.slice(2);
function argValue(name, fallback) {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}
const BASE_ARG = argValue('--base', null);
const PORT = Number(argValue('--port', '4173'));
const IS_LOCAL = !BASE_ARG;
const BASE = BASE_ARG ?? `http://127.0.0.1:${PORT}`;

const failures = [];
const passes = [];
function check(name, ok, detail = '') {
  if (ok) {
    passes.push(name);
    console.log(`PASS ${name}`);
  } else {
    failures.push(name);
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try {
    return require('playwright');
  } catch {
    // Shared install (screenshot-tool) — same Chromium/playwright the
    // audit probes used.
  }
  const shared = join(homedir(), 'workspace', 'compressmypic', 'screenshot-tool', 'node_modules');
  try {
    return createRequire(join(shared, 'package.json'))('playwright');
  } catch {
    console.error(
      'ERROR: playwright not found. Install it (`npm i -D playwright` + `npx playwright install chromium`) ' +
        'or make the shared install available at ~/workspace/compressmypic/screenshot-tool/node_modules.'
    );
    process.exit(2);
  }
}

function relayUp() {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port: 18080 });
    s.setTimeout(2000);
    s.on('connect', () => { s.end(); resolve(true); });
    s.on('error', () => resolve(false));
    s.on('timeout', () => { s.destroy(); resolve(false); });
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

function startLocalServer() {
  return new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        let pathname = decodeURIComponent(url.pathname);
        if (pathname.endsWith('/')) pathname += 'index.html';
        let file = join(DIST, pathname);
        if (!existsSync(file) || !file.startsWith(DIST)) file = join(DIST, 'index.html');
        const body = await readFile(file);
        res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
        res.end(body);
      } catch {
        res.writeHead(500);
        res.end('guard server error');
      }
    });
    server.on('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

function runMiddlewareCheck() {
  return new Promise((resolve) => {
    const child = spawn(join(ROOT, 'node_modules', '.bin', 'tsx'), ['scripts/check-middleware-404.ts'], {
      cwd: ROOT,
      stdio: 'inherit',
    });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

const LOCALES = ['en', 'es', 'pt', 'de', 'fr', 'ja', 'id', 'it', 'ru', 'ko', 'zh', 'ar', 'hi', 'tr', 'vi', 'bn', 'ur'];

// Representative routes: EN + DE (DE slugs are the localized ones).
const ROUTES = [
  { path: '/', label: 'home EN' },
  { path: '/de/', label: 'home DE' },
  { path: '/heat-index-calculator/', label: 'tool heat-index EN' },
  { path: '/de/hitzeindex-rechner/', label: 'tool heat-index DE' },
  { path: '/roman-numeral-converter/', label: 'tool roman EN' },
  { path: '/category/text-writing-tools/', label: 'category EN' },
  { path: '/de/kategorie/rechner/', label: 'category DE' },
  { path: '/tools/', label: 'directory EN' },
  { path: '/de/alle-tools/', label: 'directory DE' },
  { path: '/about/', label: 'about EN' },
  { path: '/contact/', label: 'contact EN' },
  { path: '/privacy-policy/', label: 'privacy EN' },
  { path: '/terms-of-service/', label: 'terms EN' },
];

const CONSOLE_ALLOWLIST = /pagead2|googlesyndication|doubleclick|adtrafficquality/i;

async function capture(page) {
  return page.evaluate(() => {
    const norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
    const main = document.querySelector('main');
    let mainText = null;
    let h2Count = 0;
    let h3Count = 0;
    if (main) {
      const clone = main.cloneNode(true);
      // The tool workspace slot is excluded from every comparison: the
      // static slot shows "loading workspace" text while the hydrated
      // slot shows the real tool UI (including the tool's own H2/H3
      // headings, e.g. the heat-index reference table). Everything
      // outside the workspace must match exactly.
      const ws = clone.querySelector('section[aria-label$=" workspace"]');
      if (ws) ws.remove();
      mainText = norm(clone.textContent);
      h2Count = clone.querySelectorAll('h2').length;
      h3Count = clone.querySelectorAll('h3').length;
    }
    const h1 = document.querySelector('h1');
    const searchInput = document.querySelector('input[type="search"]');
    return {
      hasHeader: !!document.querySelector('header'),
      hasFooter: !!document.querySelector('footer'),
      hasSearchInput: !!searchInput,
      searchPlaceholder: searchInput?.getAttribute('placeholder') ?? null,
      h1Text: h1 ? norm(h1.textContent) : null,
      h1Count: document.querySelectorAll('h1').length,
      h2Count,
      h3Count,
      mainText,
      hasPrerenderedBody: !!document.querySelector('[data-prerendered-body]'),
      // ToolCard anchors (class "group ...") — locale-independent,
      // unlike the translated "Open tool" label.
      cardCount: document.querySelectorAll('main a.group').length,
      faqRegions: document.querySelectorAll('main [role="region"]').length,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
}

async function main() {
  if (IS_LOCAL && !existsSync(join(DIST, 'index.html'))) {
    console.error('ERROR: dist/index.html not found — run the production build first.');
    process.exit(2);
  }
  const { chromium } = loadPlaywright();

  let server = null;
  if (IS_LOCAL) {
    server = await startLocalServer();
    console.log(`Serving dist/ at ${BASE}`);
  } else {
    const isLocalhost = /^(https?:\/\/)?(localhost|127\.0\.0\.1)/.test(BASE_ARG);
    if (!isLocalhost && !(await relayUp())) {
      console.error(
        'ERROR: preview base needs the sandbox relay (127.0.0.1:18080) and it is down. ' +
          'Restart it with `nohup node relay.js` from ~/workspace/compressmypic/screenshot-tool.'
      );
      process.exit(2);
    }
  }

  const launchArgs = ['--no-sandbox', '--disable-dev-shm-usage'];
  if (!IS_LOCAL && !/^(https?:\/\/)?(localhost|127\.0\.0\.1)/.test(BASE_ARG)) {
    launchArgs.push('--proxy-server=http://127.0.0.1:18080');
  }
  const browser = await chromium.launch({ args: launchArgs });

  try {
    // ---- 1. Static structural sweep across ALL 17 locales (no browser).
    console.log('\n== all-locale static sweep ==');
    for (const locale of LOCALES) {
      const file = locale === 'en' ? join(DIST, 'index.html') : join(DIST, locale, 'index.html');
      let html;
      try {
        html = await readFile(file, 'utf8');
      } catch {
        check(`static ${locale} home exists`, false);
        continue;
      }
      const h1s = (html.match(/<h1/g) ?? []).length;
      const h2s = (html.match(/<h2/g) ?? []).length;
      // ToolCard anchors are locale-independent (the "Open tool" label
      // is translated, so it cannot be counted across locales).
      const cards = (html.match(/class="group flex flex-col justify-between rounded-2xl/g) ?? []).length;
      check(`static ${locale} home: 1 H1`, h1s === 1, `found ${h1s}`);
      check(`static ${locale} home: 7 H2s`, h2s === 7, `found ${h2s}`);
      check(`static ${locale} home: header+footer+search`, html.includes('<header') && html.includes('<footer') && html.includes('type="search"'));
      check(`static ${locale} home: 87 tool cards`, cards === 87, `found ${cards}`);
      check(`static ${locale} home: dark variants present`, html.includes('dark:'));
      check(`static ${locale} home: no legacy sections`, !html.includes('>Popular<') && !html.includes('id="metrics"'));
    }

    // ---- 2. Middleware 404/410 unit check.
    console.log('\n== middleware 404/410 ==');
    if (IS_LOCAL) {
      check('middleware 404/410 unit check', await runMiddlewareCheck());
    } else {
      console.log('SKIP middleware unit check (local dist only — run it after a local build)');
    }

    // ---- 3. Per-route static vs hydrated comparison.
    console.log('\n== static vs hydrated ==');
    const staticCtx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 800 } });
    const hydratedCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    for (const route of ROUTES) {
      const url = `${BASE}${route.path}`;
      const errors = [];
      const sPage = await staticCtx.newPage();
      await sPage.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await sPage.waitForTimeout(500);
      const s = await capture(sPage);
      await sPage.close();

      const hPage = await hydratedCtx.newPage();
      const failedUrls = [];
      hPage.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      hPage.on('requestfailed', (r) => failedUrls.push(r.url()));
      hPage.on('console', (m) => {
        if (m.type() !== 'error') return;
        const text = m.text();
        // AdSense allowlist (see header comment). A bare "Failed to load
        // resource" carries no URL, so it is allowlisted only when a
        // failed request to an AdSense host was observed on this page —
        // in the sandbox the AdSense script cannot load at all (no
        // direct egress; ERR_TUNNEL_CONNECTION_FAILED), which is
        // environmental, not a site error.
        if (CONSOLE_ALLOWLIST.test(text)) return;
        if (/Failed to load resource/i.test(text) && failedUrls.some((u) => CONSOLE_ALLOWLIST.test(u))) return;
        errors.push(`console: ${text}`);
      });
      await hPage.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      try {
        await hPage.waitForFunction(
          () => !document.querySelector('[data-prerendered-body]') && !!document.querySelector('h1'),
          { timeout: 30000 }
        );
      } catch {
        errors.push('mount timeout: static body never replaced');
      }
      await hPage.waitForTimeout(500);
      const h = await capture(hPage);

      check(`${route.label}: header+footer+search (static)`, s.hasHeader && s.hasFooter && s.hasSearchInput);
      check(`${route.label}: header+footer+search (hydrated)`, h.hasHeader && h.hasFooter && h.hasSearchInput);
      check(`${route.label}: 1 H1 both`, s.h1Count === 1 && h.h1Count === 1, `static ${s.h1Count} hydrated ${h.h1Count}`);
      check(`${route.label}: H1 text equal`, s.h1Text !== null && s.h1Text === h.h1Text, `static=${JSON.stringify(s.h1Text)} hydrated=${JSON.stringify(h.h1Text)}`);
      check(`${route.label}: H2 count equal`, s.h2Count === h.h2Count, `static ${s.h2Count} hydrated ${h.h2Count}`);
      check(`${route.label}: H3 count equal`, s.h3Count === h.h3Count, `static ${s.h3Count} hydrated ${h.h3Count}`);
      check(`${route.label}: main text equal`, s.mainText !== null && s.mainText === h.mainText, s.mainText === h.mainText ? '' : `static ${s.mainText?.length} chars, hydrated ${h.mainText?.length} chars`);
      check(`${route.label}: tool-card count equal`, s.cardCount === h.cardCount, `static ${s.cardCount} hydrated ${h.cardCount}`);
      check(`${route.label}: FAQ regions equal`, s.faqRegions === h.faqRegions, `static ${s.faqRegions} hydrated ${h.faqRegions}`);
      check(`${route.label}: static has prerendered marker`, s.hasPrerenderedBody);
      check(`${route.label}: hydrated marker gone`, !h.hasPrerenderedBody);
      check(`${route.label}: search placeholder equal`, s.searchPlaceholder !== null && s.searchPlaceholder === h.searchPlaceholder);
      check(`${route.label}: 0 console errors`, errors.length === 0, errors.slice(0, 2).join(' | '));
      check(`${route.label}: no overflow @1280`, !h.overflow, `scrollWidth ${h.scrollWidth} > ${h.innerWidth}`);
      await hPage.close();
    }
    await staticCtx.close();
    await hydratedCtx.close();

    // ---- 4. Overflow at 390px and 320px (hydrated home + tool; static home).
    console.log('\n== overflow 390/320 ==');
    for (const width of [390, 320]) {
      const ctx = await browser.newContext({ viewport: { width, height: 844 } });
      for (const route of [{ path: '/', label: 'home' }, { path: '/heat-index-calculator/', label: 'tool' }]) {
        const page = await ctx.newPage();
        await page.goto(`${BASE}${route.path}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(() => !document.querySelector('[data-prerendered-body]'), { timeout: 30000 }).catch(() => {});
        // Let the lazily-loaded tool chunk render before measuring:
        // the reference table only exists after it loads, and it is
        // exactly what must not overflow.
        await page.waitForTimeout(2000);
        const m = await capture(page);
        check(`overflow ${width}px hydrated ${route.label}`, !m.overflow, `scrollWidth ${m.scrollWidth} > ${m.innerWidth}`);
        await page.close();
      }
      await ctx.close();
      const sCtx = await browser.newContext({ javaScriptEnabled: false, viewport: { width, height: 844 } });
      for (const route of [{ path: '/', label: 'home' }, { path: '/heat-index-calculator/', label: 'tool' }]) {
        const sPage = await sCtx.newPage();
        await sPage.goto(`${BASE}${route.path}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        // Fonts settle after load and change text widths (long URLs in
        // the heat-index guide only overflow once the web font arrives).
        await sPage.waitForTimeout(1500);
        const sm = await capture(sPage);
        check(`overflow ${width}px static ${route.label}`, !sm.overflow, `scrollWidth ${sm.scrollWidth} > ${sm.innerWidth}`);
        await sPage.close();
      }
      await sCtx.close();
    }

    // ---- 5. Dark mode (system dark): .dark present, same H1, no overflow.
    console.log('\n== dark mode ==');
    const darkCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
    const darkPage = await darkCtx.newPage();
    await darkPage.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await darkPage.waitForFunction(() => !document.querySelector('[data-prerendered-body]'), { timeout: 30000 }).catch(() => {});
    const darkHtml = await darkPage.evaluate(() => document.documentElement.classList.contains('dark'));
    const darkH1 = await darkPage.evaluate(() => (document.querySelector('h1')?.textContent ?? '').replace(/\s+/g, ' ').trim());
    const darkM = await capture(darkPage);
    check('dark: .dark on <html>', darkHtml);
    check('dark: H1 matches light', darkH1.length > 0 && darkH1.includes('Free Online Tools'));
    check('dark: no overflow', !darkM.overflow, `scrollWidth ${darkM.scrollWidth}`);
    await darkPage.close();
    await darkCtx.close();

    // ---- 6. Functional spot checks (hydrated).
    console.log('\n== functional spot checks ==');
    const fCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const heat = await fCtx.newPage();
    await heat.goto(`${BASE}/heat-index-calculator/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await heat.waitForFunction(() => !document.querySelector('[data-prerendered-body]'), { timeout: 30000 });
    await heat.fill('#hi-temp', '100');
    await heat.fill('#hi-rh', '55');
    await heat.press('#hi-temp', 'Enter');
    let heatOk = false;
    try {
      await heat.waitForFunction(
        () => (document.querySelector('main')?.textContent ?? '').includes('123.6'),
        { timeout: 10000 }
      );
      heatOk = true;
    } catch { /* fall through */ }
    const heatText = await heat.evaluate(() => document.querySelector('main')?.textContent ?? '');
    check('heat-index 100F/55% -> 123.6F', heatOk, heatText.slice(0, 200));
    check('heat-index 100F/55% -> Danger', heatText.includes('Danger'));
    await heat.close();
    const roman = await fCtx.newPage();
    await roman.goto(`${BASE}/roman-numeral-converter/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await roman.waitForFunction(() => !document.querySelector('[data-prerendered-body]'), { timeout: 30000 });
    await roman.fill('input[placeholder="Enter a number (1–3999)"]', '2026');
    await roman.press('input[placeholder="Enter a number (1–3999)"]', 'Enter');
    let romanOk = false;
    try {
      await roman.waitForFunction(
        () => (document.querySelector('main')?.textContent ?? '').includes('MMXXVI'),
        { timeout: 10000 }
      );
      romanOk = true;
    } catch { /* fall through */ }
    check('roman 2026 -> MMXXVI', romanOk);
    await roman.close();
    const home = await fCtx.newPage();
    await home.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await home.waitForFunction(() => !document.querySelector('[data-prerendered-body]'), { timeout: 30000 });
    const homeText = await home.evaluate(() => document.querySelector('main')?.textContent ?? '');
    check('homepage shows 87 tools', homeText.includes('87'));
    await home.close();
    await fCtx.close();

    // ---- 7. Preview-only: real HTTP 404 / 410 statuses + static bodies.
    if (!IS_LOCAL) {
      console.log('\n== preview HTTP 404/410 ==');
      const res404 = await fetch(`${BASE}/__uf-guard-404-probe__/`);
      const body404 = await res404.text();
      check('preview 404 status', res404.status === 404, `got ${res404.status}`);
      check('preview 404 body is static 404 page', body404.includes('We couldn’t find that page.'));
      check('preview 404 body has no home hero', !body404.includes('Built for Speed and Privacy'));
      const res410 = await fetch(`${BASE}/blog/__uf-guard-gone-probe__/`);
      const body410 = await res410.text();
      check('preview 410 status', res410.status === 410, `got ${res410.status}`);
      check('preview 410 body is Gone page', body410.includes('>Page Gone</h1>'));
    } else {
      console.log('\nSKIP preview HTTP 404/410 (local server has no middleware — run with --base <preview-url>)');
    }
  } finally {
    await browser.close();
    if (server) server.close();
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    console.log('FAILED CHECKS:');
    for (const f of failures) console.log(`  - ${f}`);
    process.exit(1);
  }
  console.log('Static-shell guard: ALL PASS');
}

main().catch((error) => {
  console.error('GUARD ERROR:', error);
  process.exit(2);
});
