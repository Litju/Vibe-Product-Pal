/**
 * Builds every Atelier redesign board into ../svg/*.svg and ../index.html.
 *
 *   node design/redesign/generator/build.mjs [filter]
 *
 * Needs Node 24 and a Python with fontTools + brotli (PYTHON env var, default
 * `python3`) to subset the embedded fonts to each board's glyphs, so every
 * SVG renders identically on any machine with no network or installed fonts.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beginDoc, endDoc, esc } from './lib/svg.mjs';
import { css, defs } from './lib/defs.mjs';
import { BOARDS } from './screens/index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'svg');
mkdirSync(outDir, { recursive: true });
const filter = process.argv[2];

const FACES = {
  sans: { family: 'Inter', style: 'normal', weight: '100 900' },
  serif: { family: 'EB Garamond', style: 'normal', weight: '400 800' },
  serifItalic: { family: 'EB Garamond', style: 'italic', weight: '400 800' },
  mono: { family: 'JetBrains Mono', style: 'normal', weight: '100 800' },
};

const rendered = [];
for (const board of BOARDS) {
  if (filter && !board.file.includes(filter)) continue;
  beginDoc(board.file);
  const body = board.render();
  const doc = endDoc();
  rendered.push({ board, body, glyphs: doc.glyphs });
}

const jobs = rendered.flatMap(({ board, glyphs }) =>
  Object.entries(glyphs)
    .filter(([, set]) => set.size > 0)
    .map(([font, set]) => ({ key: `${board.file}|${font}`, font, text: [...set].join('') })),
);
const subsets = JSON.parse(
  execFileSync(process.env.PYTHON ?? 'python3', [join(here, 'fonttool.py'), 'subset'], {
    input: JSON.stringify(jobs),
    maxBuffer: 256 * 1024 * 1024,
  }).toString(),
);

for (const { board, body, glyphs } of rendered) {
  const faces = Object.keys(glyphs)
    .filter((font) => glyphs[font].size > 0)
    .map((font) => {
      const f = FACES[font];
      return `@font-face{font-family:'${f.family}';font-style:${f.style};font-weight:${f.weight};font-display:block;src:url(data:font/woff2;base64,${subsets[`${board.file}|${font}`]}) format('woff2')}`;
    })
    .join('\n');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${board.width}" height="${board.height}" viewBox="0 0 ${board.width} ${board.height}" role="img" aria-labelledby="t d" xml:space="preserve">
<title id="t">${esc(`VibeProductPal · Atelier redesign — ${board.title}`)}</title>
<desc id="d">${esc(board.description ?? board.title)}</desc>
<style>${faces}</style>${css}${defs()}
${body}
</svg>
`;
  writeFileSync(join(outDir, `${board.file}.svg`), svg);
  process.stdout.write(`  ${board.file}.svg  ${(svg.length / 1024).toFixed(0)} KB\n`);
}

if (!filter) {
  const groups = [...new Set(BOARDS.map((b) => b.group))];
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>VibeProductPal · Atelier redesign</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  @font-face{font-family:'EB Garamond';font-weight:400 800;src:url(generator/fonts/eb-garamond.woff2) format('woff2')}
  @font-face{font-family:'Inter';font-weight:100 900;src:url(generator/fonts/inter.woff2) format('woff2')}
  @font-face{font-family:'JetBrains Mono';font-weight:100 800;src:url(generator/fonts/jetbrains-mono.woff2) format('woff2')}
  body{margin:0;background:#0b0a09;color:#eee8de;font:14px/1.5 Inter,system-ui,sans-serif}
  header{padding:56px 64px 24px;max-width:1200px}
  h1{font:400 44px/1.1 'EB Garamond',Garamond,Georgia,serif;margin:0 0 12px;letter-spacing:-.6px}
  h2{font:500 22px/1.2 'EB Garamond',Garamond,Georgia,serif;margin:48px 64px 16px;color:#eee8de}
  p{color:#9d958a;margin:0;max-width:720px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:28px;padding:0 64px}
  a{color:inherit;text-decoration:none}
  figure{margin:0;background:#100f0e;border:1px solid rgba(236,228,216,.075);border-radius:14px;overflow:hidden;transition:transform .24s cubic-bezier(.16,1,.3,1),border-color .16s}
  figure:hover{transform:translateY(-3px);border-color:rgba(236,228,216,.22)}
  figure img{display:block;width:100%;height:auto;background:#050504}
  figcaption{padding:12px 16px;display:flex;justify-content:space-between;gap:12px;font-weight:500}
  figcaption span{color:#9d958a;font:12px 'JetBrains Mono',ui-monospace,monospace}
  footer{padding:64px;color:#5f5a53}
</style></head><body>
<header><h1>Atelier</h1><p>The VibeProductPal redesign: every screen, component and state, drawn as SVG. Open any board for its full size; boards respond to hover and animate when opened directly.</p></header>
${groups
  .map(
    (group) => `<h2>${esc(group)}</h2><section class="grid">${BOARDS.filter((b) => b.group === group)
      .map((b) => `<a href="svg/${b.file}.svg"><figure><img loading="lazy" src="svg/${b.file}.svg" alt="${esc(b.title)}"><figcaption><strong>${esc(b.title)}</strong><span>${b.file}.svg</span></figcaption></figure></a>`)
      .join('')}</section>`,
  )
  .join('\n')}
<footer>Generated by design/redesign/generator/build.mjs</footer>
</body></html>
`;
  writeFileSync(join(here, '..', 'index.html'), html);
  process.stdout.write(`  index.html  (${BOARDS.length} boards)\n`);
}
