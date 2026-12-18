const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');

// Product decision (18 Dec 2026): light theme only. Dark mode caused
// contrast problems across the portal, so it was removed entirely.
test('dark mode is fully removed (no toggle, no theme storage, no dark CSS)', () => {
  for (const src of [indexHtml, appJs]) {
    assert.doesNotMatch(src, /data-theme/);
    assert.doesNotMatch(src, /ms-theme/);
    assert.doesNotMatch(src, /theme-toggle/);
    assert.doesNotMatch(src, /toggleTheme/);
    assert.doesNotMatch(src, /prefers-color-scheme/);
  }
  assert.match(indexHtml, /color-scheme:\s*light/);
});

test('metric values keep suffix smaller and on one line', () => {
  assert.match(indexHtml, /\.metric-value \.metric-suffix/);
  assert.match(appJs, /metric-suffix">Pending</);
  assert.match(appJs, /metric-suffix">Registered</);
});

test('auth tabs and topbar pills use theme tokens, not hardcoded white', () => {
  assert.match(indexHtml, /\.auth-tab\.active \{ background: var\(--surface\); color: var\(--text-primary\)/);
  assert.match(indexHtml, /\.credit-pill \{\n      background: var\(--surface-muted\)/);
});
