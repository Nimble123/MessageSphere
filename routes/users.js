const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const { query, getClient, initializeUserCredits, CREDIT_TYPES, DESTINATIONS } = require('../db');
const { authenticate, requireRoles, getEffectiveRole, isRootAdmin, JWT_SECRET } = require('../middleware/auth');
const { logAudit } = require('../services/audit');
const { isValidEmail } = require('../services/telecom');
const { loginEmailChangeDecision } = require('../services/loginEmail');
const { hashPassword } = require('../services/hasher');

// GET /api/users - List users
router.get('/', authenticate, requireRoles('admin', 'reseller'), async (req, res) => {
  try {
    let usersQuery = '';
    let params = [];
    const limit = req.query.limit ? Math.min(parseInt(req.query.limit, 10) || 50, 500) : (req.query.all === 'true' ? 500 : 100);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const paginationClause = ` LIMIT ${limit} OFFSET ${offset}`;

    const effectiveRole = (req.user.is_team_member && req.user.parent_role) ? req.user.parent_role : req.user.role;
    const parentId = req.user.effective_user_id || req.user.id;
    const isStaffAgent = req.user.is_team_member && !req.user.permissions?.can_manage_team;

    if (effectiveRole === 'admin') {
      if (req.user.is_team_member && req.user.permissions?.can_manage_users === false) {
        return res.status(403).json({ error: 'Permission Denied: Your staff account does not have permission to view or manage users.' });
      }

      let agentFilterSql = '';
      params = [req.user.id];

      if (isStaffAgent) {
        params.push(req.user.id);
        agentFilterSql = `
          AND (
            u.assigned_agent_id = $2
            OR u.reseller_id IN (
              SELECT res.id FROM users res 
              WHERE res.role = 'reseller' 
                AND (
                  res.assigned_agent_id = $2 
                  OR res.assigned_agent_id IN (
                    SELECT tm_cov.user_id FROM team_members tm_cov 
                    WHERE tm_cov.parent_user_id = $1 AND tm_cov.is_on_leave = TRUE AND tm_cov.backup_agent_id = $2
                  )
                )
            )
            OR u.assigned_agent_id IN (
              SELECT tm_cov.user_id FROM team_members tm_cov 
              WHERE tm_cov.parent_user_id = $1 AND tm_cov.is_on_leave = TRUE AND tm_cov.backup_agent_id = $2
            )
          )
        `;
      } else if (req.query.agent_id) {
        if (req.query.agent_id === 'unassigned') {
          agentFilterSql = ` AND u.assigned_agent_id IS NULL AND (u.reseller_id IS NULL OR u.reseller_id IN (SELECT res.id FROM users res WHERE res.role = 'reseller' AND res.assigned_agent_id IS NULL))`;
        } else {
          const filterAgentId = parseInt(req.query.agent_id, 10);
          if (!isNaN(filterAgentId)) {
            params.push(filterAgentId);
            agentFilterSql = `
              AND (
                u.assigned_agent_id = $${params.length}
                OR u.reseller_id IN (
                  SELECT res.id FROM users res WHERE res.role = 'reseller' AND res.assigned_agent_id = $${params.length}
                )
              )
            `;
          }
        }
      }

      usersQuery = `
        SELECT u.id, u.email, u.role, u.is_blocked, u.pending_approval, u.reseller_id, u.full_name, u.company_name, u.phone, u.business_address, u.gstin, u.created_at, u.tax_mode, u.refund_destination, u.assigned_agent_id,
               r.email AS reseller_email, r.full_name AS reseller_full_name, r.company_name AS reseller_company_name,
               ag.email AS agent_email, ag.full_name AS agent_full_name,
               (
                 CASE 
                   WHEN ${isStaffAgent ? `u.assigned_agent_id != $2` : `FALSE`} THEN TRUE 
                   ELSE FALSE 
                 END
               ) AS is_temporary_coverage,
               ag.full_name AS primary_agent_name
        FROM users u
        LEFT JOIN users r ON u.reseller_id = r.id
        LEFT JOIN users ag ON u.assigned_agent_id = ag.id
        WHERE u.id != $1
          AND u.id NOT IN (SELECT user_id FROM team_members)
          ${agentFilterSql}
        ORDER BY u.created_at DESC
        ${paginationClause}
      `;
    } else {
      let agentFilterSql = '';
      params = [parentId];

      if (isStaffAgent) {
        // Scoped strictly to staff agent's direct portfolio + active leave backup coverage
        params.push(req.user.id);
        agentFilterSql = `
          AND (
            u.assigned_agent_id = $2 
            OR u.assigned_agent_id IN (
              SELECT tm_cov.user_id 
              FROM team_members tm_cov 
              WHERE tm_cov.parent_user_id = $1 
                AND tm_cov.is_on_leave = TRUE 
                AND tm_cov.backup_agent_id = $2
            )
          )
        `;
      } else if (req.query.agent_id) {
        if (req.query.agent_id === 'unassigned') {
          agentFilterSql = ` AND u.assigned_agent_id IS NULL`;
        } else {
          const filterAgentId = parseInt(req.query.agent_id, 10);
          if (!isNaN(filterAgentId)) {
            params.push(filterAgentId);
            agentFilterSql = ` AND u.assigned_agent_id = $${params.length}`;
          }
        }
      }

      usersQuery = `
        SELECT u.id, u.email, u.role, u.is_blocked, u.pending_approval, u.reseller_id, u.full_name, u.company_name, u.phone, u.business_address, u.gstin, u.created_at, u.tax_mode, u.refund_destination, u.assigned_agent_id,
               r.email AS reseller_email, r.full_name AS reseller_full_name, r.company_name AS reseller_company_name,
               ag.email AS agent_email, ag.full_name AS agent_full_name,
               CASE 
                 WHEN ${isStaffAgent ? `u.assigned_agent_id != $2` : `FALSE`} THEN TRUE 
                 ELSE FALSE 
               END AS is_temporary_coverage,
               ag.full_name AS primary_agent_name
        FROM users u
        LEFT JOIN users r ON u.reseller_id = r.id
        LEFT JOIN users ag ON u.assigned_agent_id = ag.id
        WHERE u.reseller_id = $1 
          AND u.id NOT IN (SELECT user_id FROM team_members)
          ${agentFilterSql}
        ORDER BY u.created_at DESC
        ${paginationClause}
      `;
    }

    const usersResult = await query(usersQuery, params);
    const userList = usersResult.rows;

    if (userList.length === 0) {
      return res.json([]);
    }

    // Fetch credits for these users
    const userIds = userList.map(u => u.id);
    const creditsResult = await query(
      `SELECT user_id, credit_type, destination, balance, rate_inr FROM user_credits WHERE user_id = ANY($1::int[])`,
      [userIds]
    );

    const creditsMap = {};
    creditsResult.rows.forEach(r => {
      if (!creditsMap[r.user_id]) creditsMap[r.user_id] = {};
      creditsMap[r.user_id][`credits_${r.credit_type}_${r.destination}`] = parseInt(r.balance, 10);
      creditsMap[r.user_id][`rate_${r.credit_type}_${r.destination}`] = parseFloat(r.rate_inr) || 0.1500;
    });

    const response = userList.map(u => ({
      id: u.id,
      email: u.email,
      role: u.role,
      isBlocked: u.is_blocked,
      pendingApproval: Boolean(u.pending_approval),
      resellerId: u.reseller_id,
      resellerEmail: u.reseller_email,
      resellerFullName: u.reseller_full_name,
      resellerCompanyName: u.reseller_company_name,
      fullName: u.full_name,
      companyName: u.company_name,
      phone: u.phone,
      businessAddress: u.business_address,
      gstin: u.gstin,
      taxMode: u.tax_mode || 'non_gst',
      refundDestination: u.refund_destination || 'user',
      assignedAgentId: u.assigned_agent_id || null,
      agentEmail: u.agent_email || null,
      agentFullName: u.agent_full_name || null,
      isTemporaryCoverage: Boolean(u.is_temporary_coverage),
      primaryAgentName: u.primary_agent_name || u.agent_full_name || null,
      createdAt: u.created_at,
      ...(creditsMap[u.id] || {})
    }));

    return res.json(response);
  } catch (err) {
    console.error('List users error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/users/:id/360 - Comprehensive User 360 Profile
router.get('/:id/360', authenticate, async (req, res) => {
  try {
    const rawId = req.params.id;
    const targetId = rawId === 'me' ? req.user.id : parseInt(rawId, 10);
    if (isNaN(targetId)) return res.status(400).json({ error: 'Invalid user ID' });

    // Authorization (team members act within their parent account's scope):
    // admin: can view anyone
    // reseller: can view self or users under their reseller_id
    // user: can only view self
    const effectiveRole360 = getEffectiveRole(req.user);
    const effectiveId360 = req.user.effective_user_id || req.user.id;
    if (effectiveRole360 === 'admin' && req.user.is_team_member && req.user.permissions?.can_manage_users === false) {
      return res.status(403).json({ error: 'Permission denied: Your staff account does not have permission to view user profiles.' });
    }
    if (effectiveRole360 === 'user' && targetId !== effectiveId360) {
      return res.status(403).json({ error: 'Permission denied: You can only view your own 360 profile.' });
    }

    if (effectiveRole360 === 'reseller' && targetId !== effectiveId360) {
      const parentCheck = await query('SELECT reseller_id FROM users WHERE id = $1', [targetId]);
      if (!parentCheck.rows.length || parentCheck.rows[0].reseller_id !== effectiveId360) {
        return res.status(403).json({ error: 'Permission denied: This user is not under your reseller account.' });
      }
    }

    // 1. User base profile & managing reseller
    const userResult = await query(`
      SELECT u.id, u.email, u.role, u.is_blocked, u.pending_approval, u.reseller_id, u.full_name, u.company_name, u.phone, u.business_address, u.gstin, u.tax_mode, u.refund_destination, u.created_at,
             r.email AS reseller_email, r.full_name AS reseller_name
      FROM users u
      LEFT JOIN users r ON u.reseller_id = r.id
      WHERE u.id = $1
    `, [targetId]);

    if (!userResult.rows.length) {
      return res.status(404).json({ error: 'User not found' });
    }
    const user = userResult.rows[0];

    // 2. Credits breakdown
    const creditsResult = await query(`
      SELECT credit_type, destination, balance, rate_inr
      FROM user_credits
      WHERE user_id = $1
      ORDER BY destination, credit_type
    `, [targetId]);

    let totalDomestic = 0;
    let totalInternational = 0;
    const creditBalances = {};
    const creditRates = {};
    creditsResult.rows.forEach(r => {
      const bal = parseInt(r.balance, 10) || 0;
      creditBalances[`${r.credit_type}_${r.destination}`] = bal;
      creditRates[`${r.credit_type}_${r.destination}`] = parseFloat(r.rate_inr) || 0.1500;
      if (r.destination === 'domestic') totalDomestic += bal;
      else if (r.destination === 'international') totalInternational += bal;
    });

    // Sub-clients & White-label profile if this user is a reseller
    let resellerClients = [];
    let resellerProfile = null;
    let targetUserIds = [targetId];

    if (user.role === 'reseller') {
      const clientsResult = await query(`
        SELECT u.id, u.email, u.full_name, u.company_name, u.phone, u.is_blocked, u.created_at,
          COALESCE((SELECT SUM(balance) FROM user_credits WHERE user_id = u.id AND destination = 'domestic'), 0)::bigint AS dom_balance,
          COALESCE((SELECT SUM(balance) FROM user_credits WHERE user_id = u.id AND destination = 'international'), 0)::bigint AS intl_balance,
          (SELECT COUNT(*) FROM campaigns WHERE user_id = u.id)::int AS campaign_count,
          COALESCE((SELECT SUM(total_numbers) FROM campaigns WHERE user_id = u.id), 0)::bigint AS total_recipients
        FROM users u
        WHERE u.reseller_id = $1
        ORDER BY u.created_at DESC
      `, [targetId]);
      resellerClients = clientsResult.rows;
      if (resellerClients.length > 0) {
        targetUserIds = [targetId, ...resellerClients.map(c => c.id)];
      }

      const rpRes = await query(`SELECT * FROM reseller_profiles WHERE reseller_id = $1`, [targetId]);
      resellerProfile = rpRes.rows[0] || null;
    }

    // 3. Campaign Performance Stats (Self + Clients for Reseller)
    const campaignStatsResult = await query(`
      SELECT 
        COUNT(*)::int AS total_campaigns,
        COALESCE(SUM(total_numbers), 0)::bigint AS total_numbers,
        COALESCE(SUM(delivered_count), 0)::bigint AS delivered_count,
        COALESCE(SUM(failed_count), 0)::bigint AS failed_count,
        COUNT(CASE WHEN status = 'Submitted' THEN 1 END)::int AS pending_count,
        COUNT(CASE WHEN status = 'Approved' THEN 1 END)::int AS approved_count,
        COUNT(CASE WHEN status = 'Completed' THEN 1 END)::int AS completed_count,
        COUNT(CASE WHEN status = 'Report Updated' THEN 1 END)::int AS reported_count,
        COUNT(CASE WHEN status = 'Rejected' THEN 1 END)::int AS rejected_count
      FROM campaigns
      WHERE user_id = ANY($1::int[])
    `, [targetUserIds]);
    const campaignStats = campaignStatsResult.rows[0] || {};
    const totalDelivered = Number(campaignStats.delivered_count || 0);
    const totalSent = Number(campaignStats.total_numbers || 0);
    const deliveryRate = totalSent > 0 ? Math.round((totalDelivered / totalSent) * 100) : 0;

    // 4. Recent Campaigns (up to 12)
    const recentCampaignsResult = await query(`
      SELECT c.id, c.user_id, c.title, c.campaign_type, c.destination, c.total_numbers, c.status, c.delivered_count, c.failed_count, c.created_at,
             u.email AS user_email, u.full_name AS user_name
      FROM campaigns c
      JOIN users u ON c.user_id = u.id
      WHERE c.user_id = ANY($1::int[])
      ORDER BY c.created_at DESC
      LIMIT 12
    `, [targetUserIds]);

    // 5. Recent Credit Transactions (up to 50)
    const transactionsResult = await query(`
      SELECT ct.id, ct.from_user_id, ct.to_user_id, ct.credit_type, ct.destination, ct.amount, ct.reason, ct.created_at,
             ct.direction, ct.refund_campaign_id, ct.refund_client_email,
             fu.email AS from_email, tu.email AS to_email,
             fu.full_name AS from_name, tu.full_name AS to_name,
             COALESCE(uc.rate_inr, 
               CASE 
                 WHEN ct.credit_type = 'gsm_sms' AND ct.destination = 'international' THEN 1.5000
                 WHEN ct.credit_type = 'gsm_sms' THEN 0.1200
                 WHEN ct.credit_type = 'dp' AND ct.destination = 'international' THEN 2.5000
                 WHEN ct.credit_type = 'dp' THEN 0.2800
                 WHEN ct.credit_type = 'cta' AND ct.destination = 'international' THEN 2.5000
                 WHEN ct.credit_type = 'cta' THEN 0.2400
                 WHEN ct.credit_type = 'dp_cta' AND ct.destination = 'international' THEN 3.0000
                 WHEN ct.credit_type = 'dp_cta' THEN 0.3500
                 WHEN ct.credit_type = 'own_number' AND ct.destination = 'international' THEN 1.2000
                 WHEN ct.credit_type = 'own_number' THEN 0.0800
                 WHEN ct.destination = 'international' THEN 2.0000
                 ELSE 0.1500
               END
             ) AS rate_inr
      FROM credit_transactions ct
      LEFT JOIN users fu ON ct.from_user_id = fu.id
      LEFT JOIN users tu ON ct.to_user_id = tu.id
      LEFT JOIN user_credits uc ON (uc.user_id = ct.to_user_id AND uc.credit_type = ct.credit_type AND uc.destination = ct.destination)
      WHERE ct.to_user_id = $1 OR ct.from_user_id = $1
      ORDER BY ct.created_at DESC
      LIMIT 150
    `, [targetId]);

    // 6. Audience & Assets summary
    const assetsResult = await query(`
      SELECT 
        (SELECT COUNT(*)::int FROM contact_groups WHERE user_id = $1) AS total_groups,
        (SELECT COUNT(*)::int FROM contacts WHERE user_id = $1) AS total_contacts,
        (SELECT COUNT(*)::int FROM templates WHERE user_id = $1) AS total_templates,
        (SELECT COUNT(*)::int FROM templates WHERE user_id = $1 AND is_approved = TRUE) AS approved_templates,
        (SELECT COUNT(*)::int FROM blacklist WHERE user_id = $1) AS blacklisted_count
    `, [targetId]);
    const assets = assetsResult.rows[0] || {};

    // Sanitize and classify transactions with precise flow types, signs, and badges
    const sanitizedTransactions = transactionsResult.rows.map(t => {
      let reason = t.reason || '';
      let fromEmail = t.from_email || 'System / Platform';
      if (req.user.role !== 'admin') {
        reason = reason
          .replace(/Allotted by (?:reseller|admin)\s*(?:\([^)]*\))?\s*:\s*/gi, 'Telecom Balance Allotment: ')
          .replace(/Deduction by (?:reseller|admin)\s*(?:\([^)]*\))?\s*:\s*/gi, 'Balance Adjustment: ')
          .replace(/\bby reseller\b/gi, 'via Telecom Gateway')
          .replace(/\[Created by [^\]]+ on behalf of account\]/gi, '');
        if (req.user.role === 'user') {
          fromEmail = 'Direct Telecom Platform';
        }
      }

      const dir = t.direction ? String(t.direction).toLowerCase() : null;
      const reasonLower = String(t.reason || '').toLowerCase();
      const isTransferredOut = Number(t.from_user_id) === Number(targetId) && Number(t.to_user_id) !== Number(targetId);
      const isDeduction = dir === 'debit' || (!dir && (reasonLower.includes('deduction') || reasonLower.includes('debit') || reasonLower.includes('burn') || reasonLower.includes('campaign #')));
      const isRefund = !isDeduction && (dir === 'refund' || (!dir && (reasonLower.includes('refund') || reasonLower.includes('auto-refund'))));
      const amt = Math.abs(Number(t.amount) || 0);

      let category = 'allotment';
      let signedAmount = amt;
      let badgeText = 'Allotment (+)';
      let badgeColor = '#15803d';
      let badgeBg = '#ecfdf5';
      let badgeBorder = '#bbf7d0';
      let isCredit = true;

      if (isRefund) {
        category = 'refund';
        signedAmount = amt;
        badgeText = 'Auto-Refund (+)';
        badgeColor = '#0284c7';
        badgeBg = '#f0f9ff';
        badgeBorder = '#bae6fd';
        isCredit = true;
      } else if (isTransferredOut) {
        category = 'allotment_out';
        signedAmount = -amt;
        badgeText = 'Transferred to Client (-)';
        badgeColor = '#d97706';
        badgeBg = '#fffbeb';
        badgeBorder = '#fde68a';
        isCredit = false;
      } else if (isDeduction) {
        category = 'campaign_deduction';
        signedAmount = -amt;
        badgeText = 'Debit (-)';
        badgeColor = '#b91c1c';
        badgeBg = '#fef2f2';
        badgeBorder = '#fecaca';
        isCredit = false;
      }

      return {
        ...t,
        reason,
        from_email: fromEmail,
        to_email: t.to_email,
        to_name: t.to_name,
        category,
        signed_amount: signedAmount,
        badge_text: badgeText,
        badge_color: badgeColor,
        badge_bg: badgeBg,
        badge_border: badgeBorder,
        is_credit: isCredit
      };
    });

    return res.json({
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        isBlocked: user.is_blocked,
        resellerId: user.reseller_id,
        resellerEmail: req.user.role === 'user' ? 'Direct Support' : user.reseller_email,
        resellerName: req.user.role === 'user' ? (user.reseller_company_name || 'Direct Telecom Platform') : user.reseller_name,
        fullName: user.full_name,
        companyName: user.company_name,
        phone: user.phone,
        businessAddress: user.business_address,
        gstin: user.gstin,
        taxMode: user.tax_mode || 'non_gst',
        refundDestination: user.refund_destination || 'user',
        createdAt: user.created_at
      },
      credits: {
        balances: creditBalances,
        rates: creditRates,
        totalDomestic,
        totalInternational,
        totalBalance: totalDomestic + totalInternational
      },
      campaignStats: {
        totalCampaigns: Number(campaignStats.total_campaigns || 0),
        totalNumbers: totalSent,
        deliveredCount: totalDelivered,
        failedCount: Number(campaignStats.failed_count || 0),
        pendingCount: Number(campaignStats.pending_count || 0),
        approvedCount: Number(campaignStats.approved_count || 0),
        completedCount: Number(campaignStats.completed_count || 0),
        reportedCount: Number(campaignStats.reported_count || 0),
        rejectedCount: Number(campaignStats.rejected_count || 0),
        deliveryRate
      },
      recentCampaigns: recentCampaignsResult.rows,
      recentTransactions: sanitizedTransactions,
      resellerClients: resellerClients,
      resellerProfile: resellerProfile,
      assets: {
        totalGroups: Number(assets.total_groups || 0),
        totalContacts: Number(assets.total_contacts || 0),
        totalTemplates: Number(assets.total_templates || 0),
        approvedTemplates: Number(assets.approved_templates || 0),
        blacklistedCount: Number(assets.blacklisted_count || 0)
      }
    });
  } catch (err) {
    console.error('User 360 profile error:', err);
    return res.status(500).json({ error: 'Failed to load user 360 profile' });
  }
});

