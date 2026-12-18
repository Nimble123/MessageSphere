const { test } = require('node:test');
const assert = require('node:assert/strict');
const reports = require('../routes/reports');

test('trend: staff without can_view_campaigns is denied', () => {
  const built = reports.buildTrendQuery(
    { id: 5, role: 'user', is_team_member: true, parent_role: 'reseller', effective_user_id: 2, permissions: {} }, 7);
  assert.equal(built.denied, true);
});

test('trend: client scoped to own campaigns, scope in JOIN keeps empty days', () => {
  const built = reports.buildTrendQuery({ id: 9, role: 'user' }, 7);
  assert.equal(built.denied, false);
  assert.match(built.sql, /LEFT JOIN users u ON c\.user_id = u\.id AND TRUE AND \(c\.user_id = \$2\)/);
  assert.deepEqual(built.params, [7, 9]);
});

test('trend: reseller scoped to self + clients; admin unscoped', () => {
  const reseller = reports.buildTrendQuery({ id: 3, role: 'reseller' }, 7);
  assert.match(reseller.sql, /c\.user_id = \$2 OR u\.reseller_id = \$2/);
  const admin = reports.buildTrendQuery({ id: 1, role: 'admin' }, 7);
  assert.doesNotMatch(admin.sql, /c\.user_id = \$/);
  assert.deepEqual(admin.params, [7]);
});
