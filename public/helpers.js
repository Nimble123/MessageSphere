// MessageSphere pure helpers (UX Phase 2 Chunk 5).
// Extracted mechanically from app.js with identical global names and no
// logic change. Everything here is a pure function of its arguments: no
// DOM access, no app state, no network. Loaded before app.js (both defer,
// so document order is preserved). Stateful helpers such as
// processContactInput stay in app.js because they read live app state.

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function sanitizeUrl(url) {
  if (!url || typeof url !== 'string') return '#';
  const clean = url.trim();
  if (/^(https?:\/\/|\/api\/resellers\/logo\/|\/api\/resellers\/favicon\/|\/api\/campaigns\/files\/|\/uploads\/|data:image\/)/i.test(clean)) {
    return escapeHtml(clean);
  }
  return '#';
}

// --- SMART PHONE NUMBER SANITIZER ---
function sanitizePhoneNumber(raw, destination = 'domestic') {
  if (raw === null || raw === undefined) return null;
  let str = String(raw).trim();
  if (!str) return null;

  // Auto-expand Excel scientific notation (e.g. 9.1987654321E+11 or 9.87654321E+09)
  if (/^[0-9.]+[eE][+-]?[0-9]+$/.test(str)) {
    try {
      const numVal = Number(str);
      if (!isNaN(numVal) && isFinite(numVal)) {
        str = BigInt(Math.round(numVal)).toString();
      }
    } catch(e) {}
  }

  // Remove spaces, dashes, brackets, plus, quotes
  let cleaned = str.replace(/[\s\-\(\)\+\'\"\.]/g, '').trim();
  
  if (destination === 'domestic') {
    // If starts with 0, strip leading 0
    if (cleaned.startsWith('0')) {
      cleaned = cleaned.substring(1);
    }
    // If standard 10 digit Indian number starting with 6,7,8,9
    if (/^[6-9]\d{9}$/.test(cleaned)) {
      return '91' + cleaned;
    }
    // If already has 91 prefix and 12 digits
    if (/^91[6-9]\d{9}$/.test(cleaned)) {
      return cleaned;
    }
    return null; // Invalid domestic number
  } else {
    // International: must be digits, between 7 and 15 digits
    if (/^\d{7,15}$/.test(cleaned)) {
      return cleaned;
    }
    return null;
  }
}

function formatLiveMessagePreview(text) {
  if (!text) return 'Your message will appear here in real-time as you compose it...';
  let preview = text
    .replace(/\{name\}/gi, 'Rahul Sharma')
    .replace(/\{phone\}/gi, '+91 98765 43210')
    .replace(/\{company\}/gi, 'Acme Enterprises')
    .replace(/\{var1\}/gi, 'PREVIEW-1')
    .replace(/\{var2\}/gi, 'PREVIEW-2')
    .replace(/\{coupon\}/gi, 'FESTIVE50')
    .replace(/\{code\}/gi, '849201')
    .replace(/\{amount\}/gi, '₹1,499')
    .replace(/\{date\}/gi, '05-Nov-2026');

  // Securely escape HTML characters first
  preview = escapeHtml(preview);

  // WhatsApp markdown formatting
  preview = preview.replace(/```([^`]+)```/g, '<code style="background:#f1f5f9;padding:2px 4px;border-radius:3px;font-family:monospace;font-size:0.85em;">$1</code>');
  preview = preview.replace(/(^|[^\w*])\*([^*\n]+)\*([^\w*]|$)/g, '$1<strong style="font-weight:700;">$2</strong>$3');
  preview = preview.replace(/(^|[^\w_])_([^_\n]+)_([^\w_]|$)/g, '$1<em style="font-style:italic;">$2</em>$3');
  preview = preview.replace(/(^|[^\w~])~([^~\n]+)~([^\w~]|$)/g, '$1<del style="text-decoration:line-through;opacity:0.8;">$2</del>$3');

  return preview.replace(/\n/g, '<br>');
}

// Strict WhatsApp CTA Validation Helper (1,024 Char Message, 20 Char Button Text, HTTPS & No Direct wa.me)
function validateCtaRules({ text, callText = '', urlText = '', urlLink = '', isCta = true }) {
  if (!isCta) return null;

  // 1. Message character limit - 1,024 characters
  if (text && text.trim().length > 1024) {
    return `WhatsApp CTA campaigns allow a maximum of 1,024 characters for message text. Currently: ${text.trim().length} characters.`;
  }

  // 2. CTA button text - 20 Characters
  if (callText && callText.length > 20) {
    return `CTA Call button text cannot exceed 20 characters (currently ${callText.length} characters).`;
  }
  if (urlText && urlText.length > 20) {
    return `CTA Web Link button text cannot exceed 20 characters (currently ${urlText.length} characters).`;
  }

  // 3. Website URL validation: Must start with https:// and No Direct WhatsApp links
  if (urlLink) {
    if (!/^https:\/\//i.test(urlLink)) {
      return 'CTA Website URL must strictly start with https:// (e.g. https://yourwebsite.com). Links without https:// or with http:// are not supported.';
    }
    const lower = urlLink.toLowerCase();
    if (
      lower.includes('wa.me') ||
      lower.includes('api.whatsapp.com') ||
      lower.includes('chat.whatsapp.com') ||
      lower.includes('web.whatsapp.com') ||
      lower.includes('whatsapp.com/send') ||
      lower.includes('whatsapp.com/dl')
    ) {
      return 'Direct WhatsApp links (wa.me, api.whatsapp.com, chat.whatsapp.com) are not supported in CTA buttons. Please provide a standard website or landing page URL.';
    }
  }

  return null;
}

function formatCampaignAlertChannel(campaignType, channelType) {
  const normType = String(campaignType || '').toLowerCase().trim();
  const normChan = String(channelType || '').toLowerCase().trim();
  if (normChan === 'sms' || normType === 'gsm_sms') return 'Bulk SMS';
  if (normType === 'normal' || normType === 'normal_text') return 'WhatsApp Text';
  if (normType === 'dp' || normType === 'dp_media') return 'WhatsApp DP';
  if (normType === 'cta' || normType === 'cta_buttons') return 'WhatsApp CTA';
  if (normType === 'dp_cta' || normType === 'dp_cta_combo') return 'WhatsApp DP+CTA';
  if (normChan === 'own_sim' || normType === 'own_number' || normType === 'own_dedicated_sim') return 'WhatsApp Own SIM';
  return campaignType ? String(campaignType).toUpperCase() : 'Campaign';
}

function getStatusBadge(status) {
  const map = {
    'Submitted': { class: 'badge-submitted', icon: 'clock', label: 'Submitted' },
    'Approved': { class: 'badge-approved', icon: 'check-circle-2', label: 'Approved' },
    'Completed': { class: 'badge-completed', icon: 'send', label: 'Completed' },
    'Report Updated': { class: 'badge-updated', icon: 'check-check', label: 'Delivered' },
    'Rejected': { class: 'badge-rejected', icon: 'x-circle', label: 'Rejected (Refunded)' }
  };
  const item = map[status] || { class: 'badge-submitted', icon: 'help-circle', label: status };
  return `<span class="status-badge ${item.class}"><i data-lucide="${item.icon}" style="width:13px;height:13px;"></i> ${item.label}</span>`;
}
