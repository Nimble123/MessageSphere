// Regression tests for the staff-role bypass + public uploads fixes.
// Team members must be scoped by their parent organization's role/id,
// never by their own 'user' role (which previously skipped reseller
// ownership checks and balance deduction in credits/impersonation).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { getEffectiveRole, isRootAdmin } = require('../middleware/auth');

test('effective role: reseller staff acts as reseller, not as plain user', () => {
  const staff = { role: 'user', is_team_member: true, parent_role: 'reseller', parent_user_id: 10, effective_user_id: 10 };
  assert.equal(getEffectiveRole(staff), 'reseller');
});

test('effective role: admin staff acts as admin but is not root admin', () => {
  const staff = { role: 'user', is_team_member: true, parent_role: 'admin', parent_user_id: 1, effective_user_id: 1 };
  assert.equal(getEffectiveRole(staff), 'admin');
  assert.equal(isRootAdmin(staff), false);
});

test('effective role: account owners keep their own role', () => {
  assert.equal(getEffectiveRole({ role: 'admin', is_team_member: false }), 'admin');
  assert.equal(isRootAdmin({ role: 'admin', is_team_member: false }), true);
  assert.equal(getEffectiveRole({ role: 'reseller', is_team_member: false }), 'reseller');
  assert.equal(getEffectiveRole({ role: 'user', is_team_member: false }), 'user');
  assert.equal(getEffectiveRole(null), null);
  assert.equal(isRootAdmin(null), false);
});

test('uploads directory is not served as public static assets', () => {
  const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.equal(/app\.use\(\s*['"]\/uploads['"]\s*,\s*express\.static/.test(serverSrc), false,
    'server.js must not expose /uploads publicly; files go through authenticated /api/campaigns/files');
});

test('public logo/favicon routes only serve referenced branding files', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'resellers.js'), 'utf8');
  assert.match(src, /WHERE logo_url = \$1/);
  assert.match(src, /WHERE favicon_url = \$1/);
});

test('impersonation is blocked for all team/staff accounts', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'users.js'), 'utf8');
  const impersonateBlock = src.slice(src.indexOf("router.post('/:id/impersonate'"));
  assert.match(impersonateBlock, /if \(req\.user\.is_team_member\) \{/);
});
