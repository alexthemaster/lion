'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { canonicalMerchant, normalizeForMatch, pickCategoryId, parseKeywords } = require('../src/categorize');
const { openDatabase } = require('../src/db');
const { FinanceService } = require('../src/service');

test('normalizeForMatch strips diacritics, case and punctuation', () => {
  assert.equal(normalizeForMatch('  Mega-Image Ștefan cel Mare '), 'MEGA IMAGE STEFAN CEL MARE');
  assert.equal(normalizeForMatch('S.R.L.'), 'S R L');
  assert.equal(normalizeForMatch(null), '');
});

test('canonicalMerchant cleans common bank statement patterns', () => {
  const cases = [
    ['PROFI 3221 C1 ORADEA', 'PROFI'],
    ['PROFI ORADEA CAZAB ORADEA', 'PROFI'],
    ['ANDREAS STIHL CA ORADEA', 'ANDREAS STIHL'],
    ['INDPRODCOM SRL SANTANDREI', 'INDPRODCOM'],
    ['KIK 5401 DEBRECEN', 'KIK'],
    ['TEDi-HU', 'TEDI'],
    ['DM FILIALA 123', 'DM'],
    ['OMV 1234 ORADEA', 'OMV'],
    ['LIDL HU 1234', 'LIDL'],
    ['GLOVO 30OCT ORD9BTWLV BUCURESTI', 'GLOVO'],
    ['Bolt Services RO S.R.L Bucuresti', 'BOLT'],
    ['STR.EXEMPLU 12', 'STR EXEMPLU'],
    ['ELECTRICA DEMO SA', 'ELECTRICA DEMO'],
    ['ANDREAS STIHL POWER TOOLS SRL', 'ANDREAS STIHL POWER TOOLS'],
    ['PayU*eMAG Demo SRL', 'EMAG DEMO'],
    ['mpy*demo shop', 'DEMO SHOP'],
    ['SIMPLEP*NETBERLET.MINI Debrecen', 'NETBERLET MINI'],
    ['PAYPAL *SPOTIFY', 'PAYPAL'],
    ['DEMO VAPING S.R.L.', 'DEMO VAPING'],
    ['', 'UNKNOWN'],
  ];
  for (const [raw, expected] of cases) {
    assert.equal(canonicalMerchant(raw), expected, `canonicalMerchant(${JSON.stringify(raw)})`);
  }
});

test('pickCategoryId matches whole words only, respects rule order and income fallback', () => {
  const rules = [
    { category_id: 1, pattern: 'DM' },
    { category_id: 2, pattern: 'ANDREAS STIHL POWER TOOLS' },
    { category_id: 3, pattern: 'ANDREAS STIHL' },
  ];
  // "ADMIN" must not match the keyword "DM".
  assert.equal(pickCategoryId(rules, 'ADMIN SERVICES', '', -100, 9), null);
  // Longer phrase listed first wins.
  assert.equal(pickCategoryId(rules, 'ANDREAS STIHL POWER TOOLS', 'SALARY', 520000, 9), 2);
  assert.equal(pickCategoryId(rules, 'ANDREAS STIHL', '', -20000, 9), 3);
  // Keyword may come from the description.
  assert.equal(pickCategoryId(rules, 'SOME SHOP', 'plata dm magazin', -1000, 9), 1);
  // Unmatched positive amounts fall back to the income category; negatives stay uncategorized.
  assert.equal(pickCategoryId(rules, 'UNKNOWN', '', 5000, 9), 9);
  assert.equal(pickCategoryId(rules, 'UNKNOWN', '', -5000, 9), null);
});

test('parseKeywords splits, de-duplicates and ignores empties', () => {
  assert.deepEqual(parseKeywords(' profi, LIDL\nprofi ,, Mega  Image '), ['profi', 'LIDL', 'Mega Image']);
  assert.deepEqual(parseKeywords(['a', 'A', ' b ']), ['a', 'b']);
  assert.deepEqual(parseKeywords(null), []);
});

test('built-in rules categorize the sample transactions as expected', () => {
  const db = openDatabase(':memory:');
  const service = new FinanceService(db);
  const rules = service._rules();
  const fallback = service._fallbackIncomeId();
  const nameOf = (id) => (id == null ? null : db.prepare('SELECT name FROM categories WHERE id = ?').get(id).name);
  const cat = (merchant, description, amountCents) =>
    nameOf(pickCategoryId(rules, merchant, description, amountCents, fallback));

  assert.equal(cat('PROFI', '', -2000), 'Groceries');
  assert.equal(cat('INDPRODCOM', '', -650), 'Eating Out');
  assert.equal(cat('DIANA', '', -6500), 'Eating Out');
  assert.equal(cat('NETBERLET MINI', '', -5000), 'Transport & Fuel');
  assert.equal(cat('TRANSMAR', '', -3000), 'Transport & Fuel');
  assert.equal(cat('STR BORSULUI', '', -3000), 'Transport & Fuel'); // built-in keyword is BORSULUI
  assert.equal(cat('UNIX AUTO', '', -25000), 'Car & Maintenance');
  assert.equal(cat('AUTOMOBILUS', '', -18000), 'Car & Maintenance');
  assert.equal(cat('VULCANIZARE DEMO', '', -10000), 'Car & Maintenance');
  assert.equal(cat('SERVICE AUTO IASI', '', -12000), 'Car & Maintenance');
  assert.equal(cat('ROVINIETE', '', -1500), 'Car & Maintenance');
  assert.equal(cat('AUTOMAT SYSTEMS', '', -1000), null); // whole-word match: no false "AUTO"
  assert.equal(cat('ALINORA DEMO', '', -3000), 'Shopping');
  assert.equal(cat('KIK', '', -2500), 'Shopping');
  assert.equal(cat('TEDI', '', -2500), 'Shopping');
  assert.equal(cat('DM', '', -2500), 'Shopping');
  assert.equal(cat('ALTEX', '', -2500), 'Shopping');
  assert.equal(cat('EMAG', '', -2500), 'Shopping');
  assert.equal(cat('PREMIUM VAPING', '', -1000), 'Vaping & Smoking');
  assert.equal(cat('TOBACCO WORLD', '', -3341), 'Vaping & Smoking');
  assert.equal(cat('VAPE SHOP', '', -5000), 'Vaping & Smoking');
  assert.equal(cat('IQOS STORE', '', -2000), 'Vaping & Smoking');
  assert.equal(cat('TIGARI', '', -2500), 'Vaping & Smoking');
  assert.equal(cat('PAYPAL', '', -2500), null); // no subscription category/rules by default
  assert.equal(cat('ELECTRICA FURNIZARE', '', -18860), 'Bills & Utilities');
  assert.equal(cat('ANDREAS STIHL', '', -10000), 'Eating Out'); // company canteen
  assert.equal(cat('INDECO SOFT', '', -3000), 'Eating Out'); // vending machine operator
  assert.equal(cat('ANDREAS STIHL POWER TOOLS', 'SALARY', 520000), 'Salary');
  assert.equal(cat('PLUXEE', 'Corporate NOPF TopUp', 75000), 'Meal Tickets');
  assert.equal(cat('DEMO FRIEND', 'Transfer in cont Raiffeisen', 15000), 'Other Income');
  assert.equal(cat('SAMPLE FRIEND', 'Share dinner', 7500), 'Other Income');
  assert.equal(cat('UNKNOWN SHOP', '', -1000), null);
  db.close();
});
