const express = require('express');
const router = express.Router();
const { query } = require('../db');
const { authenticate } = require('../middleware/auth');

// ---------------------------------------------------------------------------
// Campaign report (Reports page)
// The campaign list API has no date-range filter and no per-campaign link
// click totals, so the Reports page uses this one read-only aggregate
// endpoint. Tenant scoping and the staff permission check mirror
// GET /api/campaigns exactly: admin sees all campaigns, a reseller sees
// their own plus their clients', a client sees only their own, and staff
// act in their parent account's scope (and need can_view_campaigns).
// ---------------------------------------------------------------------------

const REPORT_CHANNELS = ['all', 'whatsapp', 'sms'];
const REPORT_ROW_LIMIT = 1000;

function isValidReportDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

// Pure: validate/normalise ?from=&to=&channel= for the campaign report.
function parseCampaignReportFilters(rawQuery = {}) {
  const from = rawQuery.from ? String(rawQuery.from).trim() : '';
  const to = rawQuery.to ? String(rawQuery.to).trim() : '';
  const channel = rawQuery.channel ? String(rawQuery.channel).trim().toLowerCase() : 'all';

  if (from && !isValidReportDate(from)) {
    return { error: 'Invalid start date. Use YYYY-MM-DD.' };
  }
  if (to && !isValidReportDate(to)) {
    return { error: 'Invalid end date. Use YYYY-MM-DD.' };
  }
  if (from && to && from > to) {
    return { error: 'Start date must be on or before the end date.' };
  }
  if (!REPORT_CHANNELS.includes(channel)) {
    return { error: 'Invalid channel filter. Use all, whatsapp or sms.' };
  }
  return { from: from || null, to: to || null, channel };
}

// Pure: build the list + summary queries for a user and validated filters.
// Returns { denied: true } for staff without the campaign-view permission.
function buildCampaignReportQueries(user, filters) {
  if (user.is_team_member && !user.permissions?.can_view_campaigns) {
    return { denied: true };
  }

  const effectiveRole = (user.is_team_member && user.parent_role) ? user.parent_role : user.role;
  const targetUserId = user.effective_user_id || user.id;

  const clauses = [];
  const params = [];

  if (effectiveRole === 'reseller') {
    params.push(targetUserId);
    clauses.push(`(c.user_id = $${params.length} OR u.reseller_id = $${params.length})`);
  } else if (effectiveRole !== 'admin') {
    params.push(targetUserId);
    clauses.push(`c.user_id = $${params.length}`);
  }

  // Channel clauses identical to GET /api/campaigns.
  if (filters.channel === 'whatsapp') {
    clauses.push("COALESCE(c.channel_type, 'whatsapp') != 'sms' AND COALESCE(c.campaign_type, '') != 'gsm_sms'");
  } else if (filters.channel === 'sms') {
    clauses.push("(c.channel_type = 'sms' OR c.campaign_type = 'gsm_sms')");
  }

  // Date range is inclusive and interpreted in India time, matching how
  // users read campaign dates in the portal.
  if (filters.from) {
    params.push(filters.from);
    clauses.push(`c.created_at >= ($${params.length}::date::timestamp AT TIME ZONE 'Asia/Kolkata')`);
  }
  if (filters.to) {
    params.push(filters.to);
    clauses.push(`c.created_at < ((($${params.length}::date + 1)::timestamp) AT TIME ZONE 'Asia/Kolkata')`);
  }

  const whereClause = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const fromClause = `
    FROM campaigns c
    JOIN users u ON c.user_id = u.id
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(clicks_count), 0)::bigint AS clicks,
             COUNT(*)::int AS tracked_links
      FROM short_links
      WHERE campaign_id = c.id
    ) sl ON true
    ${whereClause}
  `;

  const listSql = `
    SELECT
      c.id,
      c.title,
      c.channel_type,
      c.campaign_type,
      c.destination,
      c.status,
      c.total_numbers AS recipients,
      (COALESCE(c.delivered_count, 0) + COALESCE(c.failed_count, 0)) AS sent,
      COALESCE(c.delivered_count, 0) AS delivered,
      COALESCE(c.failed_count, 0) AS failed,
      sl.clicks,
      sl.tracked_links,
      c.created_at,
      u.email AS owner_email,
      u.company_name AS owner_company
    ${fromClause}
    ORDER BY c.created_at DESC
    LIMIT ${REPORT_ROW_LIMIT}
  `;

  const summarySql = `
    SELECT
      COUNT(c.id)::int AS campaigns,
      COALESCE(SUM(c.total_numbers), 0)::bigint AS recipients,
      COALESCE(SUM(COALESCE(c.delivered_count, 0) + COALESCE(c.failed_count, 0)), 0)::bigint AS sent,
      COALESCE(SUM(c.delivered_count), 0)::bigint AS delivered,
      COALESCE(SUM(c.failed_count), 0)::bigint AS failed,
      COALESCE(SUM(sl.clicks), 0)::bigint AS clicks
    ${fromClause}
  `;

  return { denied: false, listSql, summarySql, params };
}

