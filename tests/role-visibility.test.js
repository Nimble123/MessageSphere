const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

// The login / register / me payloads (routes/auth.js) expose the signed-in
// user in camelCase: isTeamMember, parentRole, teamRole, parentEmail,
// resellerId, fullName, companyName, businessAddress, isBlocked,
// effectiveUserId, impersonatedBy. (is_demo and credits_* and the
// permissions object keys are snake_case by design.)
// Reading snake_case variants off currentUser/user silently yields
// undefined, which broke role visibility (Team tab for everyone,
// sub-admins missing Clients/Resellers). Guard against regressions.
const SNAKE_USER_FIELDS = [
  'is_team_member', 'parent_role', 'team_role', 'parent_email',
  'effective_user_id', 'effective_reseller_id', 'impersonated_by'
];

test('frontend reads signed-in user fields in camelCase (no snake_case checks)', () => {
  const offenders = [];
  for (const file of ['public/app.js', 'public/index.html', 'public/helpers.js']) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    for (const field of SNAKE_USER_FIELDS) {
      const re = new RegExp(`\\b(currentUser|user)\\??\\.${field}\\b`, 'g');
      const matches = text.match(re);
      if (matches) offenders.push(`${file}: ${matches.join(', ')}`);
    }
    // currentUser has no reseller_id / brand_name in the auth payload.
    for (const field of ['reseller_id', 'brand_name']) {
      const re = new RegExp(`\\bcurrentUser\\??\\.${field}\\b`, 'g');
      const matches = text.match(re);
      if (matches) offenders.push(`${file}: ${matches.join(', ')}`);
    }
  }
  assert.deepEqual(offenders, [], `snake_case user-field checks found:\n${offenders.join('\n')}`);
});

test('auth payload stays camelCase for the fields the UI relies on', () => {
  const auth = fs.readFileSync(path.join(root, 'routes/auth.js'), 'utf8');
  for (const field of ['isTeamMember', 'parentRole', 'teamRole', 'resellerId', 'effectiveUserId']) {
    assert.ok(auth.includes(field), `routes/auth.js should expose ${field}`);
  }
});