// POST /api/users - Create a new user
router.post('/', authenticate, requireRoles('admin', 'reseller'), async (req, res) => {
  if (req.user.is_team_member && req.user.permissions?.can_manage_users === false) {
    return res.status(403).json({ error: 'Permission Denied: Your staff account does not have permission to create user accounts.' });
  }
  if (req.user.is_team_member && req.body.role === 'admin') {
    return res.status(403).json({ error: 'Sub-admins cannot create root administrator accounts.' });
  }

  const { email, password, role, full_name, company_name, phone, business_address, gstin, reseller_id, tax_mode, refund_destination } = req.body;

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }
  if (!isValidEmail(email)) {
    return res.status(400).json({ error: 'A valid email address is required' });
  }
  if (!full_name || !String(full_name).trim()) {
    return res.status(400).json({ error: 'Full name is required' });
  }
  if (!phone || String(phone).replace(/\D/g, '').length < 10) {
    return res.status(400).json({ error: 'A valid contact phone number is required' });
  }

  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters long' });
  }

  const assignedRole = role || 'user';
  const creatorEffectiveRole = getEffectiveRole(req.user);
  if (creatorEffectiveRole === 'reseller' && assignedRole !== 'user') {
    return res.status(403).json({ error: 'Resellers can only create Users.' });
  }

  // Only the root admin may create another admin; admin staff may create
  // users/resellers on behalf of the platform, reseller staff only clients.
  const allowedRoles = isRootAdmin(req.user) ? ['user', 'reseller', 'admin']
    : (creatorEffectiveRole === 'admin' ? ['user', 'reseller'] : ['user']);
  if (!allowedRoles.includes(assignedRole)) {
    return res.status(400).json({ error: `Invalid role specified. Permitted: ${allowedRoles.join(', ')}` });
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // Check if email already exists
    const existing = await client.query('SELECT id FROM users WHERE email = $1', [email.trim().toLowerCase()]);
    if (existing.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'User with this email already exists' });
    }

    const passwordHash = await hashPassword(password);
    let resellerId = creatorEffectiveRole === 'reseller' ? (req.user.effective_user_id || req.user.id) : null;
    if (creatorEffectiveRole === 'admin' && assignedRole === 'user' && reseller_id) {
      const resellerCheck = await client.query(`SELECT id FROM users WHERE id = $1 AND role = 'reseller'`, [parseInt(reseller_id, 10)]);
      if (!resellerCheck.rows.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Selected reseller account is invalid' });
      }
      resellerId = resellerCheck.rows[0].id;
    }

    const finalTaxMode = ['with_gst', 'non_gst'].includes(tax_mode)
      ? tax_mode
      : ((gstin && String(gstin).trim()) ? 'with_gst' : 'non_gst');

    const finalRefundDest = ['user', 'reseller'].includes(refund_destination)
      ? refund_destination
      : 'user';

    const insertResult = await client.query(`
      INSERT INTO users (email, password_hash, role, reseller_id, full_name, company_name, phone, business_address, gstin, tax_mode, refund_destination)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING id, email, role, is_blocked, reseller_id, full_name, company_name, phone, business_address, gstin, tax_mode, refund_destination, created_at
    `, [email.trim().toLowerCase(), passwordHash, assignedRole, resellerId, String(full_name).trim().slice(0, 120), String(company_name || '').trim().slice(0, 160) || null, String(phone).trim().slice(0, 30), String(business_address || '').trim().slice(0, 2000) || null, String(gstin || '').trim().toUpperCase().slice(0, 20) || null, finalTaxMode, finalRefundDest]);

    const newUser = insertResult.rows[0];
    let resellerRates = null;
    if (resellerId) {
      const rpRes = await client.query('SELECT default_rates FROM reseller_profiles WHERE reseller_id = $1', [resellerId]);
      if (rpRes.rows.length > 0 && rpRes.rows[0].default_rates) {
        resellerRates = rpRes.rows[0].default_rates;
      }
    }
    await initializeUserCredits(client, newUser.id, resellerRates);
    if (newUser.role === 'reseller') {
      const defaultBrand = newUser.company_name || newUser.email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, char => char.toUpperCase());
      const inviteCode = (newUser.company_name || newUser.email.split('@')[0]).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 30) || `reseller${newUser.id}`;
      await client.query(`INSERT INTO reseller_profiles (reseller_id, brand_name, invite_code) VALUES ($1, $2, $3) ON CONFLICT (reseller_id) DO NOTHING`, [newUser.id, defaultBrand || 'Reseller Portal', inviteCode]);
    }
    await logAudit(client, { actorId: req.user.id, entityType: 'user', entityId: newUser.id, action: 'user_created', details: { role: newUser.role, resellerId: newUser.reseller_id } });

    await client.query('COMMIT');
    return res.status(201).json({ message: 'User created successfully', user: newUser });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Create user error:', err);
    return res.status(500).json({ error: 'Failed to create user' });
  } finally {
    client.release();
  }
});

