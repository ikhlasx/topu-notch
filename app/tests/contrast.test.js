import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../ui/style.css', import.meta.url), 'utf8');
const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const lum = (c) => { const [r, g, b] = c.map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const on = rgb(css.match(/--on: (#\w{6})/)[1]), muted = rgb(css.match(/--muted: (#\w{6})/)[1]);
const pairs = [...css.matchAll(/\[data-page="(\w+)"\] \{ --a: (#\w{6}); --b: (#\w{6})/g)];

test('text on every page colour, and muted text over the glow, stays readable', () => {
  assert.equal(pairs.length, 10);
  for (const [, page, a, b] of pairs) for (const c of [rgb(a), rgb(b)]) {
    assert.ok(ratio(on, c) >= 4.5, `${page} button text ${ratio(on, c).toFixed(2)}`);
    // The glow is strongest (56%) below the panel's edge; text never sits on more than about half of that.
    assert.ok(ratio(muted, c.map((v) => v * 0.32)) >= 4.5, `${page} muted ${ratio(muted, c.map((v) => v * 0.32)).toFixed(2)}`);
  }
});
