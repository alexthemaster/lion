'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { openDatabase } = require('../src/db');
const { FinanceService } = require('../src/service');

const SAMPLES = path.join(__dirname, '..', 'samples');
const b64 = (name) => fs.readFileSync(path.join(SAMPLES, name)).toString('base64');
const BANK = { name: 'bank-statement.xlsx', data: b64('bank-statement.xlsx') };
const PDF = { name: 'pluxee-meal-tickets.pdf', data: b64('pluxee-meal-tickets.pdf') };

function freshService() {
  const db = openDatabase(':memory:');
  return { db, service: new FinanceService(db) };
}

test('importFiles parses, stores and auto-categorizes both sample files', () => {
  const { db, service } = freshService();
  const result = service.importFiles([BANK, PDF]);

  assert.equal(result.results.length, 2);
  const [bank, pluxee] = result.results;
  assert.equal(bank.ok, true);
  assert.equal(bank.source, 'bank');
  assert.equal(bank.inserted, 58);
  assert.equal(bank.skipped, 0);
  assert.equal(bank.dateFrom, '2025-11-03');
  assert.equal(bank.dateTo, '2026-11-27');
  assert.equal(bank.meta.holder, 'JANE EXAMPLE');
  assert.match(bank.formatLabel, /RAIFFEISEN/);

  assert.equal(pluxee.ok, true);
  assert.equal(pluxee.source, 'pluxee');
  assert.equal(pluxee.inserted, 44);
  assert.equal(pluxee.skipped, 0);
  assert.equal(pluxee.dateFrom, '2025-11-10');
  assert.equal(pluxee.dateTo, '2026-11-27');

  assert.equal(result.auto.categorized, 92); // 102 rows minus 5 uncategorized and 2 excluded
  assert.equal(result.auto.uncategorized, 10); // BOOKSHOP DEMO, NETFLIX DEMO, PAYPAL, SECOND HAND BOOKS DEMO, PLANTSHOP DEMO + 2 excluded transfers

  const total = db.prepare('SELECT COUNT(*) AS c FROM transactions').get().c;
  assert.equal(total, 102);

  // The internal transfers are excluded and stay uncategorized after auto-categorization.
  const transfers = db.prepare("SELECT * FROM transactions WHERE merchant = 'JANE EXAMPLE'").all();
  assert.equal(transfers.length, 2);
  transfers.forEach((t) => {
    assert.equal(t.excluded, 1);
    assert.equal(t.category_id, null);
    assert.equal(t.category_source, null);
  });

  // Spot checks of auto-assigned categories.
  const categoryFor = (merchant, extraWhere = '') =>
    db
      .prepare(
        `SELECT c.name FROM transactions t JOIN categories c ON c.id = t.category_id
         WHERE t.merchant = ?${extraWhere} ORDER BY t.amount_cents DESC LIMIT 1`
      )
      .get(merchant).name;
  assert.equal(categoryFor('MARKET DEMO'), 'Groceries');
  assert.equal(categoryFor('DEMO EMPLOYER'), 'Salary');
  assert.equal(categoryFor('PLUXEE'), 'Meal Tickets');
  assert.equal(categoryFor('OMV DEMO'), 'Transport & Fuel');
  assert.equal(categoryFor('DEDEMAN DEMO'), 'Home & Garden');
  assert.equal(categoryFor('RESTAURANT DEMO'), 'Eating Out');
  assert.equal(categoryFor('TEDI'), 'Shopping');

  // Unmatched rows are uncategorized, not dropped; subscription rules are gone.
  const uncategorized = db.prepare('SELECT merchant FROM transactions WHERE category_id IS NULL AND excluded = 0 ORDER BY merchant').all();
  assert.deepEqual(uncategorized.map((r) => r.merchant), [
    'BOOKSHOP DEMO', 'BOOKSHOP DEMO',
    'NETFLIX DEMO', 'NETFLIX DEMO',
    'PAYPAL',
    'PLANTSHOP DEMO', 'PLANTSHOP DEMO',
    'SECOND HAND BOOKS DEMO'
  ]);

  const imports = service.listImports();
  assert.equal(imports.length, 2);
  assert.equal(imports[1].filename, 'bank-statement.xlsx');
  db.close();
});

