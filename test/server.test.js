'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { openDatabase } = require('../src/db');
const { FinanceService } = require('../src/service');
const { createServer } = require('../server');

const SAMPLES = path.join(__dirname, '..', 'samples');

async function withServer(fn) {
  const db = openDatabase(':memory:');
  const service = new FinanceService(db);
  const server = createServer(service);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, service);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
}

async function json(base, method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

test('HTTP API serves the SPA and supports the full import-to-dashboard flow', async () => {
  await withServer(async (base) => {
    // Static frontend
    const index = await fetch(base + '/');
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-type'), /text\/html/);
    const html = await index.text();
    assert.match(html, /class="app"/);
    assert.match(html, /src="\/app\.js"/);
    assert.match(html, /id="category-dialog"/);
    assert.match(html, /href="\/transactions"/);

    // Client routes serve the SPA shell for deep links and refreshes.
    for (const routePath of ['/dashboard', '/transactions', '/categories', '/import', '/transactions/']) {
      const res = await fetch(base + routePath);
      assert.equal(res.status, 200, routePath);
      assert.match(res.headers.get('content-type'), /text\/html/, routePath);
      assert.match(await res.text(), /src="\/app\.js"/, routePath);
    }
    const head = await fetch(base + '/transactions', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.match(head.headers.get('content-type'), /text\/html/);

    // Unknown paths and missing assets still return 404, not the SPA shell.
    assert.equal((await fetch(base + '/not-a-route')).status, 404);
    assert.equal((await fetch(base + '/missing.js')).status, 404);

    // Frontend assets are served with the right content types
    const css = await fetch(base + '/styles.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    const js = await fetch(base + '/app.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);

    // Path traversal is blocked
    const traversal = await fetch(base + '/..%2f..%2fpackage.json');
    assert.ok([403, 404].includes(traversal.status));

    // Unknown API route
    const missing = await json(base, 'GET', '/api/nope');
    assert.equal(missing.status, 404);
    assert.match(missing.data.error, /not found/i);

    // Empty state
    const meta0 = await json(base, 'GET', '/api/meta');
    assert.equal(meta0.status, 200);
    assert.equal(meta0.data.totals.all, 0);
    assert.ok(meta0.data.years.length === 0);
    const dash0 = await json(base, 'GET', '/api/dashboard');
    assert.equal(dash0.status, 200);
    assert.equal(dash0.data.summary.expensesCents, 0);
    const cats0 = await json(base, 'GET', '/api/categories');
    assert.equal(cats0.data.categories.length, 13);

    // Import both samples
    const files = [
      { name: 'bank-statement.xlsx', data: fs.readFileSync(path.join(SAMPLES, 'bank-statement.xlsx')).toString('base64') },
      { name: 'pluxee-meal-tickets.pdf', data: fs.readFileSync(path.join(SAMPLES, 'pluxee-meal-tickets.pdf')).toString('base64') },
    ];
    const imp = await json(base, 'POST', '/api/import', { files });
    assert.equal(imp.status, 200);
    assert.equal(imp.data.results.length, 2);
    assert.ok(imp.data.results.every((r) => r.ok));
    assert.equal(imp.data.results[0].inserted, 58);
    assert.equal(imp.data.results[1].inserted, 44);
    assert.equal(imp.data.auto.categorized, 92);

    // Pluxee only exports PDFs; CSV uploads are rejected per file.
    const csvAttempt = await json(base, 'POST', '/api/import', {
      files: [{ name: 'pluxee.csv', data: Buffer.from('Date,Merchant,Sum,Type\n10.11.2026,Pluxee,750.00,TopUp').toString('base64') }],
    });
    assert.equal(csvAttempt.status, 200);
    assert.equal(csvAttempt.data.results[0].ok, false);
    assert.match(csvAttempt.data.results[0].error, /Unsupported file type/);

    // Invalid JSON body
    const badRes = await fetch(base + '/api/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });
    assert.equal(badRes.status, 400);
    assert.match((await badRes.json()).error, /Invalid JSON/);

    // Empty import payload
    const noFiles = await json(base, 'POST', '/api/import', { files: [] });
    assert.equal(noFiles.status, 400);

    // Meta + dashboard
    const meta = await json(base, 'GET', '/api/meta');
    assert.deepEqual(meta.data.years, [
      { year: 2026, count: 53 },
      { year: 2025, count: 47 },
    ]);
    assert.equal(meta.data.totals.all, 102);

    const dash = await json(base, 'GET', '/api/dashboard?year=2026&month=11');
    assert.equal(dash.data.summary.expensesCents, 246682);
    assert.equal(dash.data.summary.incomeCents, 621050);
    assert.equal(dash.data.categories.length, 7);

    const dashAll = await json(base, 'GET', '/api/dashboard?year=all');
    assert.equal(dashAll.data.period.allTime, true);
    assert.equal(dashAll.data.summary.count, 100);
    assert.equal(dashAll.data.summary.incomeCents, 1183850);

    // Transactions + filters
    const list = await json(base, 'GET', '/api/transactions?year=2026&month=11&limit=5');
    assert.equal(list.data.total, 53);
    assert.equal(list.data.items.length, 5);
    const txId = list.data.items[0].id;

    const filtered = await json(base, 'GET', '/api/transactions?search=profi&type=expense&limit=200');
    assert.equal(filtered.data.total, 4);

    // Manual category assignment
    const categories = (await json(base, 'GET', '/api/categories')).data.categories;
    const other = categories.find((c) => c.name === 'Other');
    const patched = await json(base, 'PATCH', `/api/transactions/${txId}`, { categoryId: other.id });
    assert.equal(patched.status, 200);
    assert.equal(patched.data.categoryName, 'Other');
    assert.equal(patched.data.categorySource, 'manual');

    const badPatch = await json(base, 'PATCH', `/api/transactions/${txId}`, { categoryId: 999999 });
    assert.equal(badPatch.status, 400);
    const missingPatch = await json(base, 'PATCH', '/api/transactions/999999', { excluded: true });
    assert.equal(missingPatch.status, 404);

    // Category CRUD
    const uncatBefore = await json(base, 'GET', '/api/transactions?category=uncategorized&limit=50');
    assert.equal(uncatBefore.data.total, 8); // BOOKSHOP DEMO (x2), NETFLIX DEMO (x2), PAYPAL, PLANTSHOP DEMO (x2), SECOND HAND BOOKS DEMO
    const created = await json(base, 'POST', '/api/categories', {
      name: 'Vending',
      color: '#0ea5e9',
      emoji: '🥤',
      keywords: 'INDECO SOFT, BOOKSHOP DEMO',
    });
    assert.equal(created.status, 201);
    assert.ok(created.data.auto.categorized >= 1);
    const uncat = await json(base, 'GET', '/api/transactions?category=uncategorized&limit=50');
    assert.equal(uncat.data.total, 6); // NETFLIX DEMO (x2), PAYPAL, PLANTSHOP DEMO (x2), SECOND HAND BOOKS DEMO stay unmatched

    const dup = await json(base, 'POST', '/api/categories', { name: 'vending' });
    assert.equal(dup.status, 409);

    const updated = await json(base, 'PUT', `/api/categories/${created.data.id}`, {
      name: 'Vending & Snacks',
      color: '#0ea5e9',
      emoji: '🥤',
      keywords: 'INDECO SOFT',
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.id, created.data.id);
    const uncatAfterEdit = await json(base, 'GET', '/api/transactions?category=uncategorized&limit=50');
    assert.equal(uncatAfterEdit.data.total, 8); // BOOKSHOP DEMO (x2) + NETFLIX DEMO (x2) + PAYPAL + PLANTSHOP DEMO (x2) + SECOND HAND BOOKS DEMO

    const removed = await json(base, 'DELETE', `/api/categories/${created.data.id}`);
    assert.equal(removed.status, 200);
    const eatingOut = (await json(base, 'GET', '/api/categories')).data.categories.find((c) => c.name === 'Eating Out');
    // One Eating Out row (the most recent transaction) was moved to Other above.
    assert.equal(eatingOut.txCount, 28);

    // Auto-categorize endpoint
    const auto = await json(base, 'POST', '/api/transactions/auto-categorize', {});
    assert.equal(auto.status, 200);
    assert.equal(typeof auto.data.updated, 'number');

    // Import history + undo
    const imports = await json(base, 'GET', '/api/imports');
    assert.equal(imports.data.length, 2);
    const bankImport = imports.data.find((i) => i.source === 'bank');
    const undo = await json(base, 'DELETE', `/api/imports/${bankImport.id}`);
    assert.equal(undo.status, 200);
    assert.equal(undo.data.deletedTransactions, 58);
    const after = await json(base, 'GET', '/api/dashboard?year=2026&month=11');
    assert.equal(after.data.summary.count, 22); // only the 2026 Pluxee transactions remain

    // Re-import restores the bank transactions
    const again = await json(base, 'POST', '/api/import', { files: [files[0]] });
    assert.equal(again.data.results[0].inserted, 58);
  });
});
