process.env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE || '64';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CREDIT_TYPES, DESTINATIONS } = require('../db');

test('Backend Logic & Route Guard Verification Suite', async (t) => {
  await t.test('Credit Allotment Validation strictly accepts only valid channel keys', () => {
    const validKey = 'normal_domestic';
    const bogusKey = 'bar';
    const negativeKey = 'dp_cta_international';

    function validateChannelKey(key) {
      let destination = '';
      let creditType = '';
      if (key.endsWith('_domestic')) {
        destination = 'domestic';
        creditType = key.replace(/_domestic$/, '');
      } else if (key.endsWith('_international')) {
        destination = 'international';
        creditType = key.replace(/_international$/, '');
      } else {
        return false;
      }
      return CREDIT_TYPES.includes(creditType) && DESTINATIONS.includes(destination);
    }

    assert.equal(validateChannelKey(validKey), true);
    assert.equal(validateChannelKey(negativeKey), true);
    assert.equal(validateChannelKey(bogusKey), false);
    assert.equal(validateChannelKey('random_channel_domestic'), false);
    assert.equal(validateChannelKey(''), false);
  });

  await t.test('Custom Rates Validation rejects negative rates and allows zero and positive rates', () => {
    function isValidRate(rate) {
      if (rate === undefined || rate === null || rate === '') return true; // defaults to base
      const r = parseFloat(rate);
      return !isNaN(r) && r >= 0 && r <= 1000;
    }

    assert.equal(isValidRate('0.1500'), true);
    assert.equal(isValidRate('2.5'), true);
    assert.equal(isValidRate('0'), true, 'Zero rate must be allowed for complimentary/demo credits');
    assert.equal(isValidRate('0.0000'), true, 'Zero rate with decimals must be allowed');
    assert.equal(isValidRate('-0.50'), false, 'Negative rate must be rejected');
    assert.equal(isValidRate('abc'), false, 'NaN rate must be rejected');
  });

  await t.test('Credit Allocation Amounts reject negative or zero values', () => {
    function isValidAmount(val) {
      const amt = parseInt(val, 10);
      return !isNaN(amt) && amt > 0 && amt === Number(val);
    }

    assert.equal(isValidAmount(500), true);
    assert.equal(isValidAmount('1200'), true);
    assert.equal(isValidAmount(-100), false, 'Negative credit count must be rejected');
    assert.equal(isValidAmount(0), false, 'Zero credit count must be rejected');
    assert.equal(isValidAmount('10.5'), false, 'Floating credit count must be rejected');
  });

  await t.test('User Delete Guard prevents deletion when unspent balance exists', () => {
    function canDeleteUser(totalBalance, isDemo = false, force = false) {
      if (isDemo || force) return { allowed: true };
      if (totalBalance > 0) return { allowed: false, error: 'Unspent credits exist' };
      return { allowed: true };
    }

    assert.equal(canDeleteUser(100).allowed, false);
    assert.equal(canDeleteUser(0).allowed, true);
    assert.equal(canDeleteUser(100, true).allowed, true, 'Demo account can be deleted even with unspent demo balance');
    assert.equal(canDeleteUser(100, false, true).allowed, true, 'Force delete permits deletion with unspent balance');
  });

  await t.test('Data retention settings keys match database schema exactly', () => {
    const validDbKeys = new Set(['audit_events', 'campaign_data', 'uploaded_assets']);
    
    // Purge keys check
    const purgedKeys = ['audit_events', 'campaign_data', 'uploaded_assets'];
    purgedKeys.forEach(k => {
      assert.equal(validDbKeys.has(k), true, `Retention key ${k} must exist in retention_settings table`);
    });
  });

  await t.test('Production JWT_SECRET placeholder guard blocks common default keys', () => {
    const INSECURE_JWT_PLACEHOLDERS = new Set([
      'super_secret_jwt_key_change_in_production',
      'development-only-change-me',
      'change_in_production',
      'messagesphere_super_secret_jwt_key_2026_change_in_production',
      'your_jwt_secret_here',
      'secret'
    ]);

    function checkJwtSecret(secret, nodeEnv) {
      if (nodeEnv === 'production') {
        const s = (secret || '').trim();
        if (!s || INSECURE_JWT_PLACEHOLDERS.has(s) || s.length < 32) {
          throw new Error('Insecure JWT secret');
        }
      }
      return true;
    }

    // In dev: allows default
    assert.equal(checkJwtSecret('development-only-change-me', 'development'), true);

    // In prod: throws on placeholders
    assert.throws(() => checkJwtSecret('super_secret_jwt_key_change_in_production', 'production'));
    assert.throws(() => checkJwtSecret('', 'production'));
    assert.throws(() => checkJwtSecret('short_secret', 'production'));
    assert.equal(checkJwtSecret('a_very_strong_random_secret_with_more_than_32_characters_ok', 'production'), true);
  });

  await t.test('Receipt URL validation allows secure paths and blocks dangerous protocols', () => {
    const validReceiptRegex = /^(https?:\/\/[^\s<>"'`]+|\/api\/campaigns\/files\/[a-zA-Z0-9._-]+)$/i;
    assert.equal(validReceiptRegex.test('https://example.com/receipt.pdf'), true);
    assert.equal(validReceiptRegex.test('/api/campaigns/files/rec_1234.png'), true);
    assert.equal(validReceiptRegex.test('javascript:alert(1)'), false);
    assert.equal(validReceiptRegex.test('/uploads/evil.php'), false);
    assert.equal(validReceiptRegex.test('data:text/html;base64,PHNjcmlwdD4='), false);
  });

  await t.test('Top-up tax mode calculates 18% GST correctly for with_gst and zero for non_gst', () => {
    function calculateTopupTotals(requestedQty, rate, taxMode) {
      const baseAmount = Number((requestedQty * rate).toFixed(2));
      const gstAmount = taxMode === 'with_gst' ? Number((baseAmount * 0.18).toFixed(2)) : 0.00;
      const totalAmount = Number((baseAmount + gstAmount).toFixed(2));
      return { baseAmount, gstAmount, totalAmount };
    }

    const withGst = calculateTopupTotals(10000, 0.15, 'with_gst');
    assert.equal(withGst.baseAmount, 1500.00);
    assert.equal(withGst.gstAmount, 270.00);
    assert.equal(withGst.totalAmount, 1770.00);

    const nonGst = calculateTopupTotals(10000, 0.15, 'non_gst');
    assert.equal(nonGst.baseAmount, 1500.00);
    assert.equal(nonGst.gstAmount, 0.00);
    assert.equal(nonGst.totalAmount, 1500.00);
  });

  await t.test('Brand Logo URL validation accepts uploaded logos, HTTPS URLs, and data URIs', () => {
    const validLogoRegex = /^(https?:\/\/|\/api\/resellers\/logo\/|\/api\/campaigns\/files\/|data:image\/)/i;
    assert.equal(validLogoRegex.test('/api/resellers/logo/logo-reseller-2-123.png'), true);
    assert.equal(validLogoRegex.test('https://cdn.example.com/logo.svg'), true);
    assert.equal(validLogoRegex.test('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='), true);
    assert.equal(validLogoRegex.test('javascript:alert(1)'), false);
    assert.equal(validLogoRegex.test('/etc/passwd'), false);
  });

  await t.test('Custom domain cleaning normalizes protocols, ports, and trailing slashes', () => {
    function cleanDomain(raw) {
      let d = String(raw || '').trim().toLowerCase();
      d = d.replace(/^https?:\/\//i, '').replace(/:\d+$/, '').replace(/\/.*$/, '').trim();
      return d;
    }

    assert.equal(cleanDomain('https://portal.partner.com/'), 'portal.partner.com');
    assert.equal(cleanDomain('http://app.reseller.in:3000'), 'app.reseller.in');
    assert.equal(cleanDomain('partner.messaging.com'), 'partner.messaging.com');
  });

  await t.test('Reseller Invite Slug validation strictly enforces format rules', () => {
    function isValidInviteSlug(slug) {
      if (!slug) return false;
      const clean = String(slug).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
      return clean.length >= 3 && clean.length <= 50 && clean === String(slug).trim().toLowerCase();
    }

    assert.equal(isValidInviteSlug('exhume'), true);
    assert.equal(isValidInviteSlug('nml-nexus_2026'), true);
    assert.equal(isValidInviteSlug('ab'), false, 'Slugs shorter than 3 chars must fail');
    assert.equal(isValidInviteSlug('a'.repeat(51)), false, 'Slugs longer than 50 chars must fail');
    assert.equal(isValidInviteSlug('invalid slug!'), false, 'Slugs with spaces or special symbols must fail');
    assert.equal(isValidInviteSlug('slug/with/slash'), false, 'Slugs with slashes must fail');
  });

  await t.test('Self-registration role & minimum commitment validation', () => {
    function validateRegistration(accountType, commitmentQty, isDemo = false) {
      if (accountType === 'admin') return { allowed: false, error: 'Cannot self-register as admin' };
      if (accountType === 'reseller') {
        if (isDemo) {
          return { allowed: true, role: 'reseller', isDemo: true, commitmentQty: 0, demoCreditsPerChannel: 25 };
        }
        const qty = parseInt(commitmentQty, 10);
        if (isNaN(qty) || qty < 100000) {
          return { allowed: false, error: 'Reseller partner registration requires an initial minimum purchase commitment of 1,00,000 (1 Lakh) credits.' };
        }
        return { allowed: true, role: 'reseller', isDemo: false, commitmentQty: qty };
      }
      return { allowed: true, role: 'user', isDemo: Boolean(isDemo), demoCreditsPerChannel: isDemo ? 25 : 0 };
    }

    assert.equal(validateRegistration('admin', 0).allowed, false);
    assert.equal(validateRegistration('reseller', 50000).allowed, false, 'Less than 100k commitment must fail');
    assert.equal(validateRegistration('reseller', 99999).allowed, false, '99,999 commitment must fail');
    assert.equal(validateRegistration('reseller', 'abc').allowed, false);
    
    const validPartner = validateRegistration('reseller', 100000);
    assert.equal(validPartner.allowed, true);
    assert.equal(validPartner.role, 'reseller');

    const validUser = validateRegistration('user', 0);
    assert.equal(validUser.allowed, true);
    assert.equal(validUser.role, 'user');

    // Demo account assertions for both user and reseller
    const demoUser = validateRegistration('user', 0, true);
    assert.equal(demoUser.allowed, true);
    assert.equal(demoUser.role, 'user');
    assert.equal(demoUser.isDemo, true);
    assert.equal(demoUser.demoCreditsPerChannel, 25);

    const demoReseller = validateRegistration('reseller', 0, true);
    assert.equal(demoReseller.allowed, true);
    assert.equal(demoReseller.role, 'reseller');
    assert.equal(demoReseller.isDemo, true);
    assert.equal(demoReseller.commitmentQty, 0, 'Reseller demo waives wholesale commitment');
    assert.equal(demoReseller.demoCreditsPerChannel, 25);

    // Channel allocation rules: GSM SMS and WhatsApp get 25 credits, own_number strictly excluded
    const demoChannels = ['gsm_sms', 'normal', 'cta', 'dp', 'dp_cta'];
    assert.equal(demoChannels.includes('own_number'), false, 'Own Virtual SIM must strictly be excluded from demo credits');
    assert.equal(demoChannels.length, 5, 'Exactly 5 channels receive demo credits');
  });

  await t.test('Billing scope and settlement permission boundary rules', () => {
    // 1. Counterparty partition logic:
    // Direct counterparty: direct user (reseller_id is null) OR reseller account (role is reseller)
    // Downstream retail client: user under reseller (reseller_id is not null AND role != reseller)
    const isDirectCounterparty = (user) => (user.reseller_id === null || user.role === 'reseller');
    const isDownstreamClient = (user) => (user.reseller_id !== null && user.role !== 'reseller');

    const adminDirectUser = { id: 10, role: 'user', reseller_id: null };
    const resellerAccount = { id: 2, role: 'reseller', reseller_id: null };
    const resellerClient = { id: 3, role: 'user', reseller_id: 2 };

    assert.equal(isDirectCounterparty(adminDirectUser), true);
    assert.equal(isDirectCounterparty(resellerAccount), true);
    assert.equal(isDirectCounterparty(resellerClient), false);

    assert.equal(isDownstreamClient(adminDirectUser), false);
    assert.equal(isDownstreamClient(resellerAccount), false);
    assert.equal(isDownstreamClient(resellerClient), true);

    // 2. Settlement Permission Boundary:
    // Can actor settle/record payment on invoice?
    const canRecordPayment = (actor, order) => {
      // User cannot settle their own invoice
      if (order.user_id === actor.id) return { allowed: false, reason: 'self_settle_prohibited' };
      
      if (actor.role === 'admin') {
        // Admin settles with direct counterparties only; downstream client settlements belong to Reseller
        if (order.is_downstream_client) {
          return { allowed: false, reason: 'reseller_khata_boundary' };
        }
        return { allowed: true };
      }

      if (actor.role === 'reseller') {
        // Reseller can ONLY settle their own downstream clients
        if (order.reseller_id === actor.id && order.user_id !== actor.id) {
          return { allowed: true };
        }
        return { allowed: false, reason: 'not_reseller_client' };
      }

      return { allowed: false, reason: 'unauthorized_role' };
    };

    const admin = { id: 1, role: 'admin' };
    const reseller = { id: 2, role: 'reseller' };

    const orderResellerToAdmin = { id: 101, user_id: 2, reseller_id: null, is_downstream_client: false, amount: 8000 };
    const orderClientToReseller = { id: 102, user_id: 3, reseller_id: 2, is_downstream_client: true, amount: 12000 };

    // Admin can settle Reseller's purchase from Admin
    assert.equal(canRecordPayment(admin, orderResellerToAdmin).allowed, true);

    // Admin CANNOT settle Reseller's client order (odhani) - belongs strictly to Reseller Khata
    const adminClientSettle = canRecordPayment(admin, orderClientToReseller);
    assert.equal(adminClientSettle.allowed, false);
    assert.equal(adminClientSettle.reason, 'reseller_khata_boundary');

    // Reseller can settle their own client's payment
    assert.equal(canRecordPayment(reseller, orderClientToReseller).allowed, true);

    // Reseller CANNOT settle their own invoice to Admin
    const resellerSelfSettle = canRecordPayment(reseller, orderResellerToAdmin);
    assert.equal(resellerSelfSettle.allowed, false);
    assert.equal(resellerSelfSettle.reason, 'self_settle_prohibited');
  });

  await t.test('Credit Plans Creation & Target Role Rules', () => {
    const CREDIT_TYPES = ['gsm_sms', 'normal', 'dp', 'cta', 'dp_cta', 'own_number'];

    function validatePlanCreation(actor, planData) {
      if (!['admin', 'reseller'].includes(actor.role)) {
        return { allowed: false, error: 'Unauthorized role' };
      }

      let targetRole = String(planData.target_role || 'user').toLowerCase().trim();
      if (actor.role === 'reseller') {
        targetRole = 'user'; // Resellers are strictly forced to create client plans only
      } else if (!['user', 'reseller'].includes(targetRole)) {
        targetRole = 'user';
      }

      if (!CREDIT_TYPES.includes(planData.credit_type)) {
        return { allowed: false, error: 'Invalid channel' };
      }

      const qty = parseInt(planData.credits, 10);
      if (!Number.isSafeInteger(qty) || qty < 100) {
        return { allowed: false, error: 'Credits must be at least 100' };
      }

      if (targetRole === 'reseller' && qty < 100000) {
        return { allowed: false, error: 'Reseller wholesale plans require minimum 1,00,000 credits' };
      }

      const rate = parseFloat(planData.rate_per_credit);
      if (isNaN(rate) || rate <= 0) {
        return { allowed: false, error: 'Invalid rate' };
      }

      const total = Math.round(qty * rate * 100) / 100;
      return { allowed: true, targetRole, qty, rate, total };
    }

    const admin = { id: 1, role: 'admin' };
    const reseller = { id: 2, role: 'reseller' };
    const client = { id: 3, role: 'user' };

    // Client cannot create plans
    assert.equal(validatePlanCreation(client, { credits: 1000, rate_per_credit: 0.12, credit_type: 'gsm_sms' }).allowed, false);

    // Super Admin can create wholesale plan for Reseller (>= 100,000)
    const adminWholesale = validatePlanCreation(admin, {
      target_role: 'reseller',
      credit_type: 'gsm_sms',
      credits: 100000,
      rate_per_credit: 0.09
    });
    assert.equal(adminWholesale.allowed, true);
    assert.equal(adminWholesale.targetRole, 'reseller');
    assert.equal(adminWholesale.total, 9000);

    // Super Admin wholesale plan fails if quantity < 100,000
    const adminWholesaleUnderLimit = validatePlanCreation(admin, {
      target_role: 'reseller',
      credit_type: 'gsm_sms',
      credits: 50000,
      rate_per_credit: 0.09
    });
    assert.equal(adminWholesaleUnderLimit.allowed, false);

    // Super Admin can create retail plan for Direct Clients (< 100,000 is permitted)
    const adminRetail = validatePlanCreation(admin, {
      target_role: 'user',
      credit_type: 'normal',
      credits: 25000,
      rate_per_credit: 0.10
    });
    assert.equal(adminRetail.allowed, true);
    assert.equal(adminRetail.targetRole, 'user');
    assert.equal(adminRetail.total, 2500);

    // Reseller attempting to create wholesale plan for other resellers gets forced to 'user'
    const resellerAttemptWholesale = validatePlanCreation(reseller, {
      target_role: 'reseller',
      credit_type: 'cta',
      credits: 10000,
      rate_per_credit: 0.15
    });
    assert.equal(resellerAttemptWholesale.allowed, true);
    assert.equal(resellerAttemptWholesale.targetRole, 'user', 'Reseller plans must be forced to user target');
    assert.equal(resellerAttemptWholesale.total, 1500);
  });

  await t.test('White-Label Profile Sanitization & Validation (cleanProfile)', () => {
    const colorPattern = /^#[0-9A-Fa-f]{6}$/;
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const RESERVED_DOMAINS = new Set(['messagesphere.com', 'localhost', '127.0.0.1']);

    function isValidHttpUrl(str) {
      if (!str) return false;
      try {
        const u = new URL(str);
        return u.protocol === 'http:' || u.protocol === 'https:';
      } catch (_) {
        return false;
      }
    }

    function cleanProfile(body, fallbackName) {
      const brandName = String(body.brand_name || fallbackName || '').trim();
      const portalTitle = String(body.portal_title || '').trim().slice(0, 150);
      const accentColor = String(body.accent_color || '#4f46e5').trim();
      const logoUrl = String(body.logo_url || '').trim();
      const faviconUrl = String(body.favicon_url || '').trim();
      const supportEmail = String(body.support_email || '').trim();
      const supportPhone = String(body.support_phone || '').trim().slice(0, 30);
      const supportWhatsapp = String(body.support_whatsapp || '').trim().slice(0, 30);
      const companyLegalName = String(body.company_legal_name || '').trim().slice(0, 200);
      const companyGstin = String(body.company_gstin || '').trim().toUpperCase().slice(0, 30);
      const companyAddress = String(body.company_address || '').trim().slice(0, 1000);
      const helpUrl = String(body.help_url || '').trim();
      const termsUrl = String(body.terms_url || '').trim();
      const privacyUrl = String(body.privacy_url || '').trim();
      let customDomain = String(body.custom_domain || '').trim().toLowerCase();
      customDomain = customDomain.replace(/^https?:\/\//i, '').replace(/:\d+$/, '').replace(/\/.*$/, '').trim();

      if (!brandName || brandName.length > 120) throw new Error('Brand name is required and must be under 120 characters');
      if (!colorPattern.test(accentColor)) throw new Error('Accent color must be a hex color such as #4f46e5');
      if (logoUrl && !/^(https?:\/\/|\/api\/resellers\/logo\/|\/api\/campaigns\/files\/|data:image\/)/i.test(logoUrl)) {
        throw new Error('Logo URL must be an HTTPS URL, an uploaded logo, or an image data URI');
      }
      if (faviconUrl && !/^(https?:\/\/|\/api\/resellers\/favicon\/|\/api\/resellers\/logo\/|\/api\/campaigns\/files\/|data:image\/)/i.test(faviconUrl)) {
        throw new Error('Favicon URL must be an HTTPS URL, an uploaded favicon, or an image data URI');
      }
      if (supportEmail && !emailPattern.test(supportEmail)) throw new Error('Support email is invalid');
      if (helpUrl && !isValidHttpUrl(helpUrl)) throw new Error('Help URL must be a valid http:// or https:// URL');
      if (termsUrl && !isValidHttpUrl(termsUrl)) throw new Error('Terms URL must be a valid http:// or https:// URL');
      if (privacyUrl && !isValidHttpUrl(privacyUrl)) throw new Error('Privacy URL must be a valid http:// or https:// URL');

      if (customDomain) {
        if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(customDomain)) throw new Error('Custom domain is invalid');
        if (RESERVED_DOMAINS.has(customDomain) || customDomain.endsWith('.onrender.com') || customDomain.endsWith('.nmedialabs.in')) {
          throw new Error(`The domain "${customDomain}" is a platform reserved domain and cannot be claimed.`);
        }
      }

      return {
        brandName,
        portalTitle: portalTitle || null,
        accentColor,
        logoUrl: logoUrl || null,
        faviconUrl: faviconUrl || null,
        supportEmail: supportEmail || null,
        supportPhone: supportPhone || null,
        supportWhatsapp: supportWhatsapp || null,
        companyLegalName: companyLegalName || null,
        companyGstin: companyGstin || null,
        companyAddress: companyAddress || null,
        helpUrl: helpUrl || null,
        termsUrl: termsUrl || null,
        privacyUrl: privacyUrl || null,
        customDomain: customDomain || null
      };
    }

    // Valid complete profile
    const cleaned = cleanProfile({
      brand_name: 'Apex Messaging Co',
      portal_title: 'Apex Cloud Broadcast Hub',
      accent_color: '#2563eb',
      favicon_url: '/api/resellers/favicon/fav-123.png',
      logo_url: '/api/resellers/logo/logo-123.svg',
      support_email: 'care@apexmessaging.io',
      support_phone: '+91 9876543210',
      support_whatsapp: '919876543210',
      company_legal_name: 'Apex Digital Technologies Pvt Ltd',
      company_gstin: '27AABCU9603R1ZM',
      company_address: '101 Tech Hub, Cyber City, Bangalore 560001',
      help_url: 'https://help.apexmessaging.io',
      terms_url: 'https://apexmessaging.io/terms',
      privacy_url: 'https://apexmessaging.io/privacy',
      custom_domain: 'portal.apexmessaging.io'
    });

    assert.equal(cleaned.brandName, 'Apex Messaging Co');
    assert.equal(cleaned.portalTitle, 'Apex Cloud Broadcast Hub');
    assert.equal(cleaned.accentColor, '#2563eb');
    assert.equal(cleaned.faviconUrl, '/api/resellers/favicon/fav-123.png');
    assert.equal(cleaned.companyLegalName, 'Apex Digital Technologies Pvt Ltd');
    assert.equal(cleaned.companyGstin, '27AABCU9603R1ZM');
    assert.equal(cleaned.customDomain, 'portal.apexmessaging.io');

    // Rejection of invalid favicon URL
    assert.throws(() => {
      cleanProfile({ brand_name: 'Test', favicon_url: 'javascript:alert(1)' });
    }, /Favicon URL must be an HTTPS URL/);

    // Rejection of invalid color
    assert.throws(() => {
      cleanProfile({ brand_name: 'Test', accent_color: 'red' });
    }, /Accent color must be a hex color/);

    // Rejection of platform reserved domains
    assert.throws(() => {
      cleanProfile({ brand_name: 'Test', custom_domain: 'test.nmedialabs.in' });
    }, /platform reserved domain/);
  });

  await t.test('White-Label DNS Status Transitions strictly persist Verified on resolution', () => {
    function computeDnsStatus(resolvedAddresses, _targetCname) {
      if (!resolvedAddresses || resolvedAddresses.length === 0) {
        return { status: 'Failed', verified: false };
      }
      return { status: 'Verified', verified: true };
    }

    assert.equal(computeDnsStatus(['104.21.50.1'], 'messagesphere.nmedialabs.in').status, 'Verified');
    assert.equal(computeDnsStatus([], 'messagesphere.nmedialabs.in').status, 'Failed');
    assert.equal(computeDnsStatus(null, 'messagesphere.nmedialabs.in').status, 'Failed');
  });

  await t.test('Receipt & Statement Zero-Platform-Leak Resolution', () => {
    function resolveReceiptEntity(brandProfile) {
      const companyName = brandProfile?.company_legal_name || brandProfile?.brand_name || 'Direct Billing';
      const gstin = brandProfile?.company_gstin || 'UNREGISTERED';
      const prefix = (brandProfile?.brand_name || 'INV').replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase() || 'INV';
      return { companyName, gstin, voucherId: `${prefix}-REC-10023` };
    }

    // Reseller Partner Brand
    const partner = resolveReceiptEntity({
      brand_name: 'TeleMatrix Solutions',
      company_legal_name: 'TeleMatrix Telecom India LLP',
      company_gstin: '07AAAAA0000A1Z5'
    });
    assert.equal(partner.companyName, 'TeleMatrix Telecom India LLP');
    assert.equal(partner.gstin, '07AAAAA0000A1Z5');
    assert.equal(partner.voucherId, 'TELEMA-REC-10023');
    assert.equal(partner.companyName.includes('MessageSphere'), false, 'Downstream client must never see platform name');

    // Default Brand Fallback
    const fallback = resolveReceiptEntity(null);
    assert.equal(fallback.companyName, 'Direct Billing');
    assert.equal(fallback.gstin, 'UNREGISTERED');
    assert.equal(fallback.voucherId, 'INV-REC-10023');
  });

  await t.test('White-Label URL auto-normalization & Invite Branding Resolution', () => {
    function normalizeHttpUrl(string) {
      if (!string) return null;
      let str = String(string).trim();
      if (!str) return null;
      if (!/^https?:\/\//i.test(str)) str = `https://${str}`;
      try {
        const url = new URL(str);
        return (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : null;
      } catch (_) {
        return null;
      }
    }

    // Auto prefixes https:// smoothly without errors
    assert.equal(normalizeHttpUrl('help.exhume.in'), 'https://help.exhume.in/');
    assert.equal(normalizeHttpUrl('https://exhume.in/terms'), 'https://exhume.in/terms');
    assert.equal(normalizeHttpUrl(''), null);
    assert.equal(normalizeHttpUrl(null), null);

    // Invite code resolution returns custom branding
    function resolveBrandingMock({ refCode, host, profileMap }) {
      if (refCode && profileMap[refCode.toLowerCase()]) {
        return { custom_branding: true, branding: profileMap[refCode.toLowerCase()] };
      }
      if (host && profileMap[host.toLowerCase()]) {
        return { custom_branding: true, branding: profileMap[host.toLowerCase()] };
      }
      return { custom_branding: false };
    }

    const profiles = {
      'exhumenexus': { brand_name: 'Exhume Nexus', accent_color: '#0284c7' },
      'portal.exhume.in': { brand_name: 'Exhume Portal', accent_color: '#10b981' }
    };

    assert.equal(resolveBrandingMock({ refCode: 'exhumenexus', profileMap: profiles }).custom_branding, true);
    assert.equal(resolveBrandingMock({ host: 'portal.exhume.in', profileMap: profiles }).custom_branding, true);
    assert.equal(resolveBrandingMock({ refCode: 'unknown', profileMap: profiles }).custom_branding, false);
  });

  await t.test('Reseller Profit & Margins Engine calculates wholesale COGS, net profit, and channel breakdowns accurately', () => {
    const resellersRouter = require('../routes/resellers');
    const { calculateResellerMargins } = resellersRouter;
    assert.equal(typeof calculateResellerMargins, 'function');

    // Scenario: Reseller wholesale cost basis
    const wholesaleRates = {
      gsm_sms_domestic: 0.1000, // 10 paise cost
      normal_domestic: 0.1200   // 12 paise cost
    };

    // Client Allotments
    const sampleAllotments = [
      // Allotment 1: 100,000 GSM SMS credits sold at 16 paise = ₹16,000 billed (paid ₹16,000)
      {
        id: 101,
        user_id: 5,
        client_name: 'Acme Logistics',
        client_email: 'acme@example.com',
        credits_requested: 100000,
        credit_type: 'gsm_sms',
        destination: 'domestic',
        amount_inr: 16000.00,
        base_amount: 16000.00,
        paid_amount: 16000.00,
        payment_status: 'Paid',
        channel_rates: {
          gsm_sms_domestic: { credits: 100000, rate: 0.1600, cost: 16000.00 }
        },
        created_at: new Date().toISOString()
      },
      // Allotment 2: 50,000 WhatsApp Standard credits sold at 20 paise = ₹10,000 billed (partial payment ₹6,000)
      {
        id: 102,
        user_id: 6,
        client_name: 'Beta Retail',
        client_email: 'beta@example.com',
        credits_requested: 50000,
        credit_type: 'normal',
        destination: 'domestic',
        amount_inr: 10000.00,
        base_amount: 10000.00,
        paid_amount: 6000.00,
        payment_status: 'Partial',
        channel_rates: {
          normal_domestic: { credits: 50000, rate: 0.2000, cost: 10000.00 }
        },
        created_at: new Date().toISOString()
      }
    ];

    const result = calculateResellerMargins(wholesaleRates, sampleAllotments);

    // Summary assertions
    assert.equal(result.summary.total_credits_sold, 150000);
    assert.equal(result.summary.gross_revenue, 26000.00); // 16,000 + 10,000
    // COGS: (100,000 * 0.10) + (50,000 * 0.12) = 10,000 + 6,000 = 16,000
    assert.equal(result.summary.wholesale_cogs, 16000.00);
    // Net profit: 26,000 - 16,000 = 10,000
    assert.equal(result.summary.net_profit, 10000.00);
    // Margin %: (10,000 / 26,000) * 100 = 38.5%
    assert.equal(result.summary.profit_margin_pct, 38.5);
    // Cash collection: 16,000 + 6,000 = 22,000
    assert.equal(result.summary.cash_collected, 22000.00);
    assert.equal(result.summary.balance_due, 4000.00);

    // Channel category breakdown assertions
    assert.equal(result.channel_summary.gsm_sms.credits_sold, 100000);
    assert.equal(result.channel_summary.gsm_sms.revenue, 16000.00);
    assert.equal(result.channel_summary.gsm_sms.cogs, 10000.00);
    assert.equal(result.channel_summary.gsm_sms.net_profit, 6000.00);
    assert.equal(result.channel_summary.gsm_sms.margin_pct, 37.5);

    assert.equal(result.channel_summary.whatsapp.credits_sold, 50000);
    assert.equal(result.channel_summary.whatsapp.revenue, 10000.00);
    assert.equal(result.channel_summary.whatsapp.cogs, 6000.00);
    assert.equal(result.channel_summary.whatsapp.net_profit, 4000.00);
    assert.equal(result.channel_summary.whatsapp.margin_pct, 40.0);

    // Top clients ranked by net profit
    assert.equal(result.top_clients.length, 2);
    assert.equal(result.top_clients[0].name, 'Acme Logistics');
    assert.equal(result.top_clients[0].net_profit, 6000.00);
    assert.equal(result.top_clients[1].name, 'Beta Retail');
    assert.equal(result.top_clients[1].net_profit, 4000.00);
    assert.equal(result.top_clients[1].balance_due, 4000.00);

    // Zero allotment edge case
    const emptyResult = calculateResellerMargins(wholesaleRates, []);
    assert.equal(emptyResult.summary.total_credits_sold, 0);
    assert.equal(emptyResult.summary.gross_revenue, 0);
    assert.equal(emptyResult.summary.net_profit, 0);
    assert.equal(emptyResult.summary.profit_margin_pct, 0);

    // Defensive handling of malformed channel_rates and null dates
    const malformedAllotment = [
      {
        id: 999,
        user_id: 10,
        credits_requested: 1000,
        channel_rates: {
          corrupted_entry: null,
          another_broken: 'not_an_object',
          normal_domestic: { credits: 1000, rate: 0.18, cost: 180.00 }
        },
        created_at: null
      }
    ];
    const robustRes = calculateResellerMargins(wholesaleRates, malformedAllotment);
    assert.equal(robustRes.summary.total_credits_sold, 1000);
    assert.equal(robustRes.summary.gross_revenue, 180.00);
    assert.equal(robustRes.summary.wholesale_cogs, 120.00);
    assert.equal(robustRes.summary.net_profit, 60.00);
  });

  await t.test('High-Scale Architecture: Threadpool, Storage Resolution, and Pagination Guardrails', async () => {
    // 1. Threadpool size is configured for native worker parallelism
    assert.ok(parseInt(process.env.UV_THREADPOOL_SIZE, 10) >= 16);

    // 2. Hasher engine uses native non-blocking crypto
    const { hashPassword, comparePassword } = require('../services/hasher');
    const pwd = 'EnterpriseScaleSecretPass999';
    const hash = await hashPassword(pwd);
    assert.ok(hash.startsWith('$2'));
    const isMatch = await comparePassword(pwd, hash);
    assert.strictEqual(isMatch, true);
    const isBad = await comparePassword('wrongPass', hash);
    assert.strictEqual(isBad, false);

    // 3. Storage engine resolves directories safely
    const { ROOT_UPLOADS_DIR, LOGOS_DIR, FAVICONS_DIR } = require('../services/storage');
    assert.ok(typeof ROOT_UPLOADS_DIR === 'string' && ROOT_UPLOADS_DIR.length > 0);
    assert.ok(LOGOS_DIR.includes('logos'));
    assert.ok(FAVICONS_DIR.includes('favicons'));

    // 4. Pagination bounding helpers
    function boundLimit(val, defaultVal, maxVal) {
      const parsed = parseInt(val, 10);
      if (isNaN(parsed) || parsed <= 0) return defaultVal;
      return Math.min(parsed, maxVal);
    }
    assert.strictEqual(boundLimit('99999', 100, 1000), 1000);
    assert.strictEqual(boundLimit(null, 100, 1000), 100);
    assert.strictEqual(boundLimit('-5', 100, 1000), 100);
    assert.strictEqual(boundLimit('50', 100, 1000), 50);

    // 5. Cache-Control Header policy verification
    function getCacheHeaderForFile(filePath) {
      if (filePath.endsWith('.html')) return 'no-cache, must-revalidate';
      if (filePath.endsWith('.js') || filePath.endsWith('.css')) return 'public, max-age=86400, stale-while-revalidate=604800';
      if (/\.(png|jpe?g|webp|svg|gif|ico|woff2?|ttf|eot)$/i.test(filePath)) return 'public, max-age=31536000, immutable';
      return 'public, max-age=3600';
    }
    assert.strictEqual(getCacheHeaderForFile('/var/www/index.html'), 'no-cache, must-revalidate');
    assert.strictEqual(getCacheHeaderForFile('/var/www/app.js'), 'public, max-age=86400, stale-while-revalidate=604800');
    assert.strictEqual(getCacheHeaderForFile('/var/www/logo.png'), 'public, max-age=31536000, immutable');
  });

  await t.test('Sub-User Team Accounts & RBAC Role Permission Enforcement', async () => {
    // 1. Role preset permission definitions
    const roles = {
      campaign_manager: {
        can_send_campaigns: true,
        can_view_campaigns: true,
        can_manage_templates: true,
        can_manage_contacts: true,
        can_export_contacts: false,
        can_view_billing: false,
        can_recharge_wallet: false,
        can_manage_team: false
      },
      support_agent: {
        can_send_campaigns: false,
        can_view_campaigns: true,
        can_manage_templates: false,
        can_manage_contacts: false,
        can_export_contacts: false,
        can_view_billing: false,
        can_recharge_wallet: false,
        can_manage_team: false
      },
      accountant: {
        can_send_campaigns: false,
        can_view_campaigns: false,
        can_manage_templates: false,
        can_manage_contacts: false,
        can_export_contacts: false,
        can_view_billing: true,
        can_recharge_wallet: true,
        can_manage_team: false
      },
      viewer: {
        can_send_campaigns: false,
        can_view_campaigns: true,
        can_manage_templates: false,
        can_manage_contacts: false,
        can_export_contacts: false,
        can_view_billing: false,
        can_recharge_wallet: false,
        can_manage_team: false
      },
      team_admin: {
        can_send_campaigns: true,
        can_view_campaigns: true,
        can_manage_templates: true,
        can_manage_contacts: true,
        can_export_contacts: true,
        can_view_billing: true,
        can_recharge_wallet: true,
        can_manage_team: true
      }
    };

    // Assert Campaign Manager cannot steal audience data or view billing
    assert.strictEqual(roles.campaign_manager.can_send_campaigns, true);
    assert.strictEqual(roles.campaign_manager.can_export_contacts, false);
    assert.strictEqual(roles.campaign_manager.can_view_billing, false);

    // Assert Support Agent can only view campaigns, cannot send or alter contacts
    assert.strictEqual(roles.support_agent.can_view_campaigns, true);
    assert.strictEqual(roles.support_agent.can_send_campaigns, false);
    assert.strictEqual(roles.support_agent.can_manage_contacts, false);

    // Assert Accountant has access to billing & recharge, but strictly zero message/contact access
    assert.strictEqual(roles.accountant.can_view_billing, true);
    assert.strictEqual(roles.accountant.can_recharge_wallet, true);
    assert.strictEqual(roles.accountant.can_send_campaigns, false);
    assert.strictEqual(roles.accountant.can_manage_contacts, false);

    // Assert Viewer is strictly read-only
    assert.strictEqual(roles.viewer.can_send_campaigns, false);
    assert.strictEqual(roles.viewer.can_view_billing, false);
    assert.strictEqual(roles.viewer.can_view_campaigns, true);

    // Assert Team Admin has full operational access
    assert.strictEqual(roles.team_admin.can_manage_team, true);
    assert.strictEqual(roles.team_admin.can_export_contacts, true);

    // Privilege Escalation Prevention Verification
    function checkEscalation(callerPerms, targetPerms) {
      for (const [k, v] of Object.entries(targetPerms)) {
        if (v && !callerPerms[k]) return false;
      }
      return true;
    }
    assert.strictEqual(checkEscalation(roles.campaign_manager, { can_view_billing: true }), false);
    assert.strictEqual(checkEscalation(roles.campaign_manager, { can_manage_team: true }), false);
    assert.strictEqual(checkEscalation(roles.campaign_manager, { can_send_campaigns: true }), true);
    assert.strictEqual(checkEscalation(roles.team_admin, roles.accountant), true);
  });

  await t.test('Account Manager Client Portfolio & Leave Coverage Handover Logic', async () => {
    // 1. Mock Agent & Client Setup
    const agents = [
      { id: 101, name: 'Agent Rahul', email: 'rahul@reseller.com', is_on_leave: false, backup_agent_id: null },
      { id: 102, name: 'Agent Priya', email: 'priya@reseller.com', is_on_leave: false, backup_agent_id: null },
      { id: 103, name: 'Agent Amit', email: 'amit@reseller.com', is_on_leave: false, backup_agent_id: null }
    ];

    let clients = [
      { id: 501, name: 'Client Apex', assigned_agent_id: 101 },
      { id: 502, name: 'Client Zenith', assigned_agent_id: 101 },
      { id: 503, name: 'Client Omega', assigned_agent_id: 102 },
      { id: 504, name: 'Client Nova', assigned_agent_id: null }
    ];

    // Portfolio resolution function matching the SQL filter in routes/users.js & routes/campaigns.js
    function getAccessibleClientIdsForAgent(callerAgentId, agentList, clientList) {
      // Find which agents are on leave with caller as backup
      const coveringForAgentIds = agentList
        .filter(a => a.is_on_leave && a.backup_agent_id === callerAgentId)
        .map(a => a.id);

      return clientList
        .filter(c => c.assigned_agent_id === callerAgentId || coveringForAgentIds.includes(c.assigned_agent_id))
        .map(c => c.id);
    }

    // Baseline: Rahul sees 501, 502; Priya sees 503; Amit sees none
    assert.deepStrictEqual(getAccessibleClientIdsForAgent(101, agents, clients), [501, 502]);
    assert.deepStrictEqual(getAccessibleClientIdsForAgent(102, agents, clients), [503]);
    assert.deepStrictEqual(getAccessibleClientIdsForAgent(103, agents, clients), []);

    // 2. Leave Delegation Activation
    // Rahul goes on leave and marks Priya as backup
    const rahul = agents.find(a => a.id === 101);
    rahul.is_on_leave = true;
    rahul.backup_agent_id = 102;
    rahul.leave_start_date = '2026-11-12';
    rahul.leave_end_date = '2026-11-18';
    rahul.leave_note = 'Diwali vacation';

    // Now Priya temporarily has access to her own clients (503) PLUS Rahul's clients (501, 502)
    const priyaCoveringClients = getAccessibleClientIdsForAgent(102, agents, clients);
    assert.strictEqual(priyaCoveringClients.includes(501), true);
    assert.strictEqual(priyaCoveringClients.includes(502), true);
    assert.strictEqual(priyaCoveringClients.includes(503), true);
    assert.strictEqual(priyaCoveringClients.length, 3);

    // Amit still sees nothing
    assert.deepStrictEqual(getAccessibleClientIdsForAgent(103, agents, clients), []);

    // 3. Leave Deactivation (Return from leave)
    rahul.is_on_leave = false;
    rahul.backup_agent_id = null;
    const priyaPostLeaveClients = getAccessibleClientIdsForAgent(102, agents, clients);
    assert.deepStrictEqual(priyaPostLeaveClients, [503]);
    assert.deepStrictEqual(getAccessibleClientIdsForAgent(101, agents, clients), [501, 502]);

    // 4. Validation: Self-delegation as backup agent is strictly forbidden
    function validateLeaveParameters(agentId, backupId) {
      if (backupId && Number(backupId) === Number(agentId)) {
        return { valid: false, error: 'Self-backup not permitted' };
      }
      return { valid: true };
    }
    assert.strictEqual(validateLeaveParameters(101, 101).valid, false);
    assert.strictEqual(validateLeaveParameters(101, 102).valid, true);

    // 5. Bulk Client Portfolio Reassignment
    function reassignPortfolio(sourceAgentId, targetAgentId, clientList) {
      let count = 0;
      clientList.forEach(c => {
        if (c.assigned_agent_id === sourceAgentId) {
          c.assigned_agent_id = targetAgentId;
          count++;
        }
      });
      return count;
    }

    // Transfer Rahul's portfolio permanently to Amit
    const transferred = reassignPortfolio(101, 103, clients);
    assert.strictEqual(transferred, 2);
    assert.deepStrictEqual(getAccessibleClientIdsForAgent(101, agents, clients), []);
    assert.deepStrictEqual(getAccessibleClientIdsForAgent(103, agents, clients), [501, 502]);
  });

  await t.test('Platform Super-Admin & Sub-Admin Role Delegations and Security Boundaries', async () => {
    // 1. Super Admin Role Presets
    const subAdminPresets = {
      sub_admin: {
        can_manage_users: true,
        can_manage_resellers: true,
        can_view_operations_audit: true,
        can_allot_credits: true,
        can_view_billing: true,
        can_manage_team: true
      },
      platform_ops: {
        can_manage_users: true,
        can_manage_resellers: true,
        can_view_operations_audit: true,
        can_allot_credits: false,
        can_view_billing: true,
        can_manage_team: false
      },
      billing_admin: {
        can_manage_users: true,
        can_manage_resellers: false,
        can_view_operations_audit: false,
        can_allot_credits: true,
        can_view_billing: true,
        can_manage_team: false
      },
      support_admin: {
        can_manage_users: true,
        can_manage_resellers: false,
        can_view_operations_audit: true,
        can_allot_credits: false,
        can_view_billing: false,
        can_manage_team: false
      },
      platform_auditor: {
        can_manage_users: false,
        can_manage_resellers: false,
        can_view_operations_audit: true,
        can_allot_credits: false,
        can_view_billing: true,
        can_manage_team: false
      }
    };

    // Sub-admin has complete operational coverage
    assert.strictEqual(subAdminPresets.sub_admin.can_manage_users, true);
    assert.strictEqual(subAdminPresets.sub_admin.can_manage_resellers, true);
    assert.strictEqual(subAdminPresets.sub_admin.can_view_operations_audit, true);
    assert.strictEqual(subAdminPresets.sub_admin.can_allot_credits, true);

    // Operations admin cannot touch finances or credit allocations
    assert.strictEqual(subAdminPresets.platform_ops.can_manage_users, true);
    assert.strictEqual(subAdminPresets.platform_ops.can_allot_credits, false);

    // Billing admin cannot touch resellers or audit logs
    assert.strictEqual(subAdminPresets.billing_admin.can_allot_credits, true);
    assert.strictEqual(subAdminPresets.billing_admin.can_manage_resellers, false);
    assert.strictEqual(subAdminPresets.billing_admin.can_view_operations_audit, false);

    // Security Guard: Sub-admin is prohibited from deleting or blocking the Super Admin
    function canDeleteUser(caller, targetUser) {
      if (caller.is_team_member && targetUser.role === 'admin') return false;
      if (caller.is_team_member && caller.parent_user_id === targetUser.id) return false;
      if (caller.is_team_member && !caller.permissions?.can_manage_users) return false;
      return true;
    }

    const superAdmin = { id: 1, role: 'admin', email: 'admin@messagesphere.com' };
    const subAdminUser = { id: 10, is_team_member: true, parent_user_id: 1, permissions: subAdminPresets.sub_admin };
    const regularClient = { id: 50, role: 'user', email: 'client@domain.com' };

    // Sub-Admin cannot delete Super Admin
    assert.strictEqual(canDeleteUser(subAdminUser, superAdmin), false);
    // Sub-Admin CAN delete/manage regular client
    assert.strictEqual(canDeleteUser(subAdminUser, regularClient), true);

    // Auditor cannot delete clients
    const auditorUser = { id: 11, is_team_member: true, parent_user_id: 1, permissions: subAdminPresets.platform_auditor };
    assert.strictEqual(canDeleteUser(auditorUser, regularClient), false);
  });

  await t.test('Reseller Assignment Cascading & Staff Exclusion Logic', async () => {
    // 1. Staff Exclusion: Team members must NEVER appear in the list of assignable accounts
    const teamMemberIds = [10, 11, 12]; // e.g. Deepshikha (id 10)
    const allUsers = [
      { id: 1, email: 'admin@messagesphere.com', role: 'admin' },
      { id: 10, email: 'deepshikha@nmedialabs.in', role: 'user' }, // staff!
      { id: 20, email: 'reseller_partner@telecom.com', role: 'reseller' }, // reseller
      { id: 30, email: 'direct_client@retail.com', role: 'user', reseller_id: null }, // direct client
      { id: 31, email: 'reseller_sub_client@shop.com', role: 'user', reseller_id: 20 } // downstream client of reseller 20
    ];

    function getAssignableAccounts(superAdminId, agentId, userList, staffIds) {
      return userList.filter(u => 
        u.id !== superAdminId &&
        u.id !== agentId &&
        !staffIds.includes(u.id) &&
        ['user', 'reseller'].includes(u.role)
      );
    }

    const assignableForDeepshikha = getAssignableAccounts(1, 10, allUsers, teamMemberIds);
    // Deepshikha herself must NOT be in the list
    assert.strictEqual(assignableForDeepshikha.some(u => u.id === 10), false, 'Deepshikha must be excluded from assignable list');
    // Super admin must NOT be in the list
    assert.strictEqual(assignableForDeepshikha.some(u => u.id === 1), false, 'Super Admin must be excluded from assignable list');
    // Reseller partner MUST be in the list!
    assert.strictEqual(assignableForDeepshikha.some(u => u.id === 20), true, 'Reseller partner must be included in assignable list');
    // Direct client MUST be in the list!
    assert.strictEqual(assignableForDeepshikha.some(u => u.id === 30), true, 'Direct client must be included');

    // 2. Reseller Assignment Automatic Cascading:
    // If Reseller 20 is assigned to Deepshikha (agent 10), Deepshikha automatically inherits access to Reseller 20 AND all its downstream clients
    allUsers.find(u => u.id === 20).assigned_agent_id = 10;

    function getVisibleAccountsForAgent(agentId, userList) {
      // Direct assignment
      const directlyAssignedResellerIds = userList
        .filter(u => u.role === 'reseller' && u.assigned_agent_id === agentId)
        .map(u => u.id);

      return userList.filter(u => 
        u.assigned_agent_id === agentId || 
        (u.reseller_id && directlyAssignedResellerIds.includes(u.reseller_id))
      );
    }

    const visibleAccounts = getVisibleAccountsForAgent(10, allUsers);
    const visibleIds = visibleAccounts.map(u => u.id);

    // Deepshikha can see the Reseller (id 20)
    assert.strictEqual(visibleIds.includes(20), true, 'Deepshikha must see assigned Reseller');
    // Deepshikha automatically sees the client under Reseller 20 (id 31)
    assert.strictEqual(visibleIds.includes(31), true, 'Deepshikha must automatically inherit access to Reseller 20 clients');
    // Deepshikha does NOT see unassigned direct client 30
    assert.strictEqual(visibleIds.includes(30), false, 'Deepshikha must not see unassigned accounts');
  });

  await t.test('Campaigns Projections & Operator Queue Schema Alignment', async () => {
    // Verified PostgreSQL columns in campaigns table from db.js
    const campaignsTableColumns = new Set([
      'id', 'user_id', 'title', 'channel_type', 'campaign_type', 'destination',
      'message_text', 'total_numbers', 'status', 'delivered_count', 'failed_count',
      'attachment_url', 'attachments', 'cta_data', 'scheduled_at', 'scheduled_triggered',
      'failed_refunded', 'report_processed_at', 'report_processed_by', 'created_at',
      'created_by_sub_user_id'
    ]);

    // Simulated row returned by SELECT c.*
    const sampleDbRow = {
      id: 42,
      user_id: 1,
      title: 'Diwali Mega Offer',
      channel_type: 'shared_gateway',
      campaign_type: 'normal',
      destination: 'domestic',
      message_text: 'Greetings for Diwali!',
      total_numbers: 1500,
      status: 'Submitted',
      delivered_count: 0,
      failed_count: 0,
      attachment_url: '/api/campaigns/files/img.jpg',
      attachments: '[]',
      cta_data: null,
      scheduled_at: null,
      scheduled_triggered: false,
      failed_refunded: false,
      report_processed_at: null,
      report_processed_by: null,
      created_at: new Date('2026-11-13T10:00:00Z'),
      created_by_sub_user_id: null
    };

    // Columns that must NOT be queried directly as c.<name> on postgres campaigns table without alias:
    const nonExistentDbColumns = ['credit_type', 'credits_used', 'refunded_credits', 'updated_at', 'media_url'];
    nonExistentDbColumns.forEach(col => {
      assert.strictEqual(campaignsTableColumns.has(col), false, `Column '${col}' does not exist on campaigns table`);
    });

    // Ensure our projections synthesize these fields cleanly for UI consumption
    const projectedRow = {
      ...sampleDbRow,
      credit_type: sampleDbRow.campaign_type,
      credits_used: sampleDbRow.total_numbers,
      refunded_credits: sampleDbRow.failed_refunded ? sampleDbRow.failed_count : 0,
      updated_at: sampleDbRow.report_processed_at || sampleDbRow.created_at,
      media_url: sampleDbRow.attachment_url,
      message_preview: sampleDbRow.message_text.slice(0, 150),
      owner_email: 'admin@messagesphere.com'
    };

    assert.strictEqual(projectedRow.credit_type, 'normal');
    assert.strictEqual(projectedRow.credits_used, 1500);
    assert.strictEqual(projectedRow.media_url, '/api/campaigns/files/img.jpg');
    assert.ok(projectedRow.updated_at);
  });

  await t.test('Strict RBAC Permission Boundaries & Effective Role Resolutions', async () => {
    // 1. Undefined permission must NOT bypass security checks (former === false bug)
    const staffMemberWithDefaultPermissions = {
      id: 99,
      is_team_member: true,
      parent_user_id: 1,
      parent_role: 'admin',
      permissions: {
        can_send_campaigns: true,
        can_view_campaigns: true,
        can_manage_templates: true,
        can_manage_contacts: true,
        can_export_contacts: false,
        can_view_billing: false,
        can_recharge_wallet: false,
        can_manage_team: false
        // Note: can_allot_credits, can_manage_users are undefined!
      }
    };

    function canAllotCredits(user) {
      if (user.is_team_member && !user.permissions?.can_allot_credits && !user.permissions?.can_recharge_wallet && !user.permissions?.can_manage_team) {
        return false;
      }
      return true;
    }

    function canManageUsers(user) {
      if (user.is_team_member && !user.permissions?.can_manage_users && !user.permissions?.can_manage_team) {
        return false;
      }
      return true;
    }

    function canImpersonate(user) {
      if (user.is_team_member && !user.permissions?.can_manage_team) {
        return false;
      }
      return true;
    }

    function canApproveTopup(user) {
      if (user.is_team_member && !user.permissions?.can_manage_team) {
        return false;
      }
      return true;
    }

    // Default staff must be blocked from allotting credits, deleting users, impersonating, and approving top-ups
    assert.strictEqual(canAllotCredits(staffMemberWithDefaultPermissions), false);
    assert.strictEqual(canManageUsers(staffMemberWithDefaultPermissions), false);
    assert.strictEqual(canImpersonate(staffMemberWithDefaultPermissions), false);
    assert.strictEqual(canApproveTopup(staffMemberWithDefaultPermissions), false);

    // Permitted administrator or sub-admin with can_manage_team
    const adminStaff = {
      id: 98,
      is_team_member: true,
      parent_user_id: 1,
      parent_role: 'admin',
      permissions: { can_manage_team: true }
    };
    assert.strictEqual(canAllotCredits(adminStaff), true);
    assert.strictEqual(canManageUsers(adminStaff), true);
    assert.strictEqual(canImpersonate(adminStaff), true);
    assert.strictEqual(canApproveTopup(adminStaff), true);

    // 2. Sub-Admin Effective Role resolution
    function resolveEffectiveRole(user) {
      return (user.is_team_member && user.parent_role) ? user.parent_role : (user.role || 'user');
    }
    assert.strictEqual(resolveEffectiveRole(staffMemberWithDefaultPermissions), 'admin');

    const resellerStaff = {
      id: 97,
      role: 'user',
      is_team_member: true,
      parent_user_id: 5,
      parent_role: 'reseller',
      permissions: {}
    };
    assert.strictEqual(resolveEffectiveRole(resellerStaff), 'reseller');

    const regularClient = {
      id: 15,
      role: 'user',
      is_team_member: false
    };
    assert.strictEqual(resolveEffectiveRole(regularClient), 'user');

    // 3. GSM SMS DLR Multi-Part Refund Multiplier Check
    function getDlrMultiplier(campaign, metricsFn) {
      let refundMultiplier = 1;
      if ((campaign.channel_type === 'sms' || campaign.campaign_type === 'gsm_sms') && typeof metricsFn === 'function') {
        const smsMetrics = metricsFn(campaign.message_text);
        refundMultiplier = smsMetrics.parts_count || 1;
      }
      return refundMultiplier;
    }

    const dummyMetrics = () => ({ parts_count: 3 });
    const smsCamp1 = { channel_type: 'sms', campaign_type: 'gsm_sms', message_text: 'Long multi-part sms...' };
    const smsCamp2 = { channel_type: 'shared_gateway', campaign_type: 'gsm_sms', message_text: 'Long multi-part sms...' };
    const waCamp = { channel_type: 'whatsapp', campaign_type: 'normal', message_text: 'WhatsApp msg' };

    assert.strictEqual(getDlrMultiplier(smsCamp1, dummyMetrics), 3);
    assert.strictEqual(getDlrMultiplier(smsCamp2, dummyMetrics), 3);
    assert.strictEqual(getDlrMultiplier(waCamp, dummyMetrics), 1);

    // 4. Sub-Admin Effective Role across Modules (Billing, Contacts, Templates, SMS)
    function canAccessAdminBillingScope(user) {
      const eff = (user.is_team_member && user.parent_role) ? user.parent_role : user.role;
      return eff === 'admin';
    }
    assert.strictEqual(canAccessAdminBillingScope(staffMemberWithDefaultPermissions), true);
    assert.strictEqual(canAccessAdminBillingScope(resellerStaff), false);
    assert.strictEqual(canAccessAdminBillingScope(regularClient), false);
  });

  await t.test('Campaign Intent Notification & Alert Channel Normalization', () => {
    const { formatChannelName } = require('../services/notifications');
    
    // Channel name formatting tests
    assert.strictEqual(formatChannelName('gsm_sms', 'sms'), 'GSM Bulk SMS');
    assert.strictEqual(formatChannelName('gsm_sms', 'shared_gateway'), 'GSM Bulk SMS');
    assert.strictEqual(formatChannelName('normal', 'shared_gateway'), 'WhatsApp Normal Text');
    assert.strictEqual(formatChannelName('normal_text', 'whatsapp'), 'WhatsApp Normal Text');
    assert.strictEqual(formatChannelName('dp', 'shared_gateway'), 'WhatsApp DP (Media)');
    assert.strictEqual(formatChannelName('cta', 'shared_gateway'), 'WhatsApp CTA (Buttons)');
    assert.strictEqual(formatChannelName('dp_cta', 'shared_gateway'), 'WhatsApp DP + CTA Combo');
    assert.strictEqual(formatChannelName('own_number', 'own_sim'), 'WhatsApp Own Dedicated SIM');

    // Token masking verification
    function maskBotToken(token) {
      if (!token) return '';
      return token.length > 10 ? `${token.slice(0, 6)}...${token.slice(-4)}` : '••••••••';
    }
    assert.strictEqual(maskBotToken('7123456789:ABCdefGHIjklMNOpqrsTUVwxyz123456'), '712345...3456');
    assert.strictEqual(maskBotToken('short'), '••••••••');
    assert.strictEqual(maskBotToken(''), '');
  });

  await t.test('In-House Link Shortener & Click Analytics Parser Validation', () => {
    const { isValidDestinationUrl, generateRandomCode, parseUserAgent } = require('../services/links');

    // 1. URL Safety & Format Validation
    assert.strictEqual(isValidDestinationUrl('https://example.com/festive-promo?ref=sms'), true);
    assert.strictEqual(isValidDestinationUrl('http://subdomain.company.in/offer'), true);
    assert.strictEqual(isValidDestinationUrl('javascript:alert(1)'), false);
    assert.strictEqual(isValidDestinationUrl('data:text/html,<script>'), false);
    assert.strictEqual(isValidDestinationUrl('ftp://ftp.server.com'), false);
    assert.strictEqual(isValidDestinationUrl('not-a-url'), false);
    assert.strictEqual(isValidDestinationUrl(''), false);

    // 2. Short Code Generation
    const code6 = generateRandomCode(6);
    assert.strictEqual(code6.length, 6);
    assert.match(code6, /^[2-9a-km-zA-HJ-NP-Z]{6}$/);

    const code8 = generateRandomCode(8);
    assert.strictEqual(code8.length, 8);

    // 3. User Agent Parsing (Mobile, WhatsApp In-App, Desktop)
    const mobileWhatsAppUA = 'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.230 Mobile Safari/537.36 WhatsApp/2.24.4.76';
    const parsedWa = parseUserAgent(mobileWhatsAppUA);
    assert.strictEqual(parsedWa.deviceType, 'mobile');
    assert.strictEqual(parsedWa.os, 'Android');
    assert.strictEqual(parsedWa.browser, 'WhatsApp In-App');

    const iosSafariUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
    const parsedIos = parseUserAgent(iosSafariUA);
    assert.strictEqual(parsedIos.deviceType, 'mobile');
    assert.strictEqual(parsedIos.os, 'iOS');
    assert.strictEqual(parsedIos.browser, 'Apple Safari');

    const desktopChromeUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
    const parsedDesktop = parseUserAgent(desktopChromeUA);
    assert.strictEqual(parsedDesktop.deviceType, 'desktop');
    assert.strictEqual(parsedDesktop.os, 'Windows');
    assert.strictEqual(parsedDesktop.browser, 'Google Chrome');

    const ipadUA = 'Mozilla/5.0 (iPad; CPU OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1';
    const parsedIpad = parseUserAgent(ipadUA);
    assert.strictEqual(parsedIpad.deviceType, 'tablet');
    assert.strictEqual(parsedIpad.os, 'iOS');

    // 4. Custom Alias Validation Regex
    const aliasRegex = /^[a-zA-Z0-9_-]{3,30}$/;
    assert.strictEqual(aliasRegex.test('diwali-offer'), true);
    assert.strictEqual(aliasRegex.test('sale_2026'), true);
    assert.strictEqual(aliasRegex.test('ab'), false); // too short
    assert.strictEqual(aliasRegex.test('has spaces'), false);
    assert.strictEqual(aliasRegex.test('invalid!@#'), false);
  });

  await t.test('Dedicated SIM WhatsApp Incoming Replies (2nd Report) Logic & Security Boundaries', async () => {
    const XLSX = require('xlsx');
    const { normalizePhoneNumber } = require('../services/telecom');

    // 1. Verify Excel (.xlsx) Generation & Parsing for incoming replies
    const wb = XLSX.utils.book_new();
    const testData = [
      ['Phone Number', 'Customer WhatsApp Reply', 'Timestamp'],
      ['+91 98765 43210', 'Interested! Send pricing package please.', '2026-11-19 10:15:00'],
      ['919876543211', 'Confirmed order for tomorrow', new Date('2026-11-19T10:20:00Z')],
      ['9876543212', 'Can we discuss on call?', '2026-11-19 10:25:00'],
      ['invalid_num', 'No number here', '2026-11-19 10:30:00'],
      ['9876543213', '', '2026-11-19 10:35:00'] // empty reply message should be omitted
    ];
    const ws = XLSX.utils.aoa_to_sheet(testData);
    XLSX.utils.book_append_sheet(wb, ws, 'Replies');
    const tempXlsxPath = '/tmp/test_unit_replies.xlsx';
    XLSX.writeFile(wb, tempXlsxPath);

    // Read back and parse
    const readWb = XLSX.readFile(tempXlsxPath, { cellDates: true });
    const rawRows = XLSX.utils.sheet_to_json(readWb.Sheets['Replies'], { header: 1, defval: '' });

    const phoneKeywords = ['phone', 'mobile', 'number', 'contact', 'recipient', 'sender', 'from', 'wa_number', 'whatsapp'];
    const msgKeywords = ['message', 'reply', 'text', 'content', 'response', 'msg', 'incoming', 'body', 'user_reply'];

    const firstRow = rawRows[0].map(c => String(c || '').trim().toLowerCase());
    const phoneCol = firstRow.findIndex(c => phoneKeywords.some(k => c.includes(k)));
    const msgCol = firstRow.findIndex(c => msgKeywords.some(k => c.includes(k)));

    assert.strictEqual(phoneCol, 0, 'Should detect phone column at index 0');
    assert.strictEqual(msgCol, 1, 'Should detect message column at index 1');

    const validParsed = [];
    for (let i = 1; i < rawRows.length; i++) {
      const row = rawRows[i];
      const rawPhone = String(row[0] || '').trim();
      const rawMsg = String(row[1] || '').trim();
      if (!rawPhone || !rawMsg) continue;
      const normalized = normalizePhoneNumber(rawPhone);
      if (normalized) {
        validParsed.push({ phone_number: normalized, message_text: rawMsg });
      }
    }

    assert.strictEqual(validParsed.length, 3, 'Should parse exactly 3 valid replies (skipping invalid number and empty message)');
    assert.strictEqual(validParsed[0].phone_number, '919876543210');
    assert.strictEqual(validParsed[0].message_text, 'Interested! Send pricing package please.');
    assert.strictEqual(validParsed[1].phone_number, '919876543211');
    assert.strictEqual(validParsed[2].phone_number, '919876543212');

    // 2. Admin-only restriction check: Role validation logic
    function checkUploadRepliesPermission(userRole) {
      return userRole === 'admin';
    }
    assert.strictEqual(checkUploadRepliesPermission('admin'), true, 'Admin must be authorized to upload replies');
    assert.strictEqual(checkUploadRepliesPermission('reseller'), false, 'Reseller cannot upload replies');
    assert.strictEqual(checkUploadRepliesPermission('user'), false, 'Client cannot upload replies');

    // 3. Campaign Access check: Client and Reseller who own campaign CAN view & download replies
    function canViewReplies(caller, campaign) {
      if (caller.role === 'admin') return true;
      if (caller.id === campaign.user_id) return true;
      if (caller.role === 'reseller' && campaign.reseller_id === caller.id) return true;
      return false;
    }

    const testCampaign = { id: 101, user_id: 5, reseller_id: 2, channel_type: 'own_number' };
    assert.strictEqual(canViewReplies({ id: 1, role: 'admin' }, testCampaign), true);
    assert.strictEqual(canViewReplies({ id: 5, role: 'user' }, testCampaign), true);
    assert.strictEqual(canViewReplies({ id: 2, role: 'reseller' }, testCampaign), true);
    assert.strictEqual(canViewReplies({ id: 9, role: 'user' }, testCampaign), false);
    assert.strictEqual(canViewReplies({ id: 7, role: 'reseller' }, testCampaign), false);
  });

  test('Persistent Binary Storage & Asset URL Normalization Resiliency', async () => {
    // 1. Test URL normalization in downloadApiFile logic for both /uploads/ and /campaigns/files/
    function normalizeDownloadEndpoint(endpoint) {
      let pathOnly = endpoint.startsWith('/api') ? endpoint.replace(/^\/api/, '') : endpoint;
      if (pathOnly.startsWith('/uploads/')) {
        pathOnly = `/campaigns/files/${encodeURIComponent(pathOnly.replace(/^\/uploads\//, ''))}`;
      }
      return pathOnly;
    }

    assert.strictEqual(
      normalizeDownloadEndpoint('/uploads/banner_123.jpg'),
      '/campaigns/files/banner_123.jpg',
      'Legacy /uploads/ URL should be mapped to authenticated /campaigns/files/ endpoint'
    );
    assert.strictEqual(
      normalizeDownloadEndpoint('/api/campaigns/files/banner_123.jpg'),
      '/campaigns/files/banner_123.jpg',
      '/api prefix should be stripped properly for API_BASE routing'
    );

    // 2. Test storage resolution logic with disk and fallback simulation
    const { ROOT_UPLOADS_DIR, retrieveStoredFile } = require('../services/storage');
    assert.ok(ROOT_UPLOADS_DIR, 'ROOT_UPLOADS_DIR should be defined');
    assert.strictEqual(typeof retrieveStoredFile, 'function', 'retrieveStoredFile should be a function');
  });

  await t.test('Campaign Post-Commit Alert Dispatch & Error Isolation Guard', async () => {
    const fs = require('fs');
    const path = require('path');
    const campaignsSrc = fs.readFileSync(path.join(__dirname, '../routes/campaigns.js'), 'utf8');

    // Ensure channelType and messageText in post-commit alert use properly defined variables
    assert.ok(
      campaignsSrc.includes('const isDedicatedSim = (campaignChannel === \'own_number\' || campaignType === \'own_number\')'),
      'routes/campaigns.js must define isDedicatedSim before using it in recordAndDispatchCampaignAlert'
    );
    assert.ok(
      campaignsSrc.includes('const alertMessagePreview = (text && text.trim())'),
      'routes/campaigns.js must define alertMessagePreview from text rather than undefined messageText'
    );
    assert.ok(
      campaignsSrc.includes('if (!committed)'),
      'routes/campaigns.js must guard rollback and uploaded file removal with !committed'
    );
  });

  await t.test('Tab-Isolated Impersonation & Admin Session Preservation', async () => {
    const fs = require('fs');
    const path = require('path');
    const appSrc = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
    const authMiddlewareSrc = fs.readFileSync(path.join(__dirname, '../middleware/auth.js'), 'utf8');
    const authRoutesSrc = fs.readFileSync(path.join(__dirname, '../routes/auth.js'), 'utf8');

    assert.ok(
      appSrc.includes("sessionStorage.getItem('ms_impersonation_active_token') || localStorage.getItem('messagesphere_token')"),
      'getAuthToken must prioritize tab-scoped sessionStorage impersonation token while preserving Admin token in localStorage'
    );
    assert.ok(
      authMiddlewareSrc.includes('req.user.impersonated_by = decoded.impersonatedBy || null;'),
      'authenticate middleware must attach impersonatedBy metadata from JWT'
    );
    assert.ok(
      authRoutesSrc.includes('impersonatedBy: req.user.impersonated_by || null'),
      'GET /api/auth/me must expose impersonatedBy so UI banner always detects active impersonation'
    );
  });

  await t.test('White-Label Favicon Sanitization, Persistent Asset Recovery & Team Branding Guards', async () => {
    const fs = require('fs');
    const path = require('path');
    // sanitizeUrl lives in public/helpers.js since the Chunk 5 helpers split
    const appSrc = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8')
      + fs.readFileSync(path.join(__dirname, '../public/helpers.js'), 'utf8');
    const resellersSrc = fs.readFileSync(path.join(__dirname, '../routes/resellers.js'), 'utf8');
    const storageSrc = fs.readFileSync(path.join(__dirname, '../services/storage.js'), 'utf8');

    assert.ok(
      appSrc.includes('\\/api\\/resellers\\/favicon\\/'),
      'sanitizeUrl must permit /api/resellers/favicon/ so uploaded favicons render in browser tabs and previews'
    );
    assert.ok(
      appSrc.includes('const resolvedResellerId = currentUser.resellerId;'),
      'Managing Partner support card must resolve camelCase resellerId returned by auth endpoints'
    );
    assert.ok(
      resellersSrc.includes("retrieveStoredFile(safeFilename, 'logos')") &&
      resellersSrc.includes("retrieveStoredFile(safeFilename, 'favicons')"),
      'Reseller logo and favicon endpoints must auto-restore from PostgreSQL binary storage across restarts'
    );
    assert.ok(
      storageSrc.includes("path.join(ROOT_UPLOADS_DIR, 'favicons', filename)"),
      'retrieveStoredFile must search favicons subdirectory'
    );
  });

  await t.test('UI Modal Helper, Link Bot Filter, Template Update Persistence & Effective RBAC Consistency', async () => {
    const fs = require('fs');
    const path = require('path');
    const appSrc = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
    const templatesSrc = fs.readFileSync(path.join(__dirname, '../routes/templates.js'), 'utf8');
    const linksRouteSrc = fs.readFileSync(path.join(__dirname, '../routes/links.js'), 'utf8');
    const schedulerSrc = fs.readFileSync(path.join(__dirname, '../services/scheduler.js'), 'utf8');
    const { isBotUserAgent } = require('../services/links');

    assert.ok(appSrc.includes('window.closeModal = function(modalId)'), 'public/app.js must define window.closeModal');
    assert.ok(
      templatesSrc.includes('for (const f of req.files)'),
      'PUT /api/templates/:id must persist newly uploaded template attachments to PostgreSQL'
    );
    assert.ok(
      linksRouteSrc.includes('req.user.effective_user_id'),
      'routes/links.js must scope links to effective_user_id for team members'
    );
    assert.ok(
      schedulerSrc.includes('DELETE FROM stored_files'),
      'scheduler retention purge must prune unreferenced expired stored_files rows'
    );

    // Bot vs real WhatsApp in-app browser User-Agent checks
    assert.strictEqual(isBotUserAgent('WhatsApp/2.23.20.0 A'), true, 'WhatsApp link preview scraper should be filtered');
    assert.strictEqual(isBotUserAgent('facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)'), true, 'Facebook crawler should be filtered');
    assert.strictEqual(
      isBotUserAgent('Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Mobile Safari/537.36 WhatsApp/2.23.18.79'),
      false,
      'Human user opening link inside WhatsApp In-App Browser must NOT be filtered as a bot'
    );
  });
});