// PATCH /api/users/:id/block - Toggle block/unblock
router.patch('/:id/block', authenticate, requireRoles('admin', 'reseller'), async (req, res) => {
  if (req.user.is_team_member && !req.user.permissions?.can_manage_users && !req.user.permissions?.can_manage_team) {
    return res.status(403).json({ error: 'Permission Denied: Your staff account does not have permission to alter user status.' });
  }

  const targetId = parseInt(req.params.id, 10);
  if (isNaN(targetId)) return res.status(400).json({ error: 'Invalid user ID' });

  if (targetId === req.user.id) {
    return res.status(400).json({ error: 'You cannot block yourself' });
  }

  try {
    const userCheck = await query('SELECT id, reseller_id, is_blocked, pending_approval FROM users WHERE id = $1', [targetId]);
    if (userCheck.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const targetUser = userCheck.rows[0];
    const targetRole = await query('SELECT role FROM users WHERE id = $1', [targetId]);
    if (targetRole.rows[0] && targetRole.rows[0].role === 'admin') {
      return res.status(403).json({ error: 'Administrator accounts cannot be modified here' });
    }
    if (getEffectiveRole(req.user) === 'reseller' && targetUser.reseller_id !== (req.user.effective_user_id || req.user.id)) {
      return res.status(403).json({ error: 'Permission denied: Cannot modify users from other accounts' });
    }

    const newBlockedState = !targetUser.is_blocked;
    const client = await getClient();
    try {
      await client.query('BEGIN');
      // Unblocking a pending-approval signup approves it (clears the flag)
      await client.query(
        'UPDATE users SET is_blocked = $1, pending_approval = CASE WHEN $1 THEN pending_approval ELSE FALSE END, token_version = token_version + 1 WHERE id = $2',
        [newBlockedState, targetId]
      );
      await logAudit(client, {
        actorId: req.user.id,
        entityType: 'user',
        entityId: targetId,
        action: newBlockedState ? 'user_blocked' : 'user_unblocked',
        details: { isBlocked: newBlockedState, targetUserId: targetId }
      });
      await client.query('COMMIT');
    } catch (blockErr) {
      await client.query('ROLLBACK');
      throw blockErr;
    } finally {
      client.release();
    }

    const approvedPending = !newBlockedState && Boolean(targetUser.pending_approval);
    return res.json({
      message: approvedPending
        ? 'Account approved successfully. The user can now sign in.'
        : `User ${newBlockedState ? 'blocked' : 'unblocked'} successfully`,
      isBlocked: newBlockedState,
      pendingApproval: false
    });
  } catch (err) {
    console.error('Block user error:', err);
    return res.status(500).json({ error: 'Failed to update user block status' });
  }
});

// PATCH /api/users/:id/assign-agent - Assign or reassign client to an Account Manager / Agent
router.patch('/:id/assign-agent', authenticate, requireRoles('admin', 'reseller'), async (req, res) => {
  const client = await getClient();
  try {
    const targetUserId = parseInt(req.params.id, 10);
    const { agent_id } = req.body;
    const parentId = req.user.effective_user_id || req.user.id;
    const isSuperAdmin = isRootAdmin(req.user);

    // Verify caller can manage team/assignment
    if (req.user.is_team_member && !req.user.permissions?.can_manage_team) {
      return res.status(403).json({ error: 'Permission Denied: Only Resellers or Team Administrators can assign account managers.' });
    }

    await client.query('BEGIN');

    // Verify target client
    const userRes = await client.query('SELECT * FROM users WHERE id = $1', [targetUserId]);
    if (userRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Client account not found.' });
    }
    const targetUser = userRes.rows[0];

    // Safety rule: Internal team members cannot be assigned as managed client accounts
    const staffCheck = await client.query('SELECT 1 FROM team_members WHERE user_id = $1', [targetUserId]);
    if (staffCheck.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Internal staff members cannot be assigned as client accounts.' });
    }

    // Check reseller boundary
    if (!isSuperAdmin && targetUser.reseller_id !== parentId) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Permission Denied: You can only assign agents to your own clients.' });
    }

    let finalAgentId = null;
    let agentName = 'Unassigned';
    let agentEmail = null;

    if (agent_id !== null && agent_id !== undefined && agent_id !== '' && agent_id !== 'unassigned') {
      const agentInt = parseInt(agent_id, 10);
      if (isNaN(agentInt)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Invalid agent ID provided.' });
      }

      if (targetUserId === agentInt) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'An agent cannot be assigned to manage their own account.' });
      }

      // Verify agent is a team member of this organization
      const agentCheck = await client.query(
        `SELECT tm.user_id, u.email, u.full_name, tm.is_on_leave 
         FROM team_members tm 
         JOIN users u ON u.id = tm.user_id 
         WHERE tm.user_id = $1 
           AND (tm.parent_user_id = $2 OR $3 = TRUE) 
           AND tm.status = 'active'`,
        [agentInt, targetUser.reseller_id || parentId, isSuperAdmin]
      );
      if (agentCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Selected account manager is not an active team member.' });
      }
      finalAgentId = agentInt;
      agentName = agentCheck.rows[0].full_name || agentCheck.rows[0].email;
      agentEmail = agentCheck.rows[0].email;
    }

    await client.query('UPDATE users SET assigned_agent_id = $1 WHERE id = $2', [finalAgentId, targetUserId]);

    await logAudit(client, {
      actorId: req.user.id,
      entityType: 'user',
      entityId: targetUserId,
      action: 'client_agent_assigned',
      details: {
        clientEmail: targetUser.email,
        assignedAgentId: finalAgentId,
        assignedAgentName: agentName
      }
    });

    await client.query('COMMIT');

    return res.json({
      message: finalAgentId
        ? `Client ${targetUser.email} assigned to ${agentName}.`
        : `Client ${targetUser.email} is now unassigned.`,
      assignedAgentId: finalAgentId,
      agentFullName: finalAgentId ? agentName : null,
      agentEmail: agentEmail
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Assign agent error:', err);
    return res.status(500).json({ error: 'Failed to assign account manager.' });
  } finally {
    client.release();
  }
});

