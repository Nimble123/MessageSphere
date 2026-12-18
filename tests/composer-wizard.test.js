const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

// Slice of the WhatsApp composer between two markers (for step membership).
function between(startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  assert.notEqual(start, -1, `missing marker: ${startMarker}`);
  const end = html.indexOf(endMarker, start);
  assert.notEqual(end, -1, `missing marker: ${endMarker}`);
  return html.slice(start, end);
}

test('WhatsApp wizard: progress indicator has the three labelled steps', () => {
  const progress = between('class="wizard-progress"', 'id="wa-wizard-step-1"');
  assert.match(progress, /data-wa-wizard-goto="1"[^>]*>[\s\S]*?Message/);
  assert.match(progress, /data-wa-wizard-goto="2"[^>]*>[\s\S]*?Recipients/);
  assert.match(progress, /data-wa-wizard-goto="3"[^>]*>[\s\S]*?Review &amp; Send/);
});

test('WhatsApp wizard: step 1 holds name, type, media, CTA and message fields', () => {
  const step1 = between('id="wa-wizard-step-1"', 'id="wa-wizard-step-2"');
  for (const id of [
    'composer-title', 'composer-attachment-group', 'input-image-1', 'input-image-3',
    'input-video-file', 'input-pdf-file', 'composer-cta-group', 'cta-call-text',
    'cta-url-link', 'composer-template-select', 'composer-text', 'btn-wa-wizard-next-1'
  ]) {
    assert.ok(step1.includes(`id="${id}"`), `${id} should be in step 1`);
  }
  assert.ok(step1.includes('name="campaign-type-picker"'));
  assert.ok(!step1.includes('id="composer-numbers"'), 'numbers belong to step 2');
});

test('WhatsApp wizard: step 2 holds destination, recipients and schedule', () => {
  const step2 = between('id="wa-wizard-step-2"', 'id="wa-wizard-step-3"');
  for (const id of [
    'dest-label-domestic', 'dest-label-intl', 'composer-contact-group-select',
    'btn-insert-group-numbers', 'numbers-file-input', 'composer-numbers',
    'composer-schedule-time', 'btn-wa-wizard-back-2', 'btn-wa-wizard-next-2'
  ]) {
    assert.ok(step2.includes(`id="${id}"`), `${id} should be in step 2`);
  }
  assert.ok(step2.includes('name="dest-type"'));
  assert.ok(step2.includes('name="dispatch-timing"'));
});

test('WhatsApp wizard: step 3 holds review summary, cost line and send button', () => {
  const step3 = between('id="wa-wizard-step-3"', 'id="wa-preview-column"');
  for (const id of [
    'wa-review-summary', 'wa-review-recipients', 'wa-review-message',
    'wa-review-attachments', 'wa-review-schedule', 'cost-campaign-type',
    'cost-target-count', 'wa-cost-line', 'btn-submit-campaign-saas',
    'btn-wa-wizard-back-3'
  ]) {
    assert.ok(step3.includes(`id="${id}"`), `${id} should be in step 3`);
  }
  assert.match(step3, /data-wa-wizard-edit="1"/);
  assert.match(step3, /data-wa-wizard-edit="2"/);
});

test('WhatsApp wizard: steps 2 and 3 start hidden, preview stays outside panels', () => {
  assert.match(html, /id="wa-wizard-step-2" hidden/);
  assert.match(html, /id="wa-wizard-step-3" hidden/);
  assert.doesNotMatch(html, /id="wa-wizard-step-1" hidden/);
  const preview = between('id="wa-preview-column"', 'id="view-campaigns"');
  assert.ok(preview.includes('id="preview-bubble-text"'));
  assert.ok(preview.includes('id="wa-preview-toggle"'), 'mobile preview toggle present');
});

test('Composer field ids are preserved exactly once', () => {
  for (const id of [
    'composer-title', 'composer-text', 'composer-numbers', 'composer-template-select',
    'composer-contact-group-select', 'composer-schedule-time', 'composer-target-user',
    'btn-submit-campaign-saas', 'wa-cost-line',
    'sms-title', 'sms-message', 'sms-numbers', 'sms-scheduled-at',
    'sms-submit-btn', 'sms-cost-line'
  ]) {
    const count = html.split(`id="${id}"`).length - 1;
    assert.equal(count, 1, `${id} should appear once, found ${count}`);
  }
});

test('Wizard validation reuses existing submit validation, no stricter rules', () => {
  const wizard = appJs.slice(
    appJs.indexOf('UX PHASE 2 CHUNK 3: WHATSAPP CAMPAIGN COMPOSER WIZARD'),
    appJs.indexOf('// --- CAMPAIGNS LIST & REPORTING ---')
  );
  assert.ok(wizard.length > 0);
  assert.match(wizard, /validateCtaRules\(/);
  assert.match(wizard, /processContactInput\(/);
  assert.match(wizard, /Scheduled time must be in the future\./);
  // Submit payload construction is untouched by the wizard.
  assert.match(appJs, /formData\.append\('campaign_type', selectedCampaignType\)/);
  assert.match(appJs, /formData\.append\(`image_\$\{i \+ 1\}`, uploadedImages\[i\]\.file\)/);
  assert.match(appJs, /formData\.append\('scheduled_at', scheduledAtIso\)/);
});

test('SMS composer: labelled Message / Recipients / Review sections, send intact', () => {
  const smsForm = between('id="form-compose-sms"', 'id="sms-phone-preview-text"');
  const messageAt = smsForm.indexOf('> Message</h3>');
  const recipientsAt = smsForm.indexOf('> Recipients</h3>');
  const reviewAt = smsForm.indexOf('> Review &amp; Send</h3>');
  assert.ok(messageAt !== -1 && recipientsAt > messageAt && reviewAt > recipientsAt,
    'SMS sections appear in Message, Recipients, Review order');
  assert.ok(smsForm.indexOf('id="sms-message"') > messageAt);
  assert.ok(smsForm.indexOf('id="sms-numbers"') > recipientsAt);
  assert.ok(smsForm.indexOf('id="sms-review-summary"') > reviewAt);
  assert.ok(smsForm.indexOf('id="sms-scheduled-at"') > reviewAt);
  // Cost line sits immediately before the existing dispatch button.
  const costAt = html.indexOf('id="sms-cost-line"');
  const submitAt = html.indexOf('id="sms-submit-btn"');
  assert.ok(costAt !== -1 && submitAt > costAt);
  assert.match(appJs, /window\.submitSmsCampaign = async function/);
  assert.match(appJs, /updateSmsReviewSummary\(\)/);
});

test('Composer copy added by the wizard is plain English (no Hinglish leftovers)', () => {
  const waComposer = between('id="view-new-campaign"', 'id="view-campaigns"');
  const smsComposer = between('id="view-sms-new"', 'id="view-sms"');
  for (const phrase of ['chunein', 'Kab bhejna', 'Abhi bhejo', 'zyada se zyada', 'dalte hi']) {
    assert.ok(!waComposer.includes(phrase), `WhatsApp composer still contains: ${phrase}`);
    assert.ok(!smsComposer.includes(phrase), `SMS composer still contains: ${phrase}`);
  }
  assert.ok(!appJs.includes('credits katega'));
  assert.ok(!appJs.includes('kharcha dikhega'));
});
