const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('Chunk 5 mobile tables: card layout only inside the small-screen media query', () => {
  const mediaStart = indexHtml.indexOf('UX Phase 2 Chunk 5: mobile tables');
  assert.ok(mediaStart > -1, 'chunk 5 mobile table CSS block exists');
  const block = indexHtml.slice(mediaStart, indexHtml.indexOf('</style>', mediaStart));
  assert.match(block, /@media \(max-width: 640px\)/);
  assert.match(block, /table tbody tr \{[^}]*display: block/);
  assert.match(block, /content: attr\(data-label\)/);
  assert.match(block, /min-width: 0 !important/, 'inline table min-widths are overridden on mobile');
  assert.match(block, /td\[colspan\]/, 'empty/loading rows span the card without a label');
});

test('Chunk 5 mobile tables: labels are copied from each table header row', () => {
  assert.match(appJs, /function applyMobileTableLabels\(\)/);
  assert.match(appJs, /querySelectorAll\('thead th'\)/);
  assert.match(appJs, /setAttribute\('data-label', headers\[col\]\)/);
  assert.match(appJs, /MutationObserver/, 'rows rendered later are labelled too');
});

test('Chunk 5 sidebar drawer: toggle, backdrop, nav tap, Escape and resize all close it', () => {
  assert.match(appJs, /window\.openMobileSidebar/);
  assert.match(appJs, /window\.closeMobileSidebar/);
  assert.match(appJs, /sidebarMobileBackdrop\.addEventListener\('click'/);
  assert.match(appJs, /if \(window\.innerWidth <= 768\) \{\s*window\.closeMobileSidebar\(\);/);
  assert.match(appJs, /e\.key === 'Escape'\) window\.closeMobileSidebar\(\)/);
  assert.match(appJs, /window\.innerWidth > 768\) window\.closeMobileSidebar\(\)/);
  assert.match(indexHtml, /body\.sidebar-open \{ overflow: hidden; \}/);
});

test('Chunk 5 lazy libraries: xlsx and chart.js are not loaded with the page', () => {
  assert.doesNotMatch(indexHtml, /<script[^>]+xlsx\.full\.min\.js/);
  assert.doesNotMatch(indexHtml, /<script[^>]+chart\.umd\.min\.js/);
  assert.match(indexHtml, /<script[^>]+lucide@0\.344\.0/, 'lucide stays upfront to avoid icon flash');
});

test('Chunk 5 lazy libraries: loader caches, keeps SRI, and clears cache on failure', () => {
  assert.match(appJs, /function loadLazyLibrary\(name\)/);
  assert.match(appJs, /xlsx@0\.18\.5\/dist\/xlsx\.full\.min\.js/);
  assert.match(appJs, /chart\.js@4\.4\.1\/dist\/chart\.umd\.min\.js/);
  assert.match(appJs, /script\.integrity = lib\.integrity/);
  assert.match(appJs, /if \(lazyLibraryPromises\[name\]\) return lazyLibraryPromises\[name\];/);
  assert.match(appJs, /delete lazyLibraryPromises\[name\];/);
});

test('Chunk 5 lazy libraries: every xlsx/chart use is guarded with a clear error', () => {
  assert.match(appJs, /ensureXlsxLibrary\(\)\.then/);
  assert.match(appJs, /Excel Reader Unavailable/);
  assert.match(appJs, /The Excel reader could not be loaded/);
  assert.match(appJs, /ensureChartLibrary\(\)\s*\.then\(\(\) => renderDashboardCharts/);
  assert.match(appJs, /Charts Unavailable/);
  assert.doesNotMatch(appJs, /Excel parser library is initializing/);
});

test('Chunk 5 helpers split: helpers.js loads before app.js, each helper defined once', () => {
  const helpersAt = indexHtml.indexOf('helpers.js?v=');
  const appAt = indexHtml.indexOf('app.js?v=');
  assert.ok(helpersAt > -1 && appAt > helpersAt, 'helpers.js script tag comes before app.js');
  const helpersJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'helpers.js'), 'utf8');
  for (const name of ['escapeHtml', 'sanitizeUrl', 'sanitizePhoneNumber',
    'formatLiveMessagePreview', 'validateCtaRules', 'formatCampaignAlertChannel', 'getStatusBadge']) {
    assert.match(helpersJs, new RegExp(`^function ${name}\\(`, 'm'), `${name} is in helpers.js`);
    assert.doesNotMatch(appJs, new RegExp(`^function ${name}\\(`, 'm'), `${name} is not duplicated in app.js`);
  }
});

test('Chunk 5 helpers split: extracted helpers behave identically', () => {
  const vm = require('node:vm');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'helpers.js'), 'utf8'), ctx);
  assert.equal(ctx.escapeHtml('<b>&"'), '&lt;b&gt;&amp;&quot;');
  assert.equal(ctx.sanitizeUrl('javascript:alert(1)'), '#');
  assert.equal(ctx.sanitizePhoneNumber('9876543210'), '919876543210');
  assert.equal(ctx.sanitizePhoneNumber('123'), null);
  assert.match(ctx.formatLiveMessagePreview('Hi {name}'), /Rahul Sharma/);
  assert.match(ctx.validateCtaRules({ text: 'hi', urlLink: 'http://example.com' }), /https/);
  assert.equal(ctx.formatCampaignAlertChannel('dp_cta', 'whatsapp'), 'WhatsApp DP+CTA');
  assert.match(ctx.getStatusBadge('Completed'), /badge-completed/);
});
