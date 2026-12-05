// scripts/check-middleware-404.ts
//
// Unit check for the middleware 404/410 static-body swap
// (functions/_middleware.ts — SSR-flash fix, Option B, 2026-12-05).
// Applies the exported notFoundMain()/replaceMainBody() helpers to the
// real built home shell (dist/index.html) and asserts the swapped body
// is a real 404/Gone page with the site chrome — not the homepage.
//
// Run: ./node_modules/.bin/tsx scripts/check-middleware-404.ts
// (also run automatically by scripts/check-static-shell.mjs).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { notFoundMain, replaceMainBody } from '../functions/_middleware';

const failures: string[] = [];
function check(name: string, ok: boolean): void {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failures.push(name);
}

const shell = readFileSync(join(process.cwd(), 'dist', 'index.html'), 'utf8');

function mainOf(html: string): string {
  const m = html.match(/<main[^>]*>([\s\S]*?)<\/main>/);
  return m ? m[1] : '';
}

// 404 swap.
const swapped404 = replaceMainBody(shell, notFoundMain(false));
check('404: main block found and swapped', swapped404 !== shell);
const main404 = mainOf(swapped404);
check('404: H1 is the 404 heading', main404.includes('We couldn’t find that page.'));
check('404: eyebrow present', main404.includes('404 · Not Found'));
check('404: description present', main404.includes('Search below or browse our categories'));
check('404: no home hero H1', !main404.includes('Built for Speed and Privacy'));
check('404: no home tool cards', !main404.includes('Open tool'));
check('404: search input present', main404.includes('Search tools or categories'));
check('404: Return Home button', main404.includes('Return Home'));
check('404: Browse Directory button', main404.includes('Browse Directory'));
check('404: 7 category cards', (main404.match(/\/category\//g) ?? []).length === 7);
check('404: header kept', swapped404.includes('<header'));
check('404: footer kept', swapped404.includes('<footer'));
check('404: main keeps prerendered marker', swapped404.includes('data-prerendered-body="true"'));

// 410 swap.
const swapped410 = replaceMainBody(shell, notFoundMain(true));
check('410: main block found and swapped', swapped410 !== shell);
const main410 = mainOf(swapped410);
check('410: H1 is the Gone heading', main410.includes('>Page Gone</h1>'));
check('410: eyebrow present', main410.includes('410 Gone'));
check('410: description present', main410.includes('This blog page was removed'));
check('410: no home hero H1', !main410.includes('Built for Speed and Privacy'));
check('410: no home tool cards', !main410.includes('Open tool'));

// Fallback: no <main> block -> input unchanged (caller uses H1 rewrite).
check(
  'fallback: unchanged when no main block',
  replaceMainBody('<html><body>hi</body></html>', notFoundMain(false)) ===
    '<html><body>hi</body></html>'
);

if (failures.length > 0) {
  console.error(`\n${failures.length} middleware 404/410 check(s) FAILED`);
  process.exit(1);
}
console.log('\nMiddleware 404/410 checks: all PASS');
