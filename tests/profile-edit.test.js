const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('Business Profile fields are editable inputs with a Save profile button', () => {
  for (const id of ['u360-info-name', 'u360-info-company', 'u360-info-gstin', 'u360-info-phone']) {
    assert.match(indexHtml, new RegExp(`<input[^>]*id="${id}"`), id);
  }
  assert.match(indexHtml, /<textarea[^>]*id="u360-info-address"/);
  assert.match(indexHtml, /id="u360-btn-save-profile"[^>]*onclick="saveUser360Profile\(\)"/);
});

test('profile inputs and login email are prefilled from the loaded user on modal open', () => {
  assert.match(appJs, /emailInput\.value = user\.email \|\| '';/);
  for (const [id, prop] of [
    ['u360-info-name', 'fullName'],
    ['u360-info-company', 'companyName'],
    ['u360-info-gstin', 'gstin'],
    ['u360-info-phone', 'phone'],
    ['u360-info-address', 'businessAddress']
  ]) {
    assert.ok(appJs.includes(`['${id}', user.${prop}]`), `${id} prefilled from user.${prop}`);
  }
});

test('save sends only changed profile fields to the settings endpoint', () => {
  assert.match(appJs, /window\.saveUser360Profile = async function\(\)/);
  assert.match(appJs, /body: JSON\.stringify\(changed\)/);
  for (const field of ['full_name', 'company_name', 'gstin', 'phone', 'business_address']) {
    assert.ok(appJs.includes(`${field}: read(`), field);
  }
});

test('script cache version is bumped so browsers do not run stale app.js', () => {
  assert.ok(!indexHtml.includes('app.js?v=202612181726'));
  assert.match(indexHtml, /app\.js\?v=\d+/);
});
