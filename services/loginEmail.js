/**
 * Pure decision helper for changing a user's login email.
 * Keeps validation testable without a database; uniqueness is
 * checked by the route against the users table.
 */
const { isValidEmail } = require('./telecom');
const { isDisposableEmail } = require('./registrationGuard');

/**
 * @param {*} rawEmail - email value from the request body (may be undefined)
 * @param {string} currentEmail - target user's current email
 * @returns {{provided:boolean, changed:boolean, email:(string|null), error:(string|null)}}
 */
function loginEmailChangeDecision(rawEmail, currentEmail) {
  if (rawEmail === undefined) {
    return { provided: false, changed: false, email: null, error: null };
  }
  const email = String(rawEmail || '').trim().toLowerCase();
  if (!email || !isValidEmail(email)) {
    return { provided: true, changed: false, email: null, error: 'A valid email address is required' };
  }
  if (email === String(currentEmail || '').trim().toLowerCase()) {
    return { provided: true, changed: false, email, error: null };
  }
  if (isDisposableEmail(email)) {
    return {
      provided: true,
      changed: false,
      email: null,
      error: 'Temporary/disposable email addresses are not allowed. Please use a permanent business email.'
    };
  }
  return { provided: true, changed: true, email, error: null };
}

module.exports = { loginEmailChangeDecision };