// PATCH /api/users/:id/settings - Update tax invoicing mode, auto-refund destination & profile
router.patch('/:id/settings', authenticate, requireRoles('admin', 'reseller'), async (req, res) => {
  if (req.user.is_team_member && !req.user.permissions?.can_manage_users && !req.user.permissions?.can_manage_team) {
    return res.status(403).json({ error: 'Permission Denied: Your staff account does not have permission to update user settings.' });
  }
  const targetId = parseInt(req.params.id, 10);
  if (isNaN(targetId)) return res.status(400).json({ error: 'Invalid user ID' });

  const { tax_mode, refund_destination, full_name, company_name, phone, gstin, business_address, email } = req.body;

  try {
    const userCheck = await query('SELECT id, email, role, reseller_id FROM users WHERE id = $1', [targetId]);
    if (userCheck.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }
    const targetUser = userCheck.rows[0];
    if (targetUser.role === 'admin' && !isRootAdmin(req.user)) {
      return res.status(403).json({ error: 'Administrator accounts cannot be modified here' });
    }

    // Resellers can only update their own sub-users
    if (getEffectiveRole(req.user) === 'reseller' && targetUser.reseller_id !== (req.user.effective_user_id || req.user.id)) {
      return res.status(403).json({ error: 'Permission denied: You can only update your own users' });
    }

    // Login email change: validated, disposable domains blocked (same as
    // registration), unique across all users (case-insensitive).
    const emailDecision = loginEmailChangeDecision(email, targetUser.email);
    if (emailDecision.error) {
      return res.status(400).json({ error: emailDecision.error });
    }
    if (emailDecision.changed) {
      const dupe = await query(
        'SELECT id FROM users WHERE LOWER(email) = $1 AND id != $2',
        [emailDecision.email, targetId]
      );
      if (dupe.rows.length > 0) {
        return res.status(400).json({ error: 'User with this email already exists' });
      }
    }

    const updates = [];
    const values = [];
    let pIdx = 1;

    if (emailDecision.changed) {
      updates.push(`email = $${pIdx++}`);
      values.push(emailDecision.email);
    }

    if (tax_mode !== undefined && ['with_gst', 'non_gst'].includes(tax_mode)) {
      updates.push(`tax_mode = $${pIdx++}`);
      values.push(tax_mode);
    }
    if (refund_destination !== undefined && ['user', 'reseller'].includes(refund_destination)) {
      updates.push(`refund_destination = $${pIdx++}`);
      values.push(refund_destination);
    }
    if (full_name !== undefined && String(full_name).trim()) {
      updates.push(`full_name = $${pIdx++}`);
      values.push(String(full_name).trim().slice(0, 120));
    }
    if (company_name !== undefined) {
      updates.push(`company_name = $${pIdx++}`);
      values.push(String(company_name || '').trim().slice(0, 160) || null);
    }
    if (phone !== undefined && String(phone).trim()) {
      updates.push(`phone = $${pIdx++}`);
      values.push(String(phone).trim().slice(0, 30));
    }
    if (gstin !== undefined) {
      updates.push(`gstin = $${pIdx++}`);
      values.push(String(gstin || '').trim().toUpperCase().slice(0, 20) || null);
    }
    if (business_address !== undefined) {
      updates.push(`business_address = $${pIdx++}`);
      values.push(String(business_address || '').trim().slice(0, 2000) || null);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No valid fields provided for update' });
    }

    values.push(targetId);
    const updateSql = `UPDATE users SET ${updates.join(', ')} WHERE id = $${pIdx} RETURNING id, email, role, full_name, company_name, phone, gstin, business_address, tax_mode, refund_destination`;

    const client = await getClient();
    let updatedUser;
    try {
      await client.query('BEGIN');
      const updated = await client.query(updateSql, values);
      updatedUser = updated.rows[0];
      await logAudit(client, {
        actorId: req.user.id,
        entityType: 'user',
        entityId: targetId,
        action: emailDecision.changed ? 'user_login_email_changed' : 'user_settings_updated',
        details: emailDecision.changed
          ? { updatedFields: updates, oldEmail: targetUser.email, newEmail: emailDecision.email }
          : { updatedFields: updates }
      });
      await client.query('COMMIT');
    } catch (setErr) {
      await client.query('ROLLBACK');
      throw setErr;
    } finally {
      client.release();
    }

    return res.json({
      message: 'Account settings updated successfully',
      user: updatedUser
    });
  } catch (err) {
    if (err && err.code === '23505') {
      return res.status(400).json({ error: 'User with this email already exists' });
    }
    console.error('Update user settings error:', err);
    return res.status(500).json({ error: 'Failed to update user settings' });
  }
});

