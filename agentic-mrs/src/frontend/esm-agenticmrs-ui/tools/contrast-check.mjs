/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// WCAG 2.2 contrast check for every Smoother colour pairing we use (docs/design/tokens.md 1.5).
// Reads src/styles/smoother/tokens.css directly (light :root block and the dark block),
// resolves var(), rgb(… / a) and color-mix(in srgb …), composites alpha over the real backdrop,
// prints a markdown table and exits 1 if any pair is below its minimum.
// Usage: node tools/contrast-check.mjs [--markdown] [--chart]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, '../src/styles/smoother/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function block(selectorStart) {
  const i = css.indexOf(selectorStart);
  if (i < 0) throw new Error(`block not found: ${selectorStart}`);
  const open = css.indexOf('{', i);
  let depth = 0;
  for (let j = open; j < css.length; j++) {
    if (css[j] === '{') depth++;
    if (css[j] === '}' && --depth === 0) return css.slice(open + 1, j);
  }
  throw new Error('unbalanced');
}
function decls(body) {
  const out = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const light = decls(block(':root {'));
const dark = { ...light, ...decls(block(":root[data-amrs-auto-theme][data-theme='dark']")) };

// colours are [r, g, b, a] with r,g,b in 0..255 and a in 0..1 (straight alpha)
function parse(value, vars, depth = 0) {
  if (depth > 20) throw new Error('var loop');
  const v = value.trim();
  if (v === 'transparent') return [0, 0, 0, 0];
  let m = v.match(/^var\((--[\w-]+)\)$/);
  if (m) return parse(vars[m[1]], vars, depth + 1);
  m = v.match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map((k) => parseInt(m[1].slice(k, k + 2), 16)).concat(1);
  m = v.match(/^rgb\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+))?\s*\)$/);
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  m = v.match(/^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%\s*,\s*(.+)\)$/);
  if (m) {
    const a = parse(m[1], vars, depth + 1);
    const b = parse(m[3], vars, depth + 1);
    const p = +m[2] / 100;
    // CSS color-mix uses premultiplied alpha
    const alpha = a[3] * p + b[3] * (1 - p);
    if (alpha === 0) return [0, 0, 0, 0];
    const ch = [0, 1, 2].map((k) => (a[k] * a[3] * p + b[k] * b[3] * (1 - p)) / alpha);
    return [...ch, alpha];
  }
  throw new Error(`cannot parse colour: ${v}`);
}
const over = (fg, bg) => [0, 1, 2].map((k) => fg[k] * fg[3] + bg[k] * (1 - fg[3])).concat(1);
const lum = (c) => {
  const [r, g, b] = c.slice(0, 3).map((x) => {
    const s = x / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

// [foreground token, background token (composited over --bg if translucent), minimum, use]
const TEXT = 4.5;
const UI = 3;
const PAIRS = [
  ['--ink', '--bg', TEXT, 'Body text on page'],
  ['--ink', '--surface', TEXT, 'Body text on cards'],
  ['--ink-2', '--surface', TEXT, 'Secondary text on cards'],
  ['--ink-2', '--bg', TEXT, 'Secondary text on page'],
  ['--ink-3', '--surface', TEXT, 'Labels, units on cards'],
  ['--ink-3', '--bg', TEXT, 'Labels on page'],
  ['--ink-3', '--surface-2', TEXT, 'Placeholder in fields'],
  ['--ink', '--surface-2', TEXT, 'Text in sand wells, chips, fields'],
  ['--ink-2', '--surface-2', TEXT, 'Neutral alert word, chip text'],
  ['--ink', '--surface-3', TEXT, 'Selected well text'],
  ['--ink', '--glass-bg-strong', TEXT, 'Text on glass bars (strong)'],
  ['--ink', '--glass-bg', TEXT, 'Text on glass header'],
  ['--accent-ink', '--bg', TEXT, 'Links on page'],
  ['--accent-ink', '--surface', TEXT, 'Links / ghost buttons on cards'],
  ['--on-accent', '--accent', TEXT, 'Primary button label'],
  ['--on-accent', '--accent-hover', TEXT, 'Primary button hover'],
  ['--on-accent', '--accent-press', TEXT, 'Primary button pressed'],
  ['--on-moss', '--moss', TEXT, 'Moss (selected chip) label'],
  ['--ink', '--moss-soft', TEXT, 'Tertiary button label'],
  ['--danger', '--danger-soft', TEXT, 'Alert critical: word + badge text'],
  ['--ink', '--danger-soft', TEXT, 'Alert critical: body text'],
  ['--warning', '--warning-soft', TEXT, 'Alert warning: word + badge text'],
  ['--ink', '--warning-soft', TEXT, 'Alert warning: body text'],
  ['--info', '--info-soft', TEXT, 'Alert info: word + badge text'],
  ['--ink', '--info-soft', TEXT, 'Alert info: body text'],
  ['--success', '--success-soft', TEXT, 'Alert success: word + badge text'],
  ['--ink', '--success-soft', TEXT, 'Alert success: body text'],
  ['--danger', '--surface', TEXT, 'Critical text on cards (inline errors)'],
  ['--danger', '--bg', UI, 'Critical icon / tile ring on page'],
  ['--warning', '--surface', UI, 'Abnormal icon on cards'],
  ['--success', '--surface', UI, 'Normal icon on cards'],
  ['--focus', '--bg', UI, 'Focus ring on page'],
  ['--focus', '--surface', UI, 'Focus ring on cards'],
  ['--accent', '--surface', UI, 'Primary button edge on cards'],
  ['--field-edge', '--surface-2', UI, 'Input boundary vs field fill'],
  ['--field-edge', '--surface', UI, 'Input boundary vs card'],
  ['--glow-ink', '--glow-2', TEXT, 'Hero glow card: big number, title'],
  ['--glow-ink-2', '--glow-2', TEXT, 'Hero glow card: labels, meta'],
  ['--glow-bar-now', '--glow-2', UI, 'Hero glow card: today bar'],
];

function run(name, vars) {
  const bg = parse(vars['--bg'], vars);
  return PAIRS.map(([f, b, min, use]) => {
    const back = over(parse(vars[b], vars), bg);
    const fore = over(parse(vars[f], vars), back);
    const r = ratio(fore, back);
    return { theme: name, f, b, min, use, r, ok: r >= min };
  });
}

// TASK-0028: inside a patient chart the page is --bg-chart (shell.scss swaps --bg); every pair must hold there too.
const chart = (vars) => ({ ...vars, '--bg': vars['--bg-chart'], '--bg-glow': vars['--bg-chart-glow'] });
const rows = [...run('light', light), ...run('dark', dark)];
const chartRows = [...run('light', chart(light)), ...run('dark', chart(dark))];
const byPair = new Map();
for (const r of rows) {
  const k = `${r.f}|${r.b}`;
  byPair.set(k, { ...(byPair.get(k) ?? r), [r.theme]: r });
}
console.log('| Foreground | Background | Use | Min | Light | Dark |');
console.log('|---|---|---|---|---|---|');
for (const v of byPair.values()) {
  const cell = (x) => `${x.r.toFixed(2)}:1${x.ok ? '' : ' **FAIL**'}`;
  console.log(`| \`${v.f}\` | \`${v.b}\` | ${v.use} | ${v.min}:1 | ${cell(v.light)} | ${cell(v.dark)} |`);
}
if (process.argv.includes('--chart')) {
  console.log('\nPatient chart page (--bg = --bg-chart):\n');
  console.log('| Foreground | Background | Use | Min | Light | Dark |');
  console.log('|---|---|---|---|---|---|');
  const cp = new Map();
  for (const r of chartRows) {
    const k = `${r.f}|${r.b}`;
    cp.set(k, { ...(cp.get(k) ?? r), [r.theme]: r });
  }
  const cell = (x) => `${x.r.toFixed(2)}:1${x.ok ? '' : ' **FAIL**'}`;
  for (const v of cp.values()) {
    console.log(`| \`${v.f}\` | \`${v.b}\` | ${v.use} | ${v.min}:1 | ${cell(v.light)} | ${cell(v.dark)} |`);
  }
}
const fails = [...rows, ...chartRows].filter((r) => !r.ok);
console.error(fails.length ? `contrast: ${fails.length} pair(s) below minimum` : `contrast: all ${rows.length + chartRows.length} pairs pass (incl. patient chart page)`);
process.exit(fails.length ? 1 : 0);
