// Build a single self-contained HTML file: dist/index.html
// - bundles src/main.js (three.js stays external, resolved by the import map)
// - inlines src/ui/styles.css
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const result = await build({
  entryPoints: ['src/main.js'],
  bundle: true,
  format: 'esm',
  minify: true,
  write: false,
  target: 'es2020',
  external: ['three', 'three/addons/*'],
  legalComments: 'none',
});
const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = readFileSync('src/ui/styles.css', 'utf8');
let html = readFileSync('src/index.html', 'utf8');

const cssTag = /<link rel="stylesheet" href="\.\/ui\/styles\.css">/;
const jsTag = /<script type="module" src="\.\/main\.js"><\/script>/;
if (!cssTag.test(html) || !jsTag.test(html)) throw new Error('index.html placeholders not found');
html = html.replace(cssTag, () => `<style>\n${css}\n</style>`);
html = html.replace(jsTag, () => `<script type="module">\n${js}\n</script>`);

mkdirSync('dist', { recursive: true });
writeFileSync('dist/index.html', html);
console.log(`dist/index.html  ${(html.length / 1024).toFixed(1)} KB`);