// POST /api/users/:id/credits - Add/allot credits
router.post('/:id/credits', authenticate, requireRoles('admin', 'reseller'), async (req, res) => {
  if (req.user.is_team_member && !req.user.permissions?.can_allot_credits && !req.user.permissions?.can_recharge_wallet && !req.user.permissions?.can_manage_team) {
    return res.status(403).json({ error: 'Permission Denied: Your staff account does not have permission to allot credits or adjust balances.' });
  }

  const targetId = parseInt(req.params.id, 10);
  if (isNaN(targetId)) return res.status(400).json({ error: 'Invalid user ID' });

  const { updates, reason } = req.body;
  if (!updates || typeof updates !== 'object' || Array.isArray(updates) || Object.keys(updates).length === 0) {
    return res.status(400).json({ error: 'Please specify credits to add' });
  }
  if (!reason || !String(reason).trim()) {
    return res.status(400).json({ error: 'A reason is required for manual credit allocation' });
  }

  // Strictly validate all credit update keys and positive integer amounts
  const validatedItems = [];
  for (const [key, rawVal] of Object.entries(updates)) {
    let destination = '';
    let creditType = '';
    if (key.endsWith('_domestic')) {
      destination = 'domestic';
      creditType = key.replace(/_domestic$/, '');
    } else if (key.endsWith('_international')) {
      destination = 'international';
      creditType = key.replace(/_international$/, '');
    } else {
      return res.status(400).json({ error: `Invalid credit channel key "${key}". Keys must end with _domestic or _international.` });
    }

    if (!CREDIT_TYPES.includes(creditType) || !DESTINATIONS.includes(destination)) {
      return res.status(400).json({ error: `Unrecognized channel type or destination for key "${key}".` });
    }

    if (typeof rawVal === 'string' && /[eE]/.test(rawVal)) {
      return res.status(400).json({ error: `Scientific notation is not permitted for credit amounts.` });
    }
    const num = Number(rawVal);
    if (!Number.isSafeInteger(num) || num <= 0 || num > 100000000) {
      return res.status(400).json({ error: `Credit amount for "${key}" must be a positive whole number between 1 and 100,000,000.` });
    }
    const amount = num;

    validatedItems.push({ key, creditType, destination, amount });
  }

  if (validatedItems.length === 0) {
    return res.status(400).json({ error: 'At least one valid credit channel update must be specified.' });
  }

  // Validate incoming custom rates if provided
  const incomingRates = req.body.rates || {};
  if (typeof incomingRates !== 'object' || Array.isArray(incomingRates)) {
    return res.status(400).json({ error: 'Rates must be a valid key-value map of channel rates.' });
  }

  for (const [rateKey, rateVal] of Object.entries(incomingRates)) {
    if (rateVal !== undefined && rateVal !== '') {
      const r = parseFloat(rateVal);
      if (isNaN(r) || r < 0 || r > 1000) {
        return res.status(400).json({ error: `Custom rate for "${rateKey}" cannot be negative (maximum ₹1,000).` });
      }
    }
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // Verify target user exists
    const targetCheck = await client.query('SELECT id, email, reseller_id, tax_mode, gstin FROM users WHERE id = $1', [targetId]);
    if (targetCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Target user not found' });
    }
    const targetUser = targetCheck.rows[0];

    // Check permissions
    if (getEffectiveRole(req.user) === 'reseller' && targetUser.reseller_id !== (req.user.effective_user_id || req.user.id)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Permission denied: Reseller can only allocate credits to own users' });
    }

    const mode = req.body.mode === 'debit' ? 'debit' : 'credit';
    const effectiveTaxMode = ['with_gst', 'non_gst'].includes(req.body.tax_mode)
      ? req.body.tax_mode
      : ((targetUser.tax_mode === 'with_gst' || (targetUser.gstin && String(targetUser.gstin).trim())) ? 'with_gst' : 'non_gst');

    // Process each strictly validated credit update
    for (const item of validatedItems) {
      const { creditType, destination, amount } = item;

      if (mode === 'debit') {
        // --- DEBIT / CLAWBACK MODE ---
        const targetCredit = await client.query(
          `SELECT balance FROM user_credits WHERE user_id = $1 AND credit_type = $2 AND destination = $3 FOR UPDATE`,
          [targetId, creditType, destination]
        );
        const targetBal = targetCredit.rows.length > 0 ? parseInt(targetCredit.rows[0].balance, 10) : 0;
        if (targetBal < amount) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: `Insufficient balance to deduct for ${creditType} (${destination}). Client only has ${targetBal.toLocaleString()} credits.`
          });
        }

        // Deduct from target user
        await client.query(
          `UPDATE user_credits SET balance = balance - $1 WHERE user_id = $2 AND credit_type = $3 AND destination = $4`,
          [amount, targetId, creditType, destination]
        );

        // If reseller (or their staff) is recovering stock from client, add back to reseller stock
        if (getEffectiveRole(req.user) === 'reseller') {
          await client.query(`
            INSERT INTO user_credits (user_id, credit_type, destination, balance)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (user_id, credit_type, destination)
            DO UPDATE SET balance = user_credits.balance + EXCLUDED.balance
          `, [req.user.effective_user_id || req.user.id, creditType, destination, amount]);
        }

        // Record debit transaction in passbook
        await client.query(`
          INSERT INTO credit_transactions (from_user_id, to_user_id, credit_type, destination, amount, reason, direction)
          VALUES ($1, $2, $3, $4, $5, $6, 'debit')
        `, [req.user.id, targetId, creditType, destination, amount, `Balance Adjustment / Debit: ${String(reason || 'Manual Adjustment').trim().slice(0, 180)}`]);

        await logAudit(client, { actorId: req.user.id, entityType: 'user', entityId: targetId, action: 'credits_deducted', details: { creditType, destination, amount, reason: String(reason || '').trim().slice(0, 1000) } });

      } else {
        // --- CREDIT ALLOTMENT MODE ---
        // If reseller (or their staff), deduct from the reseller's balance first.
        // Staff act on behalf of the parent reseller: credits are never minted free.
        if (getEffectiveRole(req.user) === 'reseller') {
          const resellerCredit = await client.query(
            `SELECT balance FROM user_credits WHERE user_id = $1 AND credit_type = $2 AND destination = $3 FOR UPDATE`,
            [req.user.effective_user_id || req.user.id, creditType, destination]
          );
          const currentBal = resellerCredit.rows.length > 0 ? parseInt(resellerCredit.rows[0].balance, 10) : 0;
          if (currentBal < amount) {
            await client.query('ROLLBACK');
            return res.status(400).json({
              error: `Insufficient balance in your account for ${creditType} (${destination}). Available: ${currentBal}, Needed: ${amount}`
            });
          }

          // Deduct from reseller
          await client.query(
            `UPDATE user_credits SET balance = balance - $1 WHERE user_id = $2 AND credit_type = $3 AND destination = $4`,
            [amount, req.user.effective_user_id || req.user.id, creditType, destination]
          );
        }

        // Add to target user
        await client.query(`
          INSERT INTO user_credits (user_id, credit_type, destination, balance)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (user_id, credit_type, destination)
          DO UPDATE SET balance = user_credits.balance + EXCLUDED.balance
        `, [targetId, creditType, destination, amount]);

        // Record credit transaction in passbook
        await client.query(`
          INSERT INTO credit_transactions (from_user_id, to_user_id, credit_type, destination, amount, reason, tax_mode, base_amount, gst_amount, direction)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'credit')
        `, [req.user.id, targetId, creditType, destination, amount, `Allotted via Telecom Gateway: ${String(reason || 'Top-up allocation').trim().slice(0, 180)}`, effectiveTaxMode, 0.00, 0.00]);

        await logAudit(client, { actorId: req.user.id, entityType: 'user', entityId: targetId, action: 'credits_allocated', details: { creditType, destination, amount, reason: String(reason || '').trim().slice(0, 1000) } });
      }
    }

    const incomingRates = req.body.rates || {};

    // Commercial Billing: create invoice record in credit_requests for credit allotments with itemized channel rates
    if (mode !== 'debit') {
      let totalAllotted = 0;
      let totalBill = 0;
      let primaryType = 'gsm_sms';
      let primaryDest = 'domestic';
      const channelRatesBreakdown = {};

      for (const item of validatedItems) {
        const { key, creditType, destination, amount: val } = item;
        totalAllotted += val;
        primaryDest = destination;
        primaryType = creditType;

        // Get channel rate (either incoming custom rate or user's existing rate or default)
        let chRate = 0.1500;
        if (incomingRates[key] !== undefined && incomingRates[key] !== '') {
          const parsedRate = parseFloat(incomingRates[key]);
          chRate = (!isNaN(parsedRate) && parsedRate >= 0) ? parsedRate : 0.1500;
        } else {
          const chRateRes = await client.query(
            `SELECT rate_inr FROM user_credits WHERE user_id = $1 AND credit_type = $2 AND destination = $3`,
            [targetId, creditType, destination]
          );
          if (chRateRes.rows.length > 0 && chRateRes.rows[0].rate_inr !== null) {
            chRate = parseFloat(chRateRes.rows[0].rate_inr);
          }
        }

        // Persist user's custom rate for this channel
        await client.query(`
          UPDATE user_credits 
          SET rate_inr = $1 
          WHERE user_id = $2 AND credit_type = $3 AND destination = $4
        `, [chRate, targetId, creditType, destination]);

        const channelCost = Math.round((val * chRate) * 100) / 100;
        totalBill += channelCost;
        channelRatesBreakdown[key] = {
          credits: val,
          rate: chRate,
          cost: channelCost
        };
      }

      if (totalAllotted > 0) {
        let baseSubtotal = Math.round(totalBill * 100) / 100;
        let gstAmount = 0.00;
        let grossInvoice = baseSubtotal;

        if (effectiveTaxMode === 'with_gst') {
          gstAmount = Math.round(baseSubtotal * 0.18 * 100) / 100;
          grossInvoice = Math.round((baseSubtotal + gstAmount) * 100) / 100;
        }

        if (req.body.total_bill !== undefined && req.body.total_bill !== '') {
          const explicitBill = parseFloat(req.body.total_bill);
          if (!isNaN(explicitBill) && explicitBill >= 0) {
            grossInvoice = explicitBill;
            if (effectiveTaxMode === 'with_gst') {
              baseSubtotal = Math.round((grossInvoice / 1.18) * 100) / 100;
              gstAmount = Math.round((grossInvoice - baseSubtotal) * 100) / 100;
            } else {
              baseSubtotal = grossInvoice;
              gstAmount = 0.00;
            }
          }
        }

        const avgRate = totalAllotted > 0 ? (grossInvoice / totalAllotted) : 0.0000;
        
        let paymentStatus = (req.body.payment_status || 'unpaid').toLowerCase();
        let paidAmount = 0.00;

        if (grossInvoice <= 0) {
          // Zero rate or complimentary allotment: automatically settled with zero due
          paymentStatus = 'Paid';
          paidAmount = 0.00;
        } else if (paymentStatus === 'paid') {
          paidAmount = grossInvoice;
          paymentStatus = 'Paid';
        } else if (paymentStatus === 'partial') {
          const pStr = String(req.body.paid_amount || '0');
          if (/[eE]/.test(pStr)) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Scientific notation is not permitted for payment amounts.' });
          }
          paidAmount = parseFloat(pStr) || 0.00;
          if (isNaN(paidAmount) || paidAmount < 0 || paidAmount > 99999999) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Paid amount must be between 0 and 99,999,999.' });
          }
          if (paidAmount >= grossInvoice && grossInvoice > 0) paymentStatus = 'Paid';
          else if (paidAmount <= 0) paymentStatus = 'Unpaid';
          else paymentStatus = 'Partial';
        } else {
          paidAmount = 0.00;
          paymentStatus = 'Unpaid';
        }

        const notes = String(reason || `Direct Telecom Allocation`).trim();
        const utrVal = paymentStatus === 'Paid' ? 'DIRECT-ALLOTMENT' : null;

        await client.query(`
          INSERT INTO credit_requests 
            (user_id, package_name, credits_requested, credit_type, destination, amount_inr, rate_per_credit, paid_amount, payment_status, utr_number, status, billing_type, payment_notes, channel_rates, tax_mode, base_amount, gst_amount, invoice_number, created_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'Approved', 'postpaid_credit', $11, $12::jsonb, $13, $14, $15, 'INV-' || TO_CHAR(CURRENT_DATE, 'YYYY') || '-' || LPAD(nextval('invoice_number_seq')::text, 6, '0'), CURRENT_TIMESTAMP)
        `, [
          targetId,
          `Credit Allotment (${getEffectiveRole(req.user) === 'admin' ? 'Super Admin' : 'Reseller'})`,
          totalAllotted,
          primaryType,
          primaryDest,
          grossInvoice,
          avgRate,
          paidAmount,
          paymentStatus,
          utrVal,
          notes,
          JSON.stringify(channelRatesBreakdown),
          effectiveTaxMode,
          baseSubtotal,
          gstAmount
        ]);
      }
    }

    await client.query('COMMIT');
    return res.json({ message: 'Credits updated successfully!' });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Update credits error:', err);
    return res.status(500).json({ error: 'Failed to update credits' });
  } finally {
    client.release();
  }
});