// GET /api/reports/campaigns?from=YYYY-MM-DD&to=YYYY-MM-DD&channel=all|whatsapp|sms
// Per-campaign delivery report plus totals for the selected period.
router.get('/campaigns', authenticate, async (req, res) => {
  try {
    const filters = parseCampaignReportFilters(req.query);
    if (filters.error) {
      return res.status(400).json({ error: filters.error });
    }

    const built = buildCampaignReportQueries(req.user, filters);
    if (built.denied) {
      return res.status(403).json({ error: 'Permission Denied: Your assigned team role is not authorized to view campaigns.' });
    }

    const [listResult, summaryResult] = await Promise.all([
      query(built.listSql, built.params),
      query(built.summarySql, built.params)
    ]);

    const summaryRow = summaryResult.rows[0] || {};
    const summary = {
      campaigns: Number(summaryRow.campaigns || 0),
      recipients: Number(summaryRow.recipients || 0),
      sent: Number(summaryRow.sent || 0),
      delivered: Number(summaryRow.delivered || 0),
      failed: Number(summaryRow.failed || 0),
      clicks: Number(summaryRow.clicks || 0)
    };

    return res.json({
      campaigns: listResult.rows,
      summary,
      filters,
      truncated: summary.campaigns > listResult.rows.length
    });
  } catch (err) {
    console.error('Campaign report API error:', err);
    return res.status(500).json({ error: 'Failed to load the campaign report' });
  }
});

// Pure: build the last-N-days sent/delivered trend query, tenant-scoped
// exactly like the campaign report above.
function buildTrendQuery(user, days) {
  if (user.is_team_member && !user.permissions?.can_view_campaigns) {
    return { denied: true };
  }
  const effectiveRole = (user.is_team_member && user.parent_role) ? user.parent_role : user.role;
  const targetUserId = user.effective_user_id || user.id;
  const clauses = [];
  const params = [days];
  if (effectiveRole === 'reseller') {
    params.push(targetUserId);
    clauses.push(`(c.user_id = $${params.length} OR u.reseller_id = $${params.length})`);
  } else if (effectiveRole !== 'admin') {
    params.push(targetUserId);
    clauses.push(`c.user_id = $${params.length}`);
  }
  const scope = clauses.length ? `AND (${clauses.join(' AND ')})` : '';
  const sql = `
    SELECT
      d.day::date AS day,
      COALESCE(SUM(COALESCE(c.delivered_count, 0) + COALESCE(c.failed_count, 0)), 0)::bigint AS sent,
      COALESCE(SUM(c.delivered_count), 0)::bigint AS delivered,
      COUNT(c.id)::int AS campaigns
    FROM generate_series(
      (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date - ($1::int - 1),
      (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date,
      interval '1 day'
    ) AS d(day)
    LEFT JOIN campaigns c
      ON (c.created_at AT TIME ZONE 'Asia/Kolkata')::date = d.day::date
    LEFT JOIN users u ON c.user_id = u.id AND TRUE ${scope}
    GROUP BY d.day
    ORDER BY d.day ASC
  `;
  return { denied: false, sql, params };
}

