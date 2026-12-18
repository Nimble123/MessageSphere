const test = require('node:test');
const assert = require('node:assert');
const { buildPendingApprovalAlert } = require('../services/notifications');

test('pending approval alert includes reseller details', () => {
  const { telegramHtml, webhookPayload } = buildPendingApprovalAlert({
    accountType: 'reseller',
    userId: 42,
    name: 'Ramesh Gupta',
    company: 'Gupta Marketing',
    email: 'ramesh@example.com',
    phone: '9876543210',
    createdAt: '2026-12-18T10:00:00Z'
  });
  assert.match(telegramHtml, /NEW RESELLER — APPROVAL PENDING/);
  assert.match(telegramHtml, /Ramesh Gupta/);
  assert.match(telegramHtml, /Gupta Marketing/);
  assert.match(telegramHtml, /ramesh@example\.com/);
  assert.match(telegramHtml, /9876543210/);
  assert.strictEqual(webhookPayload.event, 'pending_approval_registration');
  assert.strictEqual(webhookPayload.accountType, 'reseller');
  assert.strictEqual(webhookPayload.status, 'pending_approval');
  assert.strictEqual(webhookPayload.user.id, 42);
});

test('pending approval alert labels direct clients and escapes HTML', () => {
  const { telegramHtml, webhookPayload } = buildPendingApprovalAlert({
    accountType: 'client',
    name: '<script>alert(1)</script>',
    company: 'A & B <Co>',
    email: 'x@example.com',
    phone: '9000000000'
  });
  assert.match(telegramHtml, /NEW CLIENT — APPROVAL PENDING/);
  assert.ok(!telegramHtml.includes('<script>'), 'user input must be HTML-escaped');
  assert.match(telegramHtml, /&lt;script&gt;/);
  assert.match(telegramHtml, /A &amp; B &lt;Co&gt;/);
  assert.strictEqual(webhookPayload.accountType, 'client');
});