// PATCH /api/users/:id/reset-password - Admin or Reseller resets user password
router.patch('/:id/reset-password', authenticate, requireRoles('admin', 'reseller'), async (req, res) => {
  if (req.user.is_team_member && !req.user.permissions?.can_manage_users && !req.user.permissions?.can_manage_team) {
    return res.status(403).json({ error: 'Permission Denied: Your staff account does not have permission to reset passwords.' });
  }
  const targetId = parseInt(req.params.id, 10);
  if (req.user.is_team_member && targetId === req.user.parent_user_id) {
    return res.status(403).json({ error: 'Permission denied: Staff cannot reset the account owner password.' });
  }
  const { newPassword, reset_request_id } = req.body;

  if (isNaN(targetId)) return res.status(400).json({ error: 'Invalid user ID' });
  if (!newPassword || newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters long' });
  }

  try {
    const userCheck = await query('SELECT id, email, reseller_id FROM users WHERE id = $1', [targetId]);
    if (userCheck.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const targetUser = userCheck.rows[0];
    const targetRole = await query('SELECT role FROM users WHERE id = $1', [targetId]);
    if (targetRole.rows[0] && targetRole.rows[0].role === 'admin') {
      return res.status(403).json({ error: 'Administrator accounts cannot be modified here' });
    }
    if (getEffectiveRole(req.user) === 'reseller' && targetUser.reseller_id !== (req.user.effective_user_id || req.user.id)) {
      return res.status(403).json({ error: 'Permission denied: Cannot modify users from other accounts' });
    }

    const hash = await hashPassword(newPassword);
    const client = await getClient();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE users SET password_hash = $1, token_version = token_version + 1 WHERE id = $2', [hash, targetId]);
      if (reset_request_id) {
        await client.query(`UPDATE password_reset_requests SET status = 'Resolved', resolved_at = NOW(), resolved_by = $1, resolution_note = $4 WHERE id = $2 AND user_id = $3 AND status = 'Pending'`, [req.user.id, parseInt(reset_request_id, 10), targetId, `Password reset completed by ${req.user.role}`]);
      } else {
        await client.query(`UPDATE password_reset_requests SET status = 'Resolved', resolved_at = NOW(), resolved_by = $1, resolution_note = $3 WHERE user_id = $2 AND status = 'Pending'`, [req.user.id, targetId, `Password reset completed by ${req.user.role}`]);
      }
      await logAudit(client, { actorId: req.user.id, entityType: 'user', entityId: targetId, action: 'password_reset_completed', details: { resetRequestId: reset_request_id || null } });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally { client.release(); }

    return res.json({ message: `Password for ${targetUser.email} has been reset successfully.` });
  } catch (err) {
    console.error('Reset password error:', err);
    return res.status(500).json({ error: 'Failed to reset password' });
  }
});

// POST /api/users/purge-demos - Admin purges all test and demo accounts
router.post('/purge-demos', authenticate, requireRoles('admin'), async (req, res) => {
  if (!isRootAdmin(req.user)) {
    return res.status(403).json({ error: 'Permission Denied: Purging demo accounts is restricted to the Root Platform Administrator.' });
  }
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const delRes = await client.query(`
      DELETE FROM users 
      WHERE email IN ('democlient_test2026@gmail.com', 'demopartner_test2026@gmail.com')
         OR is_demo = TRUE
      RETURNING id, email, role
    `);
    await logAudit(client, {
      actorId: req.user.id,
      entityType: 'user',
      entityId: null,
      action: 'demo_accounts_purged',
      details: { purgedCount: delRes.rowCount, accounts: delRes.rows.map(r => r.email) }
    });
    await client.query('COMMIT');
    return res.json({ message: `Successfully purged ${delRes.rowCount} demo account(s).`, deleted: delRes.rows });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Purge demos error:', err);
    return res.status(500).json({ error: 'Failed to purge demo accounts' });
  } finally {
    client.release();
  }
});

