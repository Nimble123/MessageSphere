const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const campaigns = fs.readFileSync(path.join(__dirname, '..', 'routes', 'campaigns.js'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('Normal WhatsApp allows max 3 images + video + pdf, DP allows 4', () => {
  assert.match(campaigns, /maxGalleryImages = requestedCampaignType === 'normal' \? 3 : 4/);
  assert.match(campaigns, /A Normal WhatsApp campaign can have at most 3 images attached/);
});
test('Normal does not accept DP profile file', () => {
  assert.match(campaigns, /!\['cta', 'normal'\]\.includes\(requestedCampaignType\)/);
});
test('Frontend shows media section for Normal and submits up to 3 images', () => {
  assert.match(app, /Normal WhatsApp: optional media/);
  assert.match(app, /selectedCampaignType === 'dp' \|\| selectedCampaignType === 'normal'/);
  assert.match(app, /maxImgs = selectedCampaignType === 'normal' \? 3 : 4/);
});
