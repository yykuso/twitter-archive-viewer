// tsc の出力 (web/build/) と静的ファイルから web/dist/ を作る (Node 組み込みのみ)。
// JS と CSS は中身のハッシュを含む assets/<hash>/ に置く。モジュール同士は相対 import なので、
// どれか 1 つでも変われば全ファイルの URL が変わり、新旧が混ざらない。
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const buildDir = join(web, 'build');
const outDir = join(web, 'dist');

const replaceOnce = (html: string, from: string, to: string): string => {
  if (html.split(from).length !== 2) throw new Error(`web/index.html に ${from} がちょうど 1 つ必要です`);
  return html.replace(from, to);
};

copyFileSync(join(web, 'style.css'), join(buildDir, 'style.css'));

const files = readdirSync(buildDir, { recursive: true, encoding: 'utf8' })
  .map((f) => join(buildDir, f))
  .filter((f) => statSync(f).isFile())
  .map((f) => ({ path: f, name: relative(buildDir, f).replaceAll('\\', '/') }))
  .sort((a, b) => (a.name < b.name ? -1 : 1));
const hash = createHash('sha256');
for (const f of files) hash.update(f.name).update('\0').update(readFileSync(f.path)).update('\0');
const base = `/assets/${hash.digest('hex').slice(0, 12)}`;

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
cpSync(buildDir, join(outDir, base), { recursive: true });
rmSync(buildDir, { recursive: true, force: true });
copyFileSync(join(web, 'icon.svg'), join(outDir, 'icon.svg'));

const html = readFileSync(join(web, 'index.html'), 'utf8');
writeFileSync(
  join(outDir, 'index.html'),
  replaceOnce(replaceOnce(html, '"/style.css"', `"${base}/style.css"`), '"/web/src/main.js"', `"${base}/web/src/main.js"`),
);
console.log(`web/dist を作成しました (${files.length} ファイル → ${base}/)`);
