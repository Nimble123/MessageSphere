const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

// Distinctive Hinglish words (whole-word match). English homographs and
// Indian-English terms that are proper English here (is, us, do, me, logo,
// lakh, paise) are deliberately not listed.
const HINGLISH_WORDS = [
  'hai', 'hain', 'karo', 'karein', 'kare', 'karna', 'karne', 'karke', 'karenge',
  'nahi', 'kaise', 'milega', 'milenge', 'milegi', 'milte', 'katega', 'kategi',
  'bhejo', 'bhejein', 'bhej', 'bhejna', 'bhejne', 'dekho', 'dekhiye', 'chahiye',
  'wala', 'wali', 'wale', 'liye', 'abhi', 'pehle', 'baad', 'saath', 'bina',
  'sirf', 'kuch', 'kya', 'kyun', 'hoga', 'hogi', 'gaya', 'gayi', 'raha', 'rahi',
  'rahe', 'apna', 'apni', 'apne', 'aapka', 'aapki', 'aapke', 'aap', 'tum', 'hum',
  'yeh', 'woh', 'ye', 'wo', 'ek', 'ke', 'ko', 'se', 'par', 'ya', 'aur', 'har',
  'sab', 'jab', 'jhanjhat', 'hazaron', 'dono', 'jagah', 'chhote', 'koi', 'shuru',
  'shuruaat', 'asli', 'shamil', 'poore', 'karte', 'taiyaar', 'dalo', 'daalo',
  'dhyan', 'dein', 'turant', 'ghante', 'dusre', 'naam', 'likho', 'chuno',
  'chunein', 'kharcha', 'dikhega', 'zyada', 'sakte', 'sakta', 'sakti',
  'jayega', 'jayegi', 'aayega', 'aayegi', 'aayenge', 'jayenge', 'hisaab',
  'kitne', 'kitna', 'kitni', 'pahunche', 'rang', 'dabayein', 'jaakar', 'hui',
  'hua', 'mat', 'bachega', 'lagega', 'kab', 'dalte', 'teen', 'kripya',
  'jankari', 'suchna', 'galat', 'theek', 'bahut', 'jaldi', 'phir', 'lekin',
  'agar', 'toh', 'bhi', 'hota', 'hoti', 'hote', 'kijiye', 'dijiye', 'lijiye'
];
const HINGLISH_RE = new RegExp(`\\b(${HINGLISH_WORDS.join('|')})\\b`, 'i');

function userVisibleText(file) {
  let text = fs.readFileSync(path.join(root, file), 'utf8');
  // Code comments may stay Hinglish; only user-visible text must be English.
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/\/\*[\s\S]*?\*\//g, ' ');
  text = text.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
  // Starter-template message bodies are content users send to their own
  // customers, not portal UI text.
  text = text.replace(/const STARTER_TEMPLATES = \[[\s\S]*?\n\];/, ' ');
  return text;
}

function jsFilesIn(dir) {
  return fs.readdirSync(path.join(root, dir))
    .filter((name) => name.endsWith('.js'))
    .map((name) => path.join(dir, name));
}

test('Portal UI and backend messages are proper English (no Hinglish)', () => {
  const files = [
    'public/index.html',
    'public/app.js',
    'public/helpers.js',
    'server.js',
    ...jsFilesIn('routes'),
    ...jsFilesIn('services'),
    ...jsFilesIn('middleware')
  ];
  const offenders = [];
  for (const file of files) {
    const lines = userVisibleText(file).split('\n');
    lines.forEach((line) => {
      const match = line.match(HINGLISH_RE);
      if (match) offenders.push(`${file}: "${match[1]}" in: ${line.trim().slice(0, 160)}`);
    });
  }
  assert.deepEqual(offenders, [], `Hinglish found in user-visible text:\n${offenders.join('\n')}`);
});