// GET /api/reports/trend?days=7 - daily sent/delivered for dashboard chart
router.get('/trend', authenticate, async (req, res) => {
  try {
    let days = parseInt(req.query.days, 10);
    if (!Number.isFinite(days)) days = 7;
    days = Math.min(30, Math.max(1, days));
    const built = buildTrendQuery(req.user, days);
    if (built.denied) {
      return res.status(403).json({ error: 'Permission Denied: Your assigned team role is not authorized to view campaigns.' });
    }
    const result = await query(built.sql, built.params);
    return res.json({
      days,
      trend: result.rows.map(r => ({
        day: r.day,
        sent: Number(r.sent || 0),
        delivered: Number(r.delivered || 0),
        campaigns: Number(r.campaigns || 0)
      }))
    });
  } catch (err) {
    console.error('Trend API error:', err);
    return res.status(500).json({ error: 'Failed to load the trend' });
  }
});

// GET /api/reports/dashboard - Atomic, role-specific dashboard metrics
router.get('/dashboard', authenticate, async (req, res) => {
  try {
    const role = (req.user.is_team_member && req.user.parent_role) ? req.user.parent_role : req.user.role;
    const userId = req.user.effective_user_id || req.user.id;

    if (role === 'admin') {
      // 1. SUPER ADMIN METRICS
      const campStats = await query(`
        SELECT 
          COUNT(*)::int as total_campaigns,
          COALESCE(SUM(total_numbers), 0)::bigint as total_recipients,
          COALESCE(SUM(delivered_count), 0)::bigint as total_delivered,
          COALESCE(SUM(failed_count), 0)::bigint as total_failed,
          COALESCE(SUM(total_numbers) FILTER (WHERE status IN ('Submitted', 'Approved', 'Completed')), 0)::bigint as pending_recipients,
          COALESCE(SUM(total_numbers) FILTER (WHERE status = 'Rejected'), 0)::bigint as rejected_recipients,
          COUNT(*) FILTER (WHERE status IN ('Submitted', 'Approved') AND COALESCE(channel_type, 'whatsapp') NOT ILIKE '%sms%' AND COALESCE(campaign_type, '') NOT ILIKE '%sms%')::int as operator_queue_pending
        FROM campaigns
      `);

      const userStats = await query(`
        SELECT 
          COUNT(*)::int as total_accounts,
          COUNT(*) FILTER (WHERE role = 'user')::int as total_clients,
          COUNT(*) FILTER (WHERE role = 'reseller')::int as total_resellers,
          COUNT(*) FILTER (WHERE is_blocked = TRUE)::int as blocked_accounts
        FROM users
        WHERE id != $1
      `, [userId]);

      const orderStats = await query(`
        SELECT COUNT(*)::int as pending_orders 
        FROM credit_requests 
        WHERE status ILIKE 'pending'
      `);

      const recentCamps = await query(`
        SELECT c.*, u.email as owner_email, u.company_name as owner_company
        FROM campaigns c
        JOIN users u ON c.user_id = u.id
        ORDER BY c.created_at DESC
        LIMIT 5
      `);

      const timelineCamps = await query(`
        SELECT id, title, total_numbers, created_at, status, delivered_count, failed_count
        FROM (
          SELECT id, title, total_numbers, created_at, status, delivered_count, failed_count
          FROM campaigns
          ORDER BY created_at DESC
          LIMIT 8
        ) sub
        ORDER BY created_at ASC
      `);

      return res.json({
        role: 'admin',
        kpi: {
          total_campaigns: campStats.rows[0].total_campaigns,
          total_recipients: campStats.rows[0].total_recipients,
          operator_queue_pending: campStats.rows[0].operator_queue_pending,
          total_accounts: userStats.rows[0].total_accounts,
          total_clients: userStats.rows[0].total_clients,
          total_resellers: userStats.rows[0].total_resellers,
          pending_orders: orderStats.rows[0].pending_orders,
          total_delivered: campStats.rows[0].total_delivered,
          total_failed: campStats.rows[0].total_failed,
          pending_recipients: campStats.rows[0].pending_recipients,
          rejected_recipients: campStats.rows[0].rejected_recipients
        },
        recentCampaigns: recentCamps.rows,
        timelineCampaigns: timelineCamps.rows
      });

    } else if (role === 'reseller') {
      // 2. RESELLER METRICS
      const campStats = await query(`
        SELECT 
          COUNT(c.id)::int as client_campaigns,
          COALESCE(SUM(c.total_numbers), 0)::bigint as total_recipients,
          COALESCE(SUM(c.delivered_count), 0)::bigint as total_delivered,
          COALESCE(SUM(c.failed_count), 0)::bigint as total_failed,
          COALESCE(SUM(c.total_numbers) FILTER (WHERE c.status IN ('Submitted', 'Approved', 'Completed')), 0)::bigint as pending_recipients,
          COALESCE(SUM(c.total_numbers) FILTER (WHERE c.status = 'Rejected'), 0)::bigint as rejected_recipients,
          COUNT(c.id) FILTER (WHERE c.status IN ('Submitted', 'Approved') AND COALESCE(c.channel_type, 'whatsapp') NOT ILIKE '%sms%' AND COALESCE(c.campaign_type, '') NOT ILIKE '%sms%')::int as operator_queue_pending
        FROM campaigns c
        JOIN users u ON c.user_id = u.id
        WHERE u.reseller_id = $1 OR c.user_id = $1
      `, [userId]);

      const clientStats = await query(`
        SELECT 
          COUNT(*)::int as managed_clients,
          COUNT(*) FILTER (WHERE is_blocked = TRUE)::int as blocked_clients
        FROM users
        WHERE reseller_id = $1
      `, [userId]);

      const balanceStats = await query(`
        SELECT 
          COALESCE(SUM(balance) FILTER (WHERE destination = 'domestic'), 0)::bigint as domestic_stock,
          COALESCE(SUM(balance) FILTER (WHERE destination = 'international'), 0)::bigint as intl_stock
        FROM user_credits
        WHERE user_id = $1
      `, [userId]);

      const circStats = await query(`
        SELECT 
          COALESCE(SUM(uc.balance), 0)::bigint as credits_in_circulation,
          COALESCE(SUM(uc.balance) FILTER (WHERE uc.destination = 'domestic'), 0)::bigint as domestic_in_circulation,
          COALESCE(SUM(uc.balance) FILTER (WHERE uc.destination = 'international'), 0)::bigint as intl_in_circulation
        FROM user_credits uc
        JOIN users u ON uc.user_id = u.id
        WHERE u.reseller_id = $1
      `, [userId]);

      const recentCamps = await query(`
        SELECT c.*, u.email as owner_email, u.company_name as owner_company
        FROM campaigns c
        JOIN users u ON c.user_id = u.id
        WHERE u.reseller_id = $1 OR c.user_id = $1
        ORDER BY c.created_at DESC
        LIMIT 5
      `, [userId]);

      const timelineCamps = await query(`
        SELECT id, title, total_numbers, created_at, status, delivered_count, failed_count
        FROM (
          SELECT c.id, c.title, c.total_numbers, c.created_at, c.status, c.delivered_count, c.failed_count
          FROM campaigns c
          JOIN users u ON c.user_id = u.id
          WHERE u.reseller_id = $1 OR c.user_id = $1
          ORDER BY c.created_at DESC
          LIMIT 8
        ) sub
        ORDER BY created_at ASC
      `, [userId]);

      return res.json({
        role: 'reseller',
        kpi: {
          client_campaigns: campStats.rows[0].client_campaigns,
          managed_clients: clientStats.rows[0].managed_clients,
          reseller_domestic_stock: balanceStats.rows[0].domestic_stock,
          reseller_intl_stock: balanceStats.rows[0].intl_stock,
          credits_in_circulation: circStats.rows[0].credits_in_circulation,
          total_recipients: campStats.rows[0].total_recipients,
          total_delivered: campStats.rows[0].total_delivered,
          total_failed: campStats.rows[0].total_failed,
          pending_recipients: campStats.rows[0].pending_recipients,
          rejected_recipients: campStats.rows[0].rejected_recipients,
          operator_queue_pending: campStats.rows[0].operator_queue_pending
        },
        recentCampaigns: recentCamps.rows,
        timelineCampaigns: timelineCamps.rows
      });

    } else {
      // 3. END CLIENT / USER METRICS
      const campStats = await query(`
        SELECT 
          COUNT(*)::int as my_campaigns,
          COALESCE(SUM(total_numbers), 0)::bigint as total_recipients,
          COALESCE(SUM(delivered_count), 0)::bigint as total_delivered,
          COALESCE(SUM(failed_count), 0)::bigint as total_failed,
          COALESCE(SUM(total_numbers) FILTER (WHERE status IN ('Submitted', 'Approved', 'Completed')), 0)::bigint as pending_recipients,
          COALESCE(SUM(total_numbers) FILTER (WHERE status = 'Rejected'), 0)::bigint as rejected_recipients,
          COUNT(*) FILTER (WHERE status = 'Report Updated')::int as completed_campaigns
        FROM campaigns
        WHERE user_id = $1
      `, [userId]);

      const balanceStats = await query(`
        SELECT 
          COALESCE(SUM(balance) FILTER (WHERE destination = 'domestic'), 0)::bigint as domestic_balance,
          COALESCE(SUM(balance) FILTER (WHERE destination = 'international'), 0)::bigint as intl_balance
        FROM user_credits
        WHERE user_id = $1
      `, [userId]);

      const detailedBalance = await query(`
        SELECT credit_type, destination, balance
        FROM user_credits
        WHERE user_id = $1
      `, [userId]);

      const recentCamps = await query(`
        SELECT * FROM campaigns
        WHERE user_id = $1
        ORDER BY created_at DESC
        LIMIT 5
      `, [userId]);

      const timelineCamps = await query(`
        SELECT id, title, total_numbers, created_at, status, delivered_count, failed_count
        FROM (
          SELECT id, title, total_numbers, created_at, status, delivered_count, failed_count
          FROM campaigns
          WHERE user_id = $1
          ORDER BY created_at DESC
          LIMIT 8
        ) sub
        ORDER BY created_at ASC
      `, [userId]);

      return res.json({
        role: 'user',
        kpi: {
          my_campaigns: campStats.rows[0].my_campaigns,
          total_recipients: campStats.rows[0].total_recipients,
          total_delivered: campStats.rows[0].total_delivered,
          total_failed: campStats.rows[0].total_failed,
          pending_recipients: campStats.rows[0].pending_recipients,
          rejected_recipients: campStats.rows[0].rejected_recipients,
          domestic_balance: balanceStats.rows[0].domestic_balance,
          intl_balance: balanceStats.rows[0].intl_balance,
          balance_breakdown: detailedBalance.rows
        },
        recentCampaigns: recentCamps.rows,
        timelineCampaigns: timelineCamps.rows
      });
    }
  } catch (err) {
    console.error('Dashboard stats API error:', err);
    return res.status(500).json({ error: 'Failed to load dashboard statistics' });
  }
});

module.exports = router;
// Exported for unit tests of the pure filter/scope logic.
module.exports.parseCampaignReportFilters = parseCampaignReportFilters;
module.exports.buildCampaignReportQueries = buildCampaignReportQueries;
module.exports.buildTrendQuery = buildTrendQuery;
