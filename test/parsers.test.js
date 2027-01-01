'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { parseFile } = require('../src/parsers');

const SAMPLES = path.join(__dirname, '..', 'samples');
const bankBuffer = fs.readFileSync(path.join(SAMPLES, 'bank-statement.xlsx'));
const pdfBuffer = fs.readFileSync(path.join(SAMPLES, 'pluxee-meal-tickets.pdf'));

test('bank XLSX parser reads every transaction and matches statement totals', () => {
  const parsed = parseFile('bank-statement.xlsx', bankBuffer);
  assert.equal(parsed.source, 'bank');
  assert.equal(parsed.transactions.length, 58);

  const debit = parsed.transactions.filter((t) => t.amountCents < 0).reduce((sum, t) => sum - t.amountCents, 0);
  const credit = parsed.transactions.filter((t) => t.amountCents > 0).reduce((sum, t) => sum + t.amountCents, 0);
  assert.equal(debit, 440022); // 4,400.22 RON (includes the excluded internal transfer)
  assert.equal(credit, 1040850); // 10,408.50 RON

  const meta = parsed.meta;
  assert.equal(meta.holder, 'JANE EXAMPLE');
  assert.equal(meta.iban, 'RO00DEMO0000000000000001');
  assert.equal(meta.bank, 'RAIFFEISEN BANK S.A.');
  assert.match(meta.period, /02\/11\/2025.*27\/11\/2026/);
});

test('bank XLSX parser extracts merchants, descriptions and the internal transfer', () => {
  const { transactions } = parseFile('bank-statement.xlsx', bankBuffer);
  const byMerchant = (name) => transactions.filter((t) => t.merchant === name);

  // Salary: counterparty canonicalized, SALARY note kept, debit/credit metadata dropped.
  const salary = byMerchant('DEMO EMPLOYER');
  assert.equal(salary.length, 2);
  assert.ok(salary.every((s) => s.description === 'SALARY' && s.amountCents > 0));

  // Card payment at PROFI: merchant parsed from the first description segment.
  const profi = byMerchant('PROFI DEMO');
  assert.equal(profi.length, 4);
  assert.ok(profi.every((t) => t.amountCents < 0 && t.description === ''));

  // FX card payments keep the exchange-rate info but drop card boilerplate.
  const tedi = byMerchant('TEDI')[0];
  assert.match(tedi.description, /Suma originala 2900 HUF/);
  assert.doesNotMatch(tedi.description, /Card nr|Data utilizarii/);

  // Internally transferred money is flagged as excluded and not counted as spending.
  const excluded = transactions.filter((t) => t.excluded === 1);
  assert.equal(excluded.length, 2);
  assert.ok(excluded.every((t) => t.merchant === 'JANE EXAMPLE' && t.amountCents < 0));
  assert.ok(excluded.every((t) => t.description.match(/Transfer intre conturile proprii/)));

  // Processor prefixes are stripped from card merchants.
  assert.ok(byMerchant('EMAG DEMO').length === 2);
  assert.equal(byMerchant('PAYPAL').length, 1);
  assert.match(byMerchant('PAYPAL')[0].description, /Valoare in EUR 12.00/);
});

test('Pluxee PDF parser reads every transaction including the top-up', () => {
  const parsed = parseFile('pluxee-meal-tickets.pdf', pdfBuffer);
  assert.equal(parsed.source, 'pluxee');
  assert.equal(parsed.transactions.length, 44);
  assert.ok(parsed.transactions.every((t) => t.source === 'pluxee' && t.excluded === 0));

  const topUps = parsed.transactions.filter((t) => t.amountCents > 0);
  assert.equal(topUps.length, 2);
  // First top-up (2025)
  assert.deepEqual(topUps.find((t) => t.date === '2025-11-10'), {
    source: 'pluxee',
    date: '2025-11-10',
    merchant: 'PLUXEE',
    description: 'Corporate NOPF TopUp',
    amountCents: 68000,
    excluded: 0,
  });
  // Second top-up (2026)
  assert.deepEqual(topUps.find((t) => t.date === '2026-11-10'), {
    source: 'pluxee',
    date: '2026-11-10',
    merchant: 'PLUXEE',
    description: 'Corporate NOPF TopUp',
    amountCents: 75000,
    excluded: 0,
  });

  const merchants = new Set(parsed.transactions.map((t) => t.merchant));
  assert.deepEqual([...merchants].sort(), ['CAFE DEMO', 'MARKET DEMO', 'PIZZA DEMO', 'PLUXEE', 'RESTAURANT DEMO']);
  assert.equal(parsed.transactions.filter((t) => t.merchant === 'MARKET DEMO').length, 22);
  assert.equal(parsed.transactions.filter((t) => t.merchant === 'CAFE DEMO').length, 12);
  assert.equal(parsed.transactions.filter((t) => t.merchant === 'PIZZA DEMO').length, 6);
});

test('unsupported files fail with friendly errors', () => {
  assert.throws(() => parseFile('empty.pdf', Buffer.alloc(0)), /empty/i);
  assert.throws(() => parseFile('empty.xlsx', Buffer.alloc(0)), /empty/i);
  assert.throws(() => parseFile('notes.docx', Buffer.from('hello')), /Unsupported file type/);
  // Pluxee only exports PDFs, so CSV files are rejected rather than half-supported.
  assert.throws(
    () => parseFile('pluxee.csv', Buffer.from('Date,Merchant,Sum,Type\n10.11.2026,Pluxee,750.00,TopUp')),
    /Unsupported file type/
  );
  assert.throws(() => parseFile('notpdf.pdf', Buffer.from('%PDF-1.4 nothing')), /PDF|pages/i);
  const fakeXlsx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('not a zip')]);
  assert.throws(() => parseFile('broken.xlsx', fakeXlsx));
});
