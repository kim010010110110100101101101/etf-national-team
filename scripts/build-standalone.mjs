#!/usr/bin/env node
// Build a single-file, fully offline view of the dashboard.
// Usage: node scripts/build-standalone.mjs [output.html]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = path.join(ROOT, 'docs');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, '国家队宽基ETF_展示页.html'));

const html = fs.readFileSync(path.join(DOCS, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(DOCS, 'assets/style.css'), 'utf8');
// The same dependency order as the ES modules. All module-level names are unique.
const app = ['navigation','finance','margin','history','research','monitor','app'].map(name => {
  const js = fs.readFileSync(path.join(DOCS, 'assets', name + '.js'), 'utf8');
  return js.replace(/^import .* from '.*';$/gm, '').replace(/^export /gm, '');
}).join('\n');
const index = JSON.parse(fs.readFileSync(path.join(DOCS, 'data/index.json'), 'utf8'));
const etfs = {};
for (const e of index.etfs) {
  etfs[e.code] = JSON.parse(fs.readFileSync(path.join(DOCS, 'data/etf', e.code + '.json'), 'utf8'));
}

if (css.includes('</style')) throw new Error('style.css contains </style');
if (app.includes('</script')) throw new Error('app.js contains </script');

const cssTag = (html.match(/<link rel="stylesheet" href="\.\/assets\/style\.css(?:\?[^"]*)?">/) || [])[0];
const scriptTag = (html.match(/<script type="module" src="\.\/assets\/app\.js(?:\?[^"]*)?"><\/script>/) || [])[0];
if (!html.includes(cssTag)) throw new Error('CSS tag not found');
if (!html.includes(scriptTag)) throw new Error('script tag not found');

const payload = JSON.stringify({ index, etfs }).replace(/</g, '\\u003c');
const inlineDataTag = '<script>window.__ETF_INLINE_DATA__ = ' + payload + ';</script>';
let view = html.replace(cssTag, () => '<style>\n' + css + '\n</style>');
view = view.replace(scriptTag, () => inlineDataTag + '\n<script type="module">\n' + app + '\n</script>');
view = view.replace('</title>', ' · 单文件离线版</title>');

fs.writeFileSync(OUT, view);
console.log('standalone', path.relative(ROOT, OUT), (Buffer.byteLength(view) / 1024).toFixed(0) + 'KB', 'etfs', Object.keys(etfs).length);
