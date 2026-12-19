const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const resellersRoute = fs.readFileSync(path.join(root, 'routes/resellers.js'), 'utf8');

// The live Render service is "marketing" (marketing-k3pp.onrender.com).
// The old default target sent resellers to add a CNAME that never resolves
// to this portal, so it must not come back anywhere.
test('default CNAME target is the actual Render service, env override kept', () => {
  for (const src of [indexHtml, appJs, resellersRoute]) {
    assert.doesNotMatch(src, /messagesphere\.onrender\.com/);
    assert.match(src, /marketing-k3pp\.onrender\.com/);
  }
  assert.match(resellersRoute, /process\.env\.APP_CNAME_TARGET \|\| 'marketing-k3pp\.onrender\.com'/);
});

test('DNS box Host value has an id the script can update', () => {
  assert.match(indexHtml, /Host:<\/span> <strong id="brand-cname-host-code">portal<\/strong>/);
  assert.match(appJs, /brandFields\.custom_domain\.addEventListener\('input', updateBrandCnameHost\)/);
  // Profile load must refresh it too, for an already-saved domain.
  assert.match(appJs, /Object\.entries\(brandFields\)[\s\S]*?updateBrandCnameHost\(\);/);
});

test('updateBrandCnameHost shows first label, portal example when empty/invalid', () => {
  const fnMatch = appJs.match(/function updateBrandCnameHost\(\) \{[\s\S]*?\n\}/);
  assert.ok(fnMatch, 'updateBrandCnameHost function found in app.js');

  const hostEl = { textContent: '' };
  const brandFields = { custom_domain: { value: '' } };
  const fakeDocument = { getElementById: () => hostEl };
  const updateBrandCnameHost = new Function(
    'brandFields', 'document',
    `${fnMatch[0]}; return updateBrandCnameHost;`
  )(brandFields, fakeDocument);

  const cases = [
    ['marketing.aption.in', 'marketing'],
    ['https://hub.example.com/some/path', 'hub'],
    ['Portal.Example.COM', 'portal'],
    ['', 'portal'],
    ['.aption.in', 'portal'],
    ['mar keting.aption.in', 'portal'],
    ['-bad.example.com', 'portal']
  ];
  for (const [input, expected] of cases) {
    brandFields.custom_domain.value = input;
    updateBrandCnameHost();
    assert.equal(hostEl.textContent, expected, `input ${JSON.stringify(input)}`);
  }
});
