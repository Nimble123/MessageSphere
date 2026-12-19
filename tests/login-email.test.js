const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { loginEmailChangeDecision } = require('../services/loginEmail');

test('email not provided is a no-op', () => {
  assert.deepStrictEqual(
    loginEmailChangeDecision(undefined, 'old@example.com'),
    { provided: false, changed: false, email: null, error: null }
  );
});

test('unchanged email (case/space-insensitive) is a no-op', () => {
  const d = loginEmailChangeDecision('  Old@Example.COM ', 'old@example.com');
  assert.strictEqual(d.changed, false);
  assert.strictEqual(d.error, null);
  assert.strictEqual(d.email, 'old@example.com');
});

test('new valid email is normalized and marked changed', () => {
  const d = loginEmailChangeDecision('  New.User@Gmail.com ', 'old@example.com');
  assert.strictEqual(d.changed, true);
  assert.strictEqual(d.email, 'new.user@gmail.com');
  assert.strictEqual(d.error, null);
});

test('invalid or empty email is rejected', () => {
  for (const bad of ['', '   ', 'not-an-email', 'a@b', null]) {
    const d = loginEmailChangeDecision(bad, 'old@example.com');
    assert.strictEqual(d.changed, false, String(bad));
    assert.ok(d.error, String(bad));
  }
});

test('disposable email domains are blocked like registration', () => {
  for (const bad of ['x@mailinator.com', 'x@sub.tempmail.com', 'x@yopmail.com']) {
    const d = loginEmailChangeDecision(bad, 'old@example.com');
    assert.strictEqual(d.changed, false, bad);
    assert.match(d.error, /disposable/i);
  }
});

test('settings route wires email change with uniqueness, scoping and audit', () => {
  const users = fs.readFileSync(path.join(__dirname, '..', 'routes', 'users.js'), 'utf8');
  const settingsRoute = users.slice(users.indexOf("router.patch('/:id/settings'"));
  // Validation via pure helper
  assert.match(settingsRoute, /loginEmailChangeDecision\(email, targetUser\.email\)/);
  // Case-insensitive uniqueness against other users
  assert.match(settingsRoute, /LOWER\(email\) = \$1 AND id != \$2/);
  assert.match(settingsRoute, /User with this email already exists/);
  // Existing scoping preserved: admin accounts root-only, reseller own users
  assert.match(settingsRoute, /targetUser\.role === 'admin' && !isRootAdmin\(req\.user\)/);
  assert.match(settingsRoute, /getEffectiveRole\(req\.user\) === 'reseller'/);
  // Audit records old -> new email
  assert.match(settingsRoute, /user_login_email_changed/);
  assert.match(settingsRoute, /oldEmail: targetUser\.email, newEmail: emailDecision\.email/);
});

test('frontend exposes login email field with helper text and confirm', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.match(html, /id="u360-info-email"/);
  assert.match(html, /This is the email the user signs in with\. After changing, they must sign in with the new email\./);
  assert.match(app, /window\.changeUserLoginEmail/);
  assert.match(app, /confirm\(`Change login email for this user\?/);
  assert.match(app, /body: JSON\.stringify\(\{ email: newEmail \}\)/);
});