test('re-importing the same files inserts nothing', () => {
  const { db, service } = freshService();
  service.importFiles([BANK, PDF]);

  const again = service.importFiles([BANK, PDF]);
  assert.deepEqual(
    again.results.map((r) => [r.filename, r.inserted, r.skipped]),
    [
      ['bank-statement.xlsx', 0, 58],
      ['pluxee-meal-tickets.pdf', 0, 44],
    ]
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM transactions').get().c, 102);
  // No-op imports are not recorded in the history.
  assert.equal(service.listImports().length, 2);
  db.close();
});

test('duplicate purchases within one file are preserved using occurrence indexes', () => {
  const { db, service } = freshService();
  const first = service.importFiles([BANK]);
  assert.equal(first.results[0].inserted, 58);

  // The bank sample contains two identical 12.50 RON coffee purchases on 2 Nov 2026.
  const identical = db
    .prepare(
      `SELECT date, amount_cents, merchant, description, COUNT(*) AS c
       FROM transactions WHERE merchant = 'CAFE DEMO'
       GROUP BY date, amount_cents, merchant, description
       ORDER BY c DESC LIMIT 1`
    )
    .get();
  assert.equal(identical.c, 2);
  assert.equal(identical.date, '2026-11-02');
  assert.equal(identical.amount_cents, -1250);
  assert.equal(db.prepare('SELECT COUNT(DISTINCT fingerprint) AS c FROM transactions').get().c, 58);

  const second = service.importFiles([BANK]);
  assert.equal(second.results[0].inserted, 0);
  assert.equal(second.results[0].skipped, 58);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM transactions').get().c, 58);
  db.close();
});

test('importFiles reports per-file errors without aborting other files', () => {
  const { db, service } = freshService();
  const result = service.importFiles([
    { name: 'pluxee.csv', data: Buffer.from('Date,Merchant,Sum,Type\nnot,a,date,row').toString('base64') },
    { name: 'empty.pdf', data: '' },
    BANK,
  ]);
  assert.equal(result.results[0].ok, false);
  assert.match(result.results[0].error, /Unsupported file type/);
  assert.equal(result.results[1].ok, false);
  assert.match(result.results[1].error, /empty/i);
  assert.equal(result.results[2].ok, true);
  assert.equal(result.results[2].inserted, 58);
  assert.throws(() => service.importFiles([]), /No files/);
  db.close();
});

test('manual category overrides survive rule changes and auto re-runs', () => {
  const { db, service } = freshService();
  service.importFiles([BANK, PDF]);
  const profi = db.prepare("SELECT id FROM transactions WHERE merchant = 'PROFI DEMO' LIMIT 1").get();

  const otherId = db.prepare("SELECT id FROM categories WHERE name = 'Other'").get().id;
  const updated = service.updateTransaction(profi.id, { categoryId: otherId });
  assert.equal(updated.categorySource, 'manual');
  assert.equal(updated.categoryName, 'Other');

  // Editing keywords and re-running rules must not touch manual overrides.
  const categories = service.listCategories().categories;
  const groceries = categories.find((c) => c.name === 'Groceries');
  service.updateCategory(groceries.id, {
    name: 'Groceries',
    color: groceries.color,
    emoji: groceries.emoji,
    keywords: [...groceries.keywords, 'PROFI DEMO'],
  });
  service.autoCategorize();
  const after = service.listTransactions({ search: 'PROFI DEMO', limit: 50 }).items.find((t) => t.id === profi.id);
  assert.equal(after.categoryName, 'Other');
  assert.equal(after.categorySource, 'manual');

  // Clearing the category makes it auto-eligible again.
  const cleared = service.updateTransaction(profi.id, { categoryId: null });
  assert.equal(cleared.categorySource, null);
  assert.equal(cleared.categoryId, null);
  const auto = service.autoCategorize();
  assert.ok(auto.updated > 0);
  const recategorized = service.listTransactions({ search: 'PROFI DEMO', limit: 50 }).items.find((t) => t.id === profi.id);
  assert.equal(recategorized.categoryName, 'Groceries');
  assert.equal(recategorized.categorySource, 'auto');
  db.close();
});

test('user keywords beat built-in keywords; priority is kept on edit and new ones win', () => {
  const { db, service } = freshService();
  service.importFiles([BANK, PDF]);

  // Find "Other" (id 8) and add a user keyword that overlaps a built-in rule.
  const categories = service.listCategories().categories;
  const other = categories.find((c) => c.name === 'Other');
  service.updateCategory(other.id, {
    name: 'Other',
    color: other.color,
    emoji: other.emoji,
    keywords: [...other.keywords, 'PROFI'],
  });

  let profi = db.prepare("SELECT category_id, category_source FROM transactions WHERE merchant = 'PROFI DEMO' LIMIT 1").get();
  assert.equal(profi.category_id, other.id);
  assert.equal(profi.category_source, 'auto');

  // Built-in keyword of another category does not override the user keyword (priority 0).
  const groceries = categories.find((c) => c.name === 'Groceries');
  service.updateCategory(groceries.id, {
    name: 'Groceries',
    color: groceries.color,
    emoji: groceries.emoji,
    keywords: [...groceries.keywords, 'UNIQUE SHOP'],
  });
  // Built-in PROFI keyword keeps priority 100; user "PROFI" keeps priority 0 even after re-save.
  const otherAfter = service.listCategories().categories.find((c) => c.id === other.id);
  service.updateCategory(other.id, {
    name: 'Other',
    color: otherAfter.color,
    emoji: otherAfter.emoji,
    keywords: [...otherAfter.keywords, 'NEW MERCHANT'],
  });
  profi = db.prepare("SELECT category_id FROM transactions WHERE merchant = 'PROFI DEMO' LIMIT 1").get();
  assert.equal(profi.category_id, other.id);
  db.close();
});

test('creating, updating and deleting categories re-runs auto-categorization', () => {
  const { db, service } = freshService();
  service.importFiles([BANK, PDF]);

  // Before adding any category, BOOKSHOP DEMO, NETFLIX DEMO and PAYPAL are uncategorized
  // (the excluded transfers do not count).
  assert.equal(service.listTransactions({ category: 'uncategorized', limit: 100 }).total, 8);

  const created = service.createCategory({
    name: 'Vending',
    color: '#0ea5e9',
    emoji: '🥤',
    keywords: 'INDECO SOFT, BOOKSHOP DEMO',
  });
  assert.ok(created.id > 0);
  const uncat = service.listTransactions({ category: 'uncategorized', limit: 100 });
  assert.equal(uncat.total, 6); // NETFLIX DEMO (x2), PAYPAL, PLANTSHOP DEMO (x2), SECOND HAND BOOKS DEMO stay unmatched
  const bookshop = db.prepare("SELECT category_id, category_source FROM transactions WHERE merchant = 'BOOKSHOP DEMO'").get();
  assert.equal(bookshop.category_id, created.id);
  assert.equal(bookshop.category_source, 'auto');

  // Adding a keyword moves existing auto-categorized transactions (user keyword beats built-in).
  const upd = service.updateCategory(created.id, {
    name: 'Vending & Snacks',
    color: '#0ea5e9',
    emoji: '🥤',
    keywords: 'INDECO SOFT, BOOKSHOP DEMO, PLUXEE',
  });
  assert.ok(upd.auto.updated >= 1);
  const pluxee = db.prepare("SELECT category_id FROM transactions WHERE merchant = 'PLUXEE'").get();
  assert.equal(pluxee.category_id, created.id);

  // Removing the keyword sends PLUXEE back to its built-in category.
  service.updateCategory(created.id, {
    name: 'Vending & Snacks',
    color: '#0ea5e9',
    emoji: '🥤',
    keywords: 'INDECO SOFT, BOOKSHOP DEMO',
  });
  const pluxeeBack = db.prepare("SELECT category_id FROM transactions WHERE merchant = 'PLUXEE'").get();
  assert.notEqual(pluxeeBack.category_id, created.id);
  const mealTickets = service.listCategories().categories.find((c) => c.name === 'Meal Tickets');
  assert.equal(pluxeeBack.category_id, mealTickets.id);

  // Deleting the category clears its transactions (including manual ones) and re-runs the remaining rules.
  const market = db.prepare("SELECT id FROM transactions WHERE merchant = 'MARKET DEMO' LIMIT 1").get();
  service.updateTransaction(market.id, { categoryId: created.id });
  const del = service.deleteCategory(created.id);
  assert.ok(del.auto.checked > 0);
  const orphan = db.prepare('SELECT COUNT(*) AS c FROM transactions WHERE category_id = ?').get(created.id).c;
  assert.equal(orphan, 0);
  // MARKET DEMO falls back to its built-in rule; BOOKSHOP DEMO has no rule and becomes uncategorized.
  const marketAfterDelete = db
    .prepare(
      `SELECT c.name AS category_name, t.category_source
       FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
       WHERE t.id = ?`
    )
    .get(market.id);
  assert.equal(marketAfterDelete.category_name, 'Groceries');
  assert.equal(marketAfterDelete.category_source, 'auto');
  const bookshopAfterDelete = db.prepare("SELECT category_id, category_source FROM transactions WHERE merchant = 'BOOKSHOP DEMO'").get();
  assert.equal(bookshopAfterDelete.category_id, null);
  assert.equal(bookshopAfterDelete.category_source, null);

  // Validation and conflicts.
  assert.throws(() => service.createCategory({ name: '  ' }), /name/i);
  assert.throws(() => service.createCategory({ name: 'groceries' }), (err) => err.status === 409);
  assert.throws(() => service.updateCategory(99999, { name: 'Nope', keywords: '' }), (err) => err.status === 404);
  assert.throws(() => service.deleteCategory(99999), (err) => err.status === 404);
  db.close();
});

test('excluded flag can be toggled and internal transfers are ignored by stats', () => {
  const { db, service } = freshService();
  service.importFiles([BANK, PDF]);
  const transfers = db.prepare("SELECT id FROM transactions WHERE merchant = 'JANE EXAMPLE'").all();
  assert.equal(transfers.length, 2);
  const profi = db.prepare("SELECT id FROM transactions WHERE merchant = 'PROFI DEMO' ORDER BY id LIMIT 1").get();

  const before = service.dashboard({ year: 2026, month: 11 });
  assert.equal(before.summary.excludedCount, 1);
  assert.equal(before.summary.count, 53);

  // Un-excluding one transfer auto-categorizes it (Other Income fallback for positive amounts is
  // not applied because it is an expense: it stays uncategorized).
  // But there's still one more excluded transfer from 2025, so excludedCount stays 1.
  const included = service.updateTransaction(transfers[0].id, { excluded: false });
  assert.equal(included.excluded, false);
  const after = service.dashboard({ year: 2026, month: 11 });
  assert.equal(after.summary.excludedCount, 1);
  assert.equal(after.summary.count, 53);

  // Excluding an auto-categorized expense clears its category and removes it from totals.
  const excludedProfi = service.updateTransaction(profi.id, { excluded: true });
  assert.equal(excludedProfi.excluded, true);
  assert.equal(excludedProfi.categoryId, null);
  assert.equal(excludedProfi.categorySource, null);

  // Re-including runs auto-categorization again.
  const restored = service.updateTransaction(profi.id, { excluded: false });
  assert.equal(restored.categoryName, 'Groceries');
  assert.equal(restored.categorySource, 'auto');

  // Manual categories are kept when a transaction is excluded.
  const otherId = db.prepare("SELECT id FROM categories WHERE name = 'Other'").get().id;
  const manual = service.updateTransaction(profi.id, { categoryId: otherId });
  const excludedManual = service.updateTransaction(profi.id, { excluded: true });
  assert.equal(excludedManual.categoryName, 'Other');
  assert.equal(excludedManual.categorySource, 'manual');

  // Excluded transactions are hidden unless requested.
  const hidden = service.listTransactions({ year: 2026, month: 11, limit: 200 });
  assert.equal(hidden.total, 53);
  const shown = service.listTransactions({ year: 2026, month: 11, includeExcluded: '1', limit: 200 });
  assert.equal(shown.total, 54);
  db.close();
});

test('dashboard computes totals, breakdowns and trends', () => {
  const { db, service } = freshService();
  service.importFiles([BANK, PDF]);

  const dash = service.dashboard({ year: 2026, month: 11 });
  assert.equal(dash.period.month, 11);
  assert.equal(dash.period.source, null);
  assert.equal(dash.summary.incomeCents, 621050);
  assert.equal(dash.summary.expensesCents, 246682);
  assert.equal(dash.summary.netCents, 374368);
  assert.equal(dash.summary.count, 53);
  assert.equal(dash.summary.excludedCount, 1);
  assert.equal(dash.summary.savingsRate, 60.3);
  assert.equal(dash.summary.deltas.expensesPct, null);

  const totalCat = dash.categories.reduce((s, c) => s + c.amountCents, 0);
  assert.equal(totalCat, 246682);
  const byName = Object.fromEntries(dash.categories.map((c) => [c.name, c]));
  assert.equal(byName.Groceries.amountCents, 75070);
  assert.equal(byName['Eating Out'].amountCents, 43250);
  assert.equal(byName['Eating Out'].count, 15);
  assert.equal(byName['Home & Garden'].amountCents, 21000);
  assert.equal(byName.Uncategorized.amountCents, 18150); // BOOKSHOP DEMO + PAYPAL + NETFLIX DEMO + the two extra unmatched rows
  assert.equal(byName.Uncategorized.count, 5);
  assert.equal(byName.Uncategorized.id, null);
  assert.equal(byName['Vaping & Smoking'], undefined); // no vape merchants in the synthetic samples

  assert.equal(dash.monthly.length, 12);
  assert.equal(dash.monthly[10].incomeCents, 621050);
  assert.equal(dash.monthly[10].expensesCents, 246682);
  assert.equal(dash.monthly[9].expensesCents, 0);

  const topMerchant = dash.merchants[0];
  assert.equal(topMerchant.merchant, 'MARKET DEMO');
  assert.equal(topMerchant.amountCents, 64205);
  assert.ok(!dash.merchants.some((m) => m.merchant === 'JANE EXAMPLE'));

  assert.deepEqual(dash.yearly, [
    { year: 2026, incomeCents: 621050, expensesCents: 246682, netCents: 374368, count: 53 },
    { year: 2025, incomeCents: 562800, expensesCents: 205000, netCents: 357800, count: 47 },
  ]);
  assert.equal(dash.largest.length, 6);
  assert.equal(dash.largest[0].merchant, 'DEDEMAN DEMO');
  assert.equal(dash.largest[0].amountCents, -21000);
  assert.deepEqual(dash.availableYears, [2026, 2025]);

  // Whole-year view aggregates the same data when there is only one month.
  const yearly = service.dashboard({ year: 2026 });
  assert.equal(yearly.period.month, null);
  assert.equal(yearly.summary.expensesCents, 246682);

  // Source filter narrows the numbers.
  const pluxeeOnly = service.dashboard({ year: 2026, month: 11, source: 'pluxee' });
  assert.equal(pluxeeOnly.summary.incomeCents, 75000);
  assert.equal(pluxeeOnly.summary.count, 22);
  const bankOnly = service.dashboard({ year: 2026, month: 11, source: 'bank' });
  assert.equal(bankOnly.summary.count, 31); // 32 minus the excluded transfer
  assert.equal(bankOnly.summary.expensesCents, 180092); // 2,400.92 minus the excluded 600.00 transfer
  assert.equal(bankOnly.summary.incomeCents, 546050);
  assert.equal(pluxeeOnly.summary.expensesCents, 66590); // 21 meal-ticket purchases

  // Unknown year/month fall back gracefully.
  const fallback = service.dashboard({ year: 'abc', month: '99' });
  assert.equal(fallback.period.year, 2026);
  assert.equal(fallback.period.month, null);
  db.close();
});

test('all-time dashboard aggregates across years', () => {
  const { db, service } = freshService();
  service.importFiles([BANK, PDF]);

  const dash = service.dashboard({ year: 'all' });
  assert.equal(dash.period.allTime, true);
  assert.equal(dash.period.year, null);
  assert.equal(dash.period.month, null);
  assert.equal(dash.summary.incomeCents, 1183850);
  assert.equal(dash.summary.expensesCents, 451682);
  assert.equal(dash.summary.netCents, 732168);
  assert.equal(dash.summary.count, 100);
  assert.equal(dash.summary.savingsRate, 61.8);
  assert.deepEqual(dash.availableYears, [2026, 2025]);
  assert.equal(dash.categories.reduce((s, c) => s + c.amountCents, 0), 451682);
  assert.equal(dash.monthly.length, 12);
  assert.equal(dash.monthly[10].incomeCents, 1183850); // both Nov 2025 and Nov 2026 aggregated
  assert.equal(dash.monthly[10].expensesCents, 451682);
  assert.equal(dash.yearly.length, 2);
  assert.equal(dash.largest.length, 6);
  assert.ok(dash.merchants.length > 0);

  // Month is ignored in all-time mode.
  const ignoredMonth = service.dashboard({ year: 'all', month: 11 });
  assert.equal(ignoredMonth.period.month, null);
  assert.equal(ignoredMonth.summary.count, 100);

  // The transactions list also treats year=all as all-time.
  const allTx = service.listTransactions({ year: 'all', limit: 200 });
  assert.equal(allTx.total, 100);
  db.close();
});

test('transactions listing supports filters, search and pagination', () => {
  const { db, service } = freshService();
  service.importFiles([BANK, PDF]);

  const all = service.listTransactions({ limit: 10 });
  assert.equal(all.total, 100);
  assert.equal(all.items.length, 10);
  assert.equal(all.offset, 0);

  const page2 = service.listTransactions({ limit: 10, offset: 10 });
  assert.equal(page2.items.length, 10);
  assert.notEqual(page2.items[0].id, all.items[0].id);

  const search = service.listTransactions({ search: 'bookshop', limit: 100 });
  assert.equal(search.total, 2); // 2025 + 2026
  assert.equal(search.items[0].merchant, 'BOOKSHOP DEMO');
  assert.ok(search.items.every((t) => /bookshop/i.test(t.merchant + ' ' + t.description)));

  // Search also covers descriptions ("SALARY").
  const byDescription = service.listTransactions({ search: 'salary', limit: 100 });
  assert.equal(byDescription.total, 2); // 2025 + 2026
  assert.equal(byDescription.items[0].merchant, 'DEMO EMPLOYER');

  // LIKE wildcards in the search string are treated literally.
  const wildcard = service.listTransactions({ search: '%', limit: 100 });
  assert.equal(wildcard.total, 0);

  const income = service.listTransactions({ type: 'income', limit: 100 });
  assert.equal(income.total, 9); // 2 salaries + 6 person-to-person/refund credits + 2 meal-ticket top-ups
  assert.ok(income.items.every((t) => t.amountCents > 0));

  const expense = service.listTransactions({ type: 'expense', limit: 200 });
  assert.equal(expense.total, 91);

  const bySource = service.listTransactions({ source: 'pluxee', limit: 200 });
  assert.equal(bySource.total, 44);

  const groc = db.prepare("SELECT id FROM categories WHERE name = 'Groceries'").get();
  const groceries = service.listTransactions({ category: String(groc.id), limit: 200 });
  assert.equal(groceries.total, 35);
  assert.ok(groceries.items.every((t) => t.categoryName === 'Groceries' && t.categorySource === 'auto'));

  const merchant = service.listTransactions({ merchant: 'MARKET DEMO', limit: 200 });
  assert.equal(merchant.total, 29); // 7 bank + 22 pluxee

  const october = service.listTransactions({ year: 2026, month: 10, limit: 50 });
  assert.equal(october.total, 0);

  // Sorting: date ascending/descending and amount by magnitude; unknown sort falls back.
  const newest = service.listTransactions({ limit: 200 });
  const oldest = service.listTransactions({ sort: 'date_asc', limit: 200 });
  assert.equal(oldest.total, 100);
  assert.ok(oldest.items[0].date <= oldest.items[oldest.items.length - 1].date);
  assert.equal(oldest.items[0].id, newest.items[newest.items.length - 1].id);

  const largest = service.listTransactions({ sort: 'amount_desc', limit: 200 });
  for (let i = 1; i < largest.items.length; i++) {
    assert.ok(Math.abs(largest.items[i - 1].amountCents) >= Math.abs(largest.items[i].amountCents));
  }
  assert.equal(largest.items[0].amountCents, 520000); // salary

  const smallest = service.listTransactions({ sort: 'amount_asc', limit: 200 });
  for (let i = 1; i < smallest.items.length; i++) {
    assert.ok(Math.abs(smallest.items[i - 1].amountCents) <= Math.abs(smallest.items[i].amountCents));
  }
  const smallestExpenses = service.listTransactions({ type: 'expense', sort: 'amount_asc', limit: 200 });
  assert.ok(smallestExpenses.items.every((t) => t.amountCents < 0));

  const invalidSort = service.listTransactions({ sort: 'amount; DROP TABLE transactions', limit: 200 });
  assert.deepEqual(invalidSort.items.map((t) => t.id), newest.items.map((t) => t.id));

  // Sorted pages stay consistent.
  const largestPage2 = service.listTransactions({ sort: 'amount_desc', limit: 10, offset: 10 });
  assert.deepEqual(largestPage2.items.map((t) => t.id), largest.items.slice(10, 20).map((t) => t.id));

  assert.throws(() => service.updateTransaction(99999, { categoryId: 1 }), (err) => err.status === 404);
  assert.throws(() => service.updateTransaction(1, {}), (err) => err.status === 400);
  assert.throws(() => service.updateTransaction(1, { categoryId: 9999 }), (err) => err.status === 400);
  db.close();
});

test('deleting an import removes exactly the transactions it added', () => {
  const { db, service } = freshService();
  service.importFiles([BANK, PDF]);
  const imports = service.listImports();
  const bankImport = imports.find((i) => i.source === 'bank');
  const pdfImport = imports.find((i) => i.source === 'pluxee');

  // Re-importing only part of a batch: delete one PDF transaction, then re-import PDF.
  const somePdf = db.prepare('SELECT id FROM transactions WHERE source = ? LIMIT 1').get('pluxee');
  db.prepare('DELETE FROM transactions WHERE id = ?').run(somePdf.id);
  const reimport = service.importFiles([PDF]);
  assert.equal(reimport.results[0].inserted, 1);
  const newImport = service.listImports().find((i) => i.id !== bankImport.id && i.id !== pdfImport.id);
  assert.equal(newImport.inserted, 1);
  assert.equal(newImport.skipped, 43);

  const del = service.deleteImport(bankImport.id);
  assert.equal(del.deletedTransactions, 58);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM transactions').get().c, 44);
  assert.equal(service.listImports().length, 2);

  service.deleteImport(pdfImport.id);
  service.deleteImport(newImport.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM transactions').get().c, 0);
  assert.equal(service.meta().totals.all, 0);
  assert.throws(() => service.deleteImport(99999), (err) => err.status === 404);
  db.close();
});

test('meta reports years, sources, categories and totals', () => {
  const { db, service } = freshService();
  service.importFiles([BANK, PDF]);
  const meta = service.meta();
  assert.deepEqual(meta.years, [
    { year: 2026, count: 53 },
    { year: 2025, count: 47 },
  ]);
  assert.deepEqual(
    meta.sources.map((s) => [s.id, s.count]),
    [
      ['bank', 56],
      ['pluxee', 44],
    ]
  );
  assert.equal(meta.categories.length, 13);
  assert.equal(meta.totals.all, 102);
  assert.equal(meta.totals.counted, 100);
  assert.equal(meta.totals.excluded, 2);
  assert.equal(meta.totals.firstDate, '2025-11-03');
  assert.equal(meta.totals.lastDate, '2026-11-27');
  assert.equal(meta.totals.imports, 2);
  db.close();
});
