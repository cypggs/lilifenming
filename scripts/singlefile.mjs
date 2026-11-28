// 把 Vite 构建产物内联为单个 HTML（可直接 file:// 打开、随处发送）
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname;
const indexPath = join(dist, 'index.html');
if (!existsSync(indexPath)) {
  console.error('dist/index.html 不存在，请先 vite build');
  process.exit(1);
}
let html = readFileSync(indexPath, 'utf8');
const assetsDir = join(dist, 'assets');
const files = existsSync(assetsDir) ? readdirSync(assetsDir) : [];
for (const f of files) {
  const content = readFileSync(join(assetsDir, f), 'utf8');
  if (f.endsWith('.js')) {
    html = html.replace(new RegExp(`<script[^>]*src="\\./assets/${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*></script>`), `<script type="module">\n${content}\n</script>`);
  } else if (f.endsWith('.css')) {
    html = html.replace(new RegExp(`<link[^>]*href="\\./assets/${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`), `<style>\n${content}\n</style>`);
  }
}
// 清理残留的 modulepreload
html = html.replace(/<link rel="modulepreload"[^>]*>/g, '');
const out = join(dist, 'grain-therapy.html');
writeFileSync(out, html);
console.log('single file written:', out, (html.length / 1024).toFixed(1) + ' KB');
