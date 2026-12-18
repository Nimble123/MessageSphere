/**
 * Anti-fake-account guards for self-registration.
 * Pure helpers so the decisions can be unit-tested without a database.
 */
const crypto = require('crypto');

// Common disposable / temporary email providers. Subdomains of these are
// blocked too (e.g. foo.mailinator.com).
const DISPOSABLE_EMAIL_DOMAINS = new Set([
  '10minutemail.com', '10minutemail.net', '20minutemail.com',
  'burnermail.io', 'dispostable.com', 'dropmail.me', 'emailondeck.com',
  'fakeinbox.com', 'fakemail.net', 'getairmail.com', 'getnada.com',
  'grr.la', 'guerrillamail.biz', 'guerrillamail.com', 'guerrillamail.de',
  'guerrillamail.info', 'guerrillamail.net', 'guerrillamail.org',
  'guerrillamailblock.com', 'inboxkitten.com', 'jetable.org',
  'mailcatch.com', 'maildrop.cc', 'mailinator.com', 'mailinator.net',
  'mailinator.org', 'mailnesia.com', 'mailsac.com', 'mintemail.com',
  'moakt.com', 'mohmal.com', 'mytemp.email', 'nada.email',
  'pokemail.net', 'sharklasers.com', 'spam4.me', 'spambox.us',
  'spamgourmet.com', 'temp-mail.io', 'temp-mail.org', 'tempail.com',
  'tempmail.com', 'tempmail.net', 'tempmailo.com', 'tempmailaddress.com',
  'tempinbox.com', 'throwaway.email', 'throwawaymail.com', 'trashmail.com',
  'trashmail.de', 'trashmail.net', 'yopmail.com', 'yopmail.fr', 'yopmail.net'
]);

const MAX_ACCOUNTS_PER_PHONE = 2;

function emailDomain(email) {
  const at = String(email || '').trim().toLowerCase().lastIndexOf('@');
  return at === -1 ? '' : String(email).trim().toLowerCase().slice(at + 1);
}

function isDisposableEmail(email) {
  const domain = emailDomain(email);
  if (!domain) return false;
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
  // Block subdomains of disposable providers as well.
  const parts = domain.split('.');
  for (let i = 1; i < parts.length - 1; i++) {
    if (DISPOSABLE_EMAIL_DOMAINS.has(parts.slice(i).join('.'))) return true;
  }
  return false;
}

/**
 * Whether a self-registration must wait for admin approval.
 * - Demo accounts: instant (trial), credits guarded separately.
 * - Reseller (non-demo): always pending approval.
 * - Client invited by a reseller (valid invite code / verified partner
 *   domain): instant, their reseller vouched for them.
 * - Direct client (no invite/domain): pending approval.
 */
function needsPendingApproval({ isResellerSignup, isDemo, hasInviteOrDomain }) {
  if (isDemo) return false;
  if (isResellerSignup) return true;
  return !hasInviteOrDomain;
}

/**
 * Demo credits are granted once per phone number and once per IP.
 * `existingGrant` is a row from demo_credit_grants matching phone or IP.
 */
function demoGrantDecision(existingGrant) {
  return existingGrant
    ? { grant: false, reason: 'already_granted' }
    : { grant: true, reason: 'first_time' };
}

function hashIp(ip) {
  return crypto.createHash('sha256').update(String(ip || 'unknown')).digest('hex');
}

module.exports = {
  DISPOSABLE_EMAIL_DOMAINS,
  MAX_ACCOUNTS_PER_PHONE,
  isDisposableEmail,
  needsPendingApproval,
  demoGrantDecision,
  hashIp
};