// DELETE /api/users/:id - Admin or Reseller deletes user
router.delete('/:id', authenticate, requireRoles('admin', 'reseller'), async (req, res) => {
  if (req.user.is_team_member && !req.user.permissions?.can_manage_users && !req.user.permissions?.can_manage_team) {
    return res.status(403).json({ error: 'Permission Denied: Your staff account does not have permission to delete user accounts.' });
  }

  const targetId = parseInt(req.params.id, 10);
  if (isNaN(targetId)) return res.status(400).json({ error: 'Invalid user ID' });

  if (targetId === req.user.id || (req.user.is_team_member && targetId === req.user.parent_user_id)) {
    return res.status(400).json({ error: 'You cannot delete this administrator account' });
  }

  try {
    const userCheck = await query('SELECT id, email, reseller_id, is_demo FROM users WHERE id = $1', [targetId]);
    if (userCheck.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const targetUser = userCheck.rows[0];
    const targetRoleRes = await query('SELECT role FROM users WHERE id = $1', [targetId]);
    const targetRole = targetRoleRes.rows[0] ? targetRoleRes.rows[0].role : 'user';

    if (targetRole === 'admin') {
      return res.status(403).json({ error: 'Administrator accounts cannot be deleted' });
    }
    if (getEffectiveRole(req.user) === 'reseller' && targetUser.reseller_id !== (req.user.effective_user_id || req.user.id)) {
      return res.status(403).json({ error: 'Permission denied: Cannot delete users from other accounts' });
    }

    // Safety Rule 1: Cannot delete a reseller with active managed sub-accounts
    if (targetRole === 'reseller') {
      const clientCountRes = await query('SELECT COUNT(*)::int as count FROM users WHERE reseller_id = $1', [targetId]);
      const subClientCount = clientCountRes.rows[0].count;
      if (subClientCount > 0) {
        return res.status(400).json({
          error: `Cannot delete reseller account: There are ${subClientCount} active client accounts managed under this reseller. Please re-assign or delete those client accounts first.`
        });
      }
    }

    // Safety Rule 2: Cannot delete an account with campaigns in dispatch progress
    const activeCampRes = await query(
      `SELECT COUNT(*)::int as count FROM campaigns WHERE user_id = $1 AND status IN ('Submitted', 'Approved')`,
      [targetId]
    );
    if (activeCampRes.rows[0].count > 0) {
      return res.status(400).json({
        error: `Cannot delete account: This user has ${activeCampRes.rows[0].count} campaign(s) currently pending or in the operator dispatch queue. Please cancel or process them first.`
      });
    }

    // Safety Rule 3: Prevent accidental deletion of accounts with unspent credit balance (exempt for demo accounts or force deletion)
    const isDemoAccount = Boolean(targetUser.is_demo);
    const forceDelete = req.query.force === 'true' || req.body?.force === true;

    if (!isDemoAccount && !forceDelete) {
      const balRes = await query(
        `SELECT COALESCE(SUM(balance), 0)::bigint as total_bal FROM user_credits WHERE user_id = $1`,
        [targetId]
      );
      const totalBal = parseInt(balRes.rows[0].total_bal, 10) || 0;
      if (totalBal > 0) {
        return res.status(400).json({
          error: `Cannot delete account: User still has ${totalBal.toLocaleString()} unspent credits in their wallet. Please claw back or deduct these credits before deleting the account.`
        });
      }
    }

    const client = await getClient();
    try {
      await client.query('BEGIN');
      await logAudit(client, {
        actorId: req.user.id,
        entityType: 'user',
        entityId: targetId,
        action: 'user_deleted',
        details: { email: targetUser.email, role: targetRole, resellerId: targetUser.reseller_id }
      });
      // Archive user email into related invoices and credit transactions before deleting user
      await client.query(`
        UPDATE credit_requests
        SET user_email = COALESCE(user_email, $1)
        WHERE user_id = $2
      `, [targetUser.email, targetId]);
      await client.query(`
        UPDATE credit_transactions 
        SET refund_client_email = COALESCE(refund_client_email, $1)
        WHERE to_user_id = $2 OR from_user_id = $2
      `, [targetUser.email, targetId]);
      await client.query('DELETE FROM users WHERE id = $1', [targetId]);
      await client.query('COMMIT');
    } catch (delErr) {
      await client.query('ROLLBACK');
      throw delErr;
    } finally {
      client.release();
    }

    return res.json({ message: `User ${targetUser.email} deleted successfully.` });
  } catch (err) {
    console.error('Delete user error:', err);
    return res.status(500).json({ error: 'Failed to delete user' });
  }
});

// POST /api/users/:id/reassign-clients - Super Admin reassigns managed client accounts to another reseller or to platform
router.post('/:id/reassign-clients', authenticate, requireRoles('admin'), async (req, res) => {
  if (!isRootAdmin(req.user)) {
    return res.status(403).json({ error: 'Permission Denied: Reassigning clients is restricted to the Root Platform Administrator.' });
  }
  const sourceResellerId = parseInt(req.params.id, 10);
  if (isNaN(sourceResellerId)) return res.status(400).json({ error: 'Invalid source reseller ID' });

  // target_reseller_id: null (platform root) OR positive integer of destination reseller
  let targetResellerId = req.body.target_reseller_id;
  if (targetResellerId === 'null' || targetResellerId === '' || targetResellerId === undefined) {
    targetResellerId = null;
  } else {
    targetResellerId = parseInt(targetResellerId, 10);
    if (isNaN(targetResellerId)) {
      return res.status(400).json({ error: 'Target reseller ID must be a valid ID or null' });
    }
  }

  if (targetResellerId !== null && targetResellerId === sourceResellerId) {
    return res.status(400).json({ error: 'Target reseller cannot be the same as the source reseller' });
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // 1. Verify source reseller exists and is actually a reseller
    const sourceCheck = await client.query('SELECT id, email, role FROM users WHERE id = $1', [sourceResellerId]);
    if (sourceCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Source account not found' });
    }
    if (sourceCheck.rows[0].role !== 'reseller') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Source account is not a reseller' });
    }

    // 2. If target is provided, verify it exists and is an active reseller
    let targetEmail = 'Platform Root (Direct Client)';
    if (targetResellerId !== null) {
      const targetCheck = await client.query('SELECT id, email, role, is_blocked FROM users WHERE id = $1', [targetResellerId]);
      if (targetCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Target destination reseller not found' });
      }
      if (targetCheck.rows[0].role !== 'reseller') {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Target destination account is not a reseller' });
      }
      targetEmail = targetCheck.rows[0].email;
    }

    // 3. Count clients currently assigned
    const countRes = await client.query('SELECT COUNT(*)::int as count FROM users WHERE reseller_id = $1', [sourceResellerId]);
    const clientCount = countRes.rows[0].count;

    if (clientCount === 0) {
      await client.query('ROLLBACK');
      return res.json({ message: 'No client accounts currently assigned to this reseller.', reassignedCount: 0 });
    }

    // 4. Atomically reassign clients
    await client.query(`UPDATE users SET reseller_id = $1 WHERE reseller_id = $2`, [targetResellerId, sourceResellerId]);

    await logAudit(client, {
      actorId: req.user.id,
      entityType: 'reseller',
      entityId: sourceResellerId,
      action: 'clients_reassigned',
      details: {
        sourceReseller: sourceCheck.rows[0].email,
        targetResellerId,
        targetResellerEmail: targetEmail,
        reassignedCount: clientCount
      }
    });

    await client.query('COMMIT');
    return res.json({
      message: `Successfully reassigned ${clientCount} client account(s) from ${sourceCheck.rows[0].email} to ${targetEmail}.`,
      reassignedCount: clientCount,
      targetResellerId
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Reassign clients error:', err);
    return res.status(500).json({ error: 'Failed to reassign client accounts' });
  } finally {
    client.release();
  }
});

// POST /api/users/:id/impersonate - Super Admin or Reseller logs into client account
router.post('/:id/impersonate', authenticate, requireRoles('admin', 'reseller'), async (req, res) => {
  // Impersonation is only for the root admin or the reseller account owner
  // themselves — never for team/staff accounts, whatever their permissions.
  if (req.user.is_team_member) {
    return res.status(403).json({ error: 'Permission Denied: Account impersonation is restricted to the Root Platform Administrator or the reseller account owner. Staff accounts cannot impersonate.' });
  }

  const targetId = parseInt(req.params.id, 10);
  if (isNaN(targetId)) return res.status(400).json({ error: 'Invalid user ID' });

  if (targetId === req.user.id) {
    return res.status(400).json({ error: 'Cannot impersonate your own account' });
  }

  try {
    const userCheck = await query(
      `SELECT id, email, role, is_blocked, reseller_id, full_name, company_name, token_version FROM users WHERE id = $1`,
      [targetId]
    );
    if (userCheck.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const targetUser = userCheck.rows[0];

    // Security Rules:
    // Admin can impersonate any non-admin
    // Reseller can only impersonate their own client
    if (targetUser.role === 'admin') {
      return res.status(403).json({ error: 'Super Admin accounts cannot be impersonated' });
    }

    if (getEffectiveRole(req.user) === 'reseller') {
      if (targetUser.reseller_id !== (req.user.effective_user_id || req.user.id)) {
        return res.status(403).json({ error: 'Permission denied: You can only impersonate accounts under your reseller network' });
      }
    }

    if (targetUser.is_blocked) {
      return res.status(400).json({ error: 'Cannot impersonate a blocked/suspended account' });
    }

    // Sign JWT token for the target user, encoding impersonator metadata
    const token = jwt.sign(
      {
        userId: targetUser.id,
        email: targetUser.email,
        role: targetUser.role,
        tokenVersion: targetUser.token_version || 1,
        impersonatedBy: {
          id: req.user.id,
          email: req.user.email,
          role: req.user.role
        }
      },
      JWT_SECRET,
      { expiresIn: '2d' }
    );

    // Audit log
    await logAudit(null, {
      actorId: req.user.id,
      entityType: 'user',
      entityId: targetId,
      action: 'user_impersonated',
      details: {
        targetEmail: targetUser.email,
        impersonatorEmail: req.user.email,
        impersonatorRole: req.user.role
      }
    });

    return res.json({
      message: `Impersonation session created for ${targetUser.email}`,
      token,
      user: {
        id: targetUser.id,
        email: targetUser.email,
        role: targetUser.role,
        fullName: targetUser.full_name,
        companyName: targetUser.company_name,
        resellerId: targetUser.reseller_id
      },
      impersonator: {
        id: req.user.id,
        email: req.user.email,
        role: req.user.role
      }
    });
  } catch (err) {
    console.error('Impersonate user error:', err);
    return res.status(500).json({ error: 'Failed to initiate impersonation session' });
  }
});

// PATCH /api/users/:id/rates - Update per-user custom rate card
router.patch('/:id/rates', authenticate, requireRoles('admin', 'reseller'), async (req, res) => {
  if (req.user.is_team_member && !req.user.permissions?.can_manage_users && !req.user.permissions?.can_manage_team) {
    return res.status(403).json({ error: 'Permission Denied: Custom rate cards can only be modified by account administrators.' });
  }

  const targetId = parseInt(req.params.id, 10);
  if (isNaN(targetId)) return res.status(400).json({ error: 'Invalid user ID' });

  try {
    const userCheck = await query('SELECT id, email, role, reseller_id FROM users WHERE id = $1', [targetId]);
    if (userCheck.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const targetUser = userCheck.rows[0];
    if (targetUser.role === 'admin' && !isRootAdmin(req.user)) {
      return res.status(403).json({ error: 'Administrator accounts cannot be modified here' });
    }
    if (getEffectiveRole(req.user) === 'reseller' && targetUser.reseller_id !== (req.user.effective_user_id || req.user.id)) {
      return res.status(403).json({ error: 'Permission denied: Cannot edit rates for users outside your network' });
    }

    const { rates } = req.body;
    if (!rates || typeof rates !== 'object') {
      return res.status(400).json({ error: 'Invalid rates payload' });
    }

    const client = await getClient();
    const updatedRates = {};

    try {
      await client.query('BEGIN');

      for (const [key, rawRate] of Object.entries(rates)) {
        let destination = '';
        let creditType = '';

        if (key.endsWith('_domestic') || key.endsWith('-domestic')) {
          destination = 'domestic';
          creditType = key.replace(/[-_]domestic$/, '');
        } else if (key.endsWith('_international') || key.endsWith('-international')) {
          destination = 'international';
          creditType = key.replace(/[-_]international$/, '');
        } else {
          continue;
        }

        if (!CREDIT_TYPES.includes(creditType) || !DESTINATIONS.includes(destination)) {
          continue;
        }

        const rateNum = parseFloat(rawRate);
        if (isNaN(rateNum) || rateNum < 0 || rateNum > 100 || !isFinite(rateNum)) continue;
        const validRate = Math.round(rateNum * 10000) / 10000;

        await client.query(`
          INSERT INTO user_credits (user_id, credit_type, destination, balance, rate_inr)
          VALUES ($1, $2, $3, 0, $4)
          ON CONFLICT (user_id, credit_type, destination)
          DO UPDATE SET rate_inr = EXCLUDED.rate_inr
        `, [targetId, creditType, destination, validRate]);

        updatedRates[`${creditType}_${destination}`] = validRate;
      }

      await logAudit(client, {
        actorId: req.user.id,
        entityType: 'user',
        entityId: targetId,
        action: 'user_rates_updated',
        details: { updatedRates }
      });

      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    return res.json({
      message: `Rate card for ${targetUser.email} updated successfully.`,
      rates: updatedRates
    });
  } catch (err) {
    console.error('Update rates error:', err);
    return res.status(500).json({ error: 'Failed to update rates' });
  }
});

module.exports = router;
