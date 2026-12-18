const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const {
  isDisposableEmail,
  needsPendingApproval,
  demoGrantDecision,
  hashIp,
  MAX_ACCOUNTS_PER_PHONE
} = require('../services/registrationGuard');

test('disposable email domains are blocked, including subdomains', () => {
  assert.strictEqual(isDisposableEmail('foo@mailinator.com'), true);
  assert.strictEqual(isDisposableEmail('foo@tempmail.com'), true);
  assert.strictEqual(isDisposableEmail('foo@x.guerrillamail.com'), true);
  assert.strictEqual(isDisposableEmail('foo@yopmail.com'), true);
  assert.strictEqual(isDisposableEmail('foo@10minutemail.com'), true);
  assert.strictEqual(isDisposableEmail('Foo@Mailinator.COM'), true);
});

test('normal business/personal emails are allowed', () => {
  assert.strictEqual(isDisposableEmail('owner@nimbletechnology.in'), false);
  assert.strictEqual(isDisposableEmail('someone@gmail.com'), false);
  assert.strictEqual(isDisposableEmail('not-an-email'), false);
});

test('pending approval decision per signup type', () => {
  // Reseller non-demo: pending
  assert.strictEqual(needsPendingApproval({ isResellerSignup: true, isDemo: false, hasInviteOrDomain: false }), true);
  // Demo reseller: instant
  assert.strictEqual(needsPendingApproval({ isResellerSignup: true, isDemo: true, hasInviteOrDomain: false }), false);
  // Invite/domain client: instant
  assert.strictEqual(needsPendingApproval({ isResellerSignup: false, isDemo: false, hasInviteOrDomain: true }), false);
  // Direct client: pending
  assert.strictEqual(needsPendingApproval({ isResellerSignup: false, isDemo: false, hasInviteOrDomain: false }), true);
  // Demo client: instant
  assert.strictEqual(needsPendingApproval({ isResellerSignup: false, isDemo: true, hasInviteOrDomain: false }), false);
});

test('demo credits granted only first time per phone/IP', () => {
  assert.deepStrictEqual(demoGrantDecision(null), { grant: true, reason: 'first_time' });
  assert.deepStrictEqual(demoGrantDecision(undefined), { grant: true, reason: 'first_time' });
  assert.deepStrictEqual(demoGrantDecision({ id: 1 }), { grant: false, reason: 'already_granted' });
});

test('IP is hashed, not stored raw', () => {
  const h = hashIp('203.0.113.10');
  assert.strictEqual(h.length, 64);
  assert.ok(!h.includes('203.0.113.10'));
  assert.strictEqual(hashIp('203.0.113.10'), h);
  assert.notStrictEqual(hashIp('203.0.113.11'), h);
});

test('phone account cap is 2', () => {
  assert.strictEqual(MAX_ACCOUNTS_PER_PHONE, 2);
});

test('register route wires the guards and strict IP limit', () => {
  const auth = fs.readFileSync(path.join(__dirname, '..', 'routes', 'auth.js'), 'utf8');
  assert.ok(auth.includes('isDisposableEmail(cleanEmail)'));
  assert.ok(auth.includes('needsPendingApproval({'));
  assert.ok(auth.includes('demo_credit_grants'));
  assert.ok(auth.includes('MAX_ACCOUNTS_PER_PHONE'));
  assert.ok(/registerLimiter[\s\S]{0,200}max: 3/.test(auth));
  assert.ok(auth.includes('pendingApproval ? null : jwt.sign'));
});

test('schema adds pending_approval and demo_credit_grants idempotently', () => {
  const db = fs.readFileSync(path.join(__dirname, '..', 'db.js'), 'utf8');
  assert.ok(db.includes('ADD COLUMN IF NOT EXISTS pending_approval'));
  assert.ok(db.includes('CREATE TABLE IF NOT EXISTS demo_credit_grants'));
});

test('frontend handles pending-approval register response without token', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.ok(app.includes('res.pendingApproval || !res.token'));
});
