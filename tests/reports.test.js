const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseCampaignReportFilters,
  buildCampaignReportQueries
} = require('../routes/reports');

test('Campaign report filters: defaults and valid ranges', () => {
  assert.deepEqual(parseCampaignReportFilters({}), { from: null, to: null, channel: 'all' });
  assert.deepEqual(
    parseCampaignReportFilters({ from: '2026-12-01', to: '2026-12-18', channel: 'WhatsApp' }),
    { from: '2026-12-01', to: '2026-12-18', channel: 'whatsapp' }
  );
  assert.deepEqual(
    parseCampaignReportFilters({ channel: 'sms' }),
    { from: null, to: null, channel: 'sms' }
  );
});

test('Campaign report filters: invalid input is rejected', () => {
  assert.match(parseCampaignReportFilters({ from: '18-12-2026' }).error, /start date/i);
  assert.match(parseCampaignReportFilters({ from: '2026-02-30' }).error, /start date/i);
  assert.match(parseCampaignReportFilters({ to: 'not-a-date' }).error, /end date/i);
  assert.match(
    parseCampaignReportFilters({ from: '2026-12-18', to: '2026-12-01' }).error,
    /on or before/i
  );
  assert.match(parseCampaignReportFilters({ channel: 'email' }).error, /channel/i);
});

test('Campaign report scope: admin sees all campaigns, no tenant parameter', () => {
  const built = buildCampaignReportQueries(
    { id: 1, role: 'admin' },
    { from: null, to: null, channel: 'all' }
  );
  assert.equal(built.denied, false);
  assert.deepEqual(built.params, []);
  assert.doesNotMatch(built.listSql, /c\.user_id = \$/);
  assert.doesNotMatch(built.listSql, /reseller_id/);
});

test('Campaign report scope: reseller sees own plus client campaigns', () => {
  const built = buildCampaignReportQueries(
    { id: 7, role: 'reseller' },
    { from: null, to: null, channel: 'all' }
  );
  assert.equal(built.denied, false);
  assert.deepEqual(built.params, [7]);
  assert.match(built.listSql, /\(c\.user_id = \$1 OR u\.reseller_id = \$1\)/);
  assert.match(built.summarySql, /\(c\.user_id = \$1 OR u\.reseller_id = \$1\)/);
});

test('Campaign report scope: client sees only their own campaigns', () => {
  const built = buildCampaignReportQueries(
    { id: 42, role: 'user' },
    { from: null, to: null, channel: 'all' }
  );
  assert.equal(built.denied, false);
  assert.deepEqual(built.params, [42]);
  assert.match(built.listSql, /WHERE c\.user_id = \$1/);
  assert.doesNotMatch(built.listSql, /reseller_id/);
});

test('Campaign report scope: staff act in parent scope and need campaign permission', () => {
  const staffOfReseller = {
    id: 99,
    role: 'user',
    is_team_member: true,
    parent_role: 'reseller',
    effective_user_id: 7,
    permissions: { can_view_campaigns: true }
  };
  const built = buildCampaignReportQueries(staffOfReseller, { from: null, to: null, channel: 'all' });
  assert.equal(built.denied, false);
  assert.deepEqual(built.params, [7], 'staff query is scoped to the parent account, not the staff login');
  assert.match(built.listSql, /u\.reseller_id = \$1/);

  const staffWithoutPermission = {
    ...staffOfReseller,
    permissions: { can_view_campaigns: false }
  };
  assert.equal(
    buildCampaignReportQueries(staffWithoutPermission, { from: null, to: null, channel: 'all' }).denied,
    true
  );
  assert.equal(
    buildCampaignReportQueries({ ...staffOfReseller, permissions: null }, { from: null, to: null, channel: 'all' }).denied,
    true
  );
});

test('Campaign report queries: date range and channel clauses are parameterised', () => {
  const built = buildCampaignReportQueries(
    { id: 42, role: 'user' },
    { from: '2026-12-01', to: '2026-12-18', channel: 'sms' }
  );
  assert.deepEqual(built.params, [42, '2026-12-01', '2026-12-18']);
  assert.match(built.listSql, /\(c\.channel_type = 'sms' OR c\.campaign_type = 'gsm_sms'\)/);
  assert.match(built.listSql, /c\.created_at >= \(\$2::date::timestamp AT TIME ZONE 'Asia\/Kolkata'\)/);
  assert.match(built.listSql, /c\.created_at < \(\(\(\$3::date \+ 1\)::timestamp\) AT TIME ZONE 'Asia\/Kolkata'\)/);
  // Clicks come from tracked short links attached to the campaign.
  assert.match(built.listSql, /FROM short_links/);
  assert.match(built.listSql, /WHERE campaign_id = c\.id/);
  assert.match(built.summarySql, /SUM\(sl\.clicks\)/);
});

test('Campaign report queries: whatsapp channel clause matches campaign list', () => {
  const built = buildCampaignReportQueries(
    { id: 1, role: 'admin' },
    { from: null, to: null, channel: 'whatsapp' }
  );
  assert.match(
    built.listSql,
    /COALESCE\(c\.channel_type, 'whatsapp'\) != 'sms' AND COALESCE\(c\.campaign_type, ''\) != 'gsm_sms'/
  );
});
