#!/usr/bin/env node
'use strict';

// Regenerate the synthetic demo files in samples/.
// Every name, address, account/card number and transaction below is fictional.
// The Pluxee app exports only PDFs, so there is no CSV sample.
// Usage: node scripts/generate-samples.js

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const SAMPLES_DIR = path.join(__dirname, '..', 'samples');

// ------------------------------------------------------------------ shared data

const HOLDER = 'JANE EXAMPLE';
const IBAN = 'RO00DEMO0000000000000001';
const OTHER_IBAN = 'RO00DEMO0000000000000002';
const PERIOD_FROM = '02/11/2025';
const PERIOD_TO = '27/11/2026';

const CARD = 'Card nr. XXXX XXXX XXXX 0000';

// kind: 'card' | 'transfer'. For transfers, amountCents > 0 is income/credit.
const BANK_TRANSACTIONS = [
  // 2025 transactions
  { date: '2025-11-03', kind: 'card', raw: 'MARKET DEMO SRL ORADEA', amountCents: -7120 },
  { date: '2025-11-03', kind: 'card', raw: 'CAFE DEMO ORADEA', amountCents: -1180 },
  { date: '2025-11-04', kind: 'card', raw: 'PIZZA DEMO SRL', amountCents: -3900 },
  { date: '2025-11-04', kind: 'card', raw: 'OMV DEMO 42 ORADEA', amountCents: -17200 },
  { date: '2025-11-05', kind: 'card', raw: 'PROFI DEMO 101 ORADEA', amountCents: -3450 },
  { date: '2025-11-06', kind: 'card', raw: 'ELECTRICA DEMO SA BUCURESTI', amountCents: -13200 },
  { date: '2025-11-07', kind: 'card', raw: 'ALTEX DEMO ORADEA', amountCents: -8500 },
  {
    date: '2025-11-10', kind: 'transfer', raw: 'DEMO FRIEND', amountCents: 12000,
    segments: ['OPIB/1', 'Transfer in cont Raiffeisen'], bank: 'RAIFFEISEN BANK S.A.',
    iban: 'RO00DEMO0000000000000003', op: '1',
  },
  { date: '2025-11-10', kind: 'card', raw: 'RESTAURANT DEMO ORADEA', amountCents: -6200 },
  { date: '2025-11-10', kind: 'card', raw: 'BOLT DEMO SRL BUCURESTI', amountCents: -2100 },
  {
    date: '2025-11-11', kind: 'transfer', raw: 'DEMO EMPLOYER SRL', amountCents: 480000,
    segments: ['OPH/DEMO123/0001', 'SALARY'], bank: 'BANCA DEMO S.A.',
    iban: 'RO00DEMO0000000000000010', op: 'DEMO123', fiscal: 'DEMO12345',
  },
  {
    date: '2025-11-11', kind: 'transfer', raw: HOLDER, amountCents: -55000,
    segments: ['OPIB/9', 'Transfer intre conturile proprii'], bank: 'RAIFFEISEN BANK S.A.',
    iban: OTHER_IBAN, op: '9', internal: true,
  },
  { date: '2025-11-12', kind: 'card', raw: 'MARKET DEMO SRL ORADEA', amountCents: -3890 },
  { date: '2025-11-13', kind: 'card', raw: 'PayU*eMAG DEMO SRL', amountCents: -11500 },
  { date: '2025-11-14', kind: 'card', raw: 'PROFI DEMO 101 ORADEA', amountCents: -1720 },
  { date: '2025-11-15', kind: 'card', raw: 'DEDEMAN DEMO ORADEA', amountCents: -18500 },
  { date: '2025-11-17', kind: 'card', raw: 'DM DEMO FILIALA 12 ORADEA', amountCents: -5800 },
  { date: '2025-11-18', kind: 'card', raw: 'DIGI DEMO SA', amountCents: -3700 },
  { date: '2025-11-19', kind: 'card', raw: 'BOOKSHOP DEMO SRL ORADEA', amountCents: -4200 },
  { date: '2025-11-20', kind: 'card', raw: 'PLANTSHOP DEMO SRL ORADEA', amountCents: -1420 },
  { date: '2025-11-21', kind: 'card', raw: 'MARKET DEMO SRL ORADEA', amountCents: -6800 },
  {
    date: '2025-11-24', kind: 'transfer', raw: 'SHOP REFUND DEMO', amountCents: 2800,
    segments: ['OPIB/3', 'Refund'], bank: 'RAIFFEISEN BANK S.A.',
    iban: 'RO00DEMO0000000000000005', op: '3',
  },
  { date: '2025-11-24', kind: 'card', raw: 'NETFLIX DEMO SRL', amountCents: -2900 },
  { date: '2025-11-25', kind: 'card', raw: 'CAFE DEMO ORADEA', amountCents: -1650 },
  { date: '2025-11-26', kind: 'card', raw: 'LIDL DEMO 77 ORADEA', amountCents: -4800 },
  { date: '2025-11-27', kind: 'card', raw: 'OMV DEMO 42 ORADEA', amountCents: -15200 },

  // 2026 transactions
  { date: '2026-11-02', kind: 'card', raw: 'MARKET DEMO SRL ORADEA', amountCents: -8425 },
  { date: '2026-11-02', kind: 'card', raw: 'CAFE DEMO ORADEA', amountCents: -1250 },
  // Identical purchase on purpose: the occurrence index keeps both rows.
  { date: '2026-11-02', kind: 'card', raw: 'CAFE DEMO ORADEA', amountCents: -1250 },
  { date: '2026-11-03', kind: 'card', raw: 'PIZZA DEMO SRL', amountCents: -4200 },
  { date: '2026-11-03', kind: 'card', raw: 'OMV DEMO 42 ORADEA', amountCents: -18000 },
  { date: '2026-11-04', kind: 'card', raw: 'PROFI DEMO 101 ORADEA', amountCents: -3780 },
  { date: '2026-11-04', kind: 'card', raw: 'ELECTRICA DEMO SA BUCURESTI', amountCents: -14560 },
  { date: '2026-11-05', kind: 'card', raw: 'ALTEX DEMO ORADEA', amountCents: -9999 },
  { date: '2026-11-06', kind: 'card', raw: 'MARKET DEMO SRL ORADEA', amountCents: -5640 },
  {
    date: '2026-11-09', kind: 'transfer', raw: 'DEMO FRIEND', amountCents: 15000,
    segments: ['OPIB/1', 'Transfer in cont Raiffeisen'], bank: 'RAIFFEISEN BANK S.A.',
    iban: 'RO00DEMO0000000000000003', op: '1',
  },
  { date: '2026-11-09', kind: 'card', raw: 'RESTAURANT DEMO ORADEA', amountCents: -6850 },
  { date: '2026-11-09', kind: 'card', raw: 'BOLT DEMO SRL BUCURESTI', amountCents: -2430 },
  {
    date: '2026-11-10', kind: 'transfer', raw: 'DEMO EMPLOYER SRL', amountCents: 520000,
    segments: ['OPH/DEMO123/0001', 'SALARY'], bank: 'BANCA DEMO S.A.',
    iban: 'RO00DEMO0000000000000010', op: 'DEMO123', fiscal: 'DEMO12345',
  },
  {
    date: '2026-11-10', kind: 'transfer', raw: HOLDER, amountCents: -60000,
    segments: ['OPIB/9', 'Transfer intre conturile proprii'], bank: 'RAIFFEISEN BANK S.A.',
    iban: OTHER_IBAN, op: '9', internal: true,
  },
  { date: '2026-11-10', kind: 'card', raw: 'MARKET DEMO SRL ORADEA', amountCents: -4115 },
  { date: '2026-11-12', kind: 'card', raw: 'PayU*eMAG DEMO SRL', amountCents: -12990 },
  {
    date: '2026-11-12', kind: 'card', raw: 'PAYPAL *DEMO STREAMING', amountCents: -6000,
    extra: ['Valoare in EUR 12.00', '1 EUR = 5.0000 RON'],
  },
  { date: '2026-11-13', kind: 'card', raw: 'PROFI DEMO 101 ORADEA', amountCents: -1875 },
  // Deliberately unmatched by any built-in rule so the demo shows uncategorized rows.
  { date: '2026-11-15', kind: 'card', raw: 'SECOND HAND BOOKS DEMO SRL', amountCents: -2890 },
  {
    date: '2026-11-16', kind: 'card', raw: 'TEDi-HU DEMO Debrecen', amountCents: -4413,
    extra: ['Suma originala 2900 HUF', 'Valoare in EUR 7.99', '1 EUR = 5.5232 RON'],
  },
  { date: '2026-11-17', kind: 'card', raw: 'DEDEMAN DEMO ORADEA', amountCents: -21000 },
  {
    date: '2026-11-18', kind: 'transfer', raw: 'SAMPLE FRIEND', amountCents: 7500,
    segments: ['OPIB/2', 'Share dinner'], bank: 'RAIFFEISEN BANK S.A.',
    iban: 'RO00DEMO0000000000000004', op: '2',
  },
  { date: '2026-11-18', kind: 'card', raw: 'DM DEMO FILIALA 12 ORADEA', amountCents: -6420 },
  { date: '2026-11-19', kind: 'card', raw: 'DIGI DEMO SA', amountCents: -3900 },
  { date: '2026-11-20', kind: 'card', raw: 'BOOKSHOP DEMO SRL ORADEA', amountCents: -4500 },
  { date: '2026-11-21', kind: 'card', raw: 'PLANTSHOP DEMO SRL ORADEA', amountCents: -1560 },
  { date: '2026-11-23', kind: 'card', raw: 'MARKET DEMO SRL ORADEA', amountCents: -7335 },
  {
    date: '2026-11-24', kind: 'transfer', raw: 'SHOP REFUND DEMO', amountCents: 3550,
    segments: ['OPIB/3', 'Refund'], bank: 'RAIFFEISEN BANK S.A.',
    iban: 'RO00DEMO0000000000000005', op: '3',
  },
  { date: '2026-11-24', kind: 'card', raw: 'NETFLIX DEMO SRL', amountCents: -3200 },
  { date: '2026-11-25', kind: 'card', raw: 'CAFE DEMO ORADEA', amountCents: -1800 },
  { date: '2026-11-26', kind: 'card', raw: 'LIDL DEMO 77 ORADEA', amountCents: -5210 },
  { date: '2026-11-27', kind: 'card', raw: 'OMV DEMO 42 ORADEA', amountCents: -16500 },
];

const MEAL_TOPUP_2025 = {
  date: '10-Nov-2025', time: '09:15:36', merchant: 'Pluxee',
  amountCents: 68000, detail: 'Corporate NOPF TopUp',
};

const MEAL_TOPUP = {
  date: '10-Nov-2026', time: '09:15:36', merchant: 'Pluxee',
  amountCents: 75000, detail: 'Corporate NOPF TopUp',
};

// Newest first, matching the order of the real Pluxee report.
const MEAL_TRANSACTIONS = [
  // 2025 transactions
  { date: '27-Nov-2025', time: '18:42:10', merchant: 'MARKET DEMO', amountCents: -4900 },
  { date: '27-Nov-2025', time: '12:18:05', merchant: 'CAFE DEMO', amountCents: -1650 },
  { date: '26-Nov-2025', time: '19:05:44', merchant: 'PIZZA DEMO', amountCents: -3800 },
  { date: '26-Nov-2025', time: '08:33:21', merchant: 'MARKET DEMO', amountCents: -2500 },
  { date: '25-Nov-2025', time: '17:22:09', merchant: 'MARKET DEMO', amountCents: -3300 },
  { date: '24-Nov-2025', time: '13:10:55', merchant: 'CAFE DEMO', amountCents: -2000 },
  { date: '23-Nov-2025', time: '20:15:30', merchant: 'PIZZA DEMO', amountCents: -3500 },
  { date: '23-Nov-2025', time: '09:02:12', merchant: 'MARKET DEMO', amountCents: -1800 },
  { date: '22-Nov-2025', time: '11:46:38', merchant: 'MARKET DEMO', amountCents: -5700 },
  { date: '21-Nov-2025', time: '14:27:51', merchant: 'CAFE DEMO', amountCents: -1450 },
  { date: '20-Nov-2025', time: '18:55:07', merchant: 'MARKET DEMO', amountCents: -4100 },
  { date: '19-Nov-2025', time: '12:35:24', merchant: 'CAFE DEMO', amountCents: -2200 },
  { date: '17-Nov-2025', time: '19:40:16', merchant: 'RESTAURANT DEMO', amountCents: -4300 },
  { date: '16-Nov-2025', time: '08:50:29', merchant: 'MARKET DEMO', amountCents: -2300 },
  { date: '15-Nov-2025', time: '16:31:02', merchant: 'CAFE DEMO', amountCents: -1300 },
  { date: '14-Nov-2025', time: '12:08:47', merchant: 'MARKET DEMO', amountCents: -3600 },
  { date: '13-Nov-2025', time: '18:20:33', merchant: 'PIZZA DEMO', amountCents: -3150 },
  { date: '12-Nov-2025', time: '09:18:11', merchant: 'MARKET DEMO', amountCents: -2600 },
  { date: '11-Nov-2025', time: '17:47:25', merchant: 'CAFE DEMO', amountCents: -1800 },
  { date: '10-Nov-2025', time: '15:05:39', merchant: 'MARKET DEMO', amountCents: -3000 },
  { ...MEAL_TOPUP_2025 },
  { date: '10-Nov-2025', time: '08:05:14', merchant: 'MARKET DEMO', amountCents: -1120 },

  // 2026 transactions
  { date: '27-Nov-2026', time: '18:42:10', merchant: 'MARKET DEMO', amountCents: -5430 },
  { date: '27-Nov-2026', time: '12:18:05', merchant: 'CAFE DEMO', amountCents: -1850 },
  { date: '26-Nov-2026', time: '19:05:44', merchant: 'PIZZA DEMO', amountCents: -4200 },
  { date: '26-Nov-2026', time: '08:33:21', merchant: 'MARKET DEMO', amountCents: -2785 },
  { date: '25-Nov-2026', time: '17:22:09', merchant: 'MARKET DEMO', amountCents: -3640 },
  { date: '24-Nov-2026', time: '13:10:55', merchant: 'CAFE DEMO', amountCents: -2200 },
  { date: '23-Nov-2026', time: '20:15:30', merchant: 'PIZZA DEMO', amountCents: -3850 },
  { date: '23-Nov-2026', time: '09:02:12', merchant: 'MARKET DEMO', amountCents: -1990 },
  { date: '22-Nov-2026', time: '11:46:38', merchant: 'MARKET DEMO', amountCents: -6320 },
  { date: '21-Nov-2026', time: '14:27:51', merchant: 'CAFE DEMO', amountCents: -1600 },
  { date: '20-Nov-2026', time: '18:55:07', merchant: 'MARKET DEMO', amountCents: -4575 },
  { date: '19-Nov-2026', time: '12:35:24', merchant: 'CAFE DEMO', amountCents: -2450 },
  { date: '17-Nov-2026', time: '19:40:16', merchant: 'RESTAURANT DEMO', amountCents: -4800 },
  { date: '16-Nov-2026', time: '08:50:29', merchant: 'MARKET DEMO', amountCents: -2540 },
  { date: '15-Nov-2026', time: '16:31:02', merchant: 'CAFE DEMO', amountCents: -1450 },
  { date: '14-Nov-2026', time: '12:08:47', merchant: 'MARKET DEMO', amountCents: -3990 },
  { date: '13-Nov-2026', time: '18:20:33', merchant: 'PIZZA DEMO', amountCents: -3500 },
  { date: '12-Nov-2026', time: '09:18:11', merchant: 'MARKET DEMO', amountCents: -2860 },
  { date: '11-Nov-2026', time: '17:47:25', merchant: 'CAFE DEMO', amountCents: -2000 },
  { date: '10-Nov-2026', time: '15:05:39', merchant: 'MARKET DEMO', amountCents: -3315 },
  { ...MEAL_TOPUP },
  { date: '10-Nov-2026', time: '08:05:14', merchant: 'MARKET DEMO', amountCents: -1245 },
];

// ------------------------------------------------------------------ helpers

function pad2(n) {
  return String(n).padStart(2, '0');
}

function isoToDisplay(iso) {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function displayToIso(display) {
  const [d, m, y] = display.split('/');
  return `${y}-${m}-${d}`;
}

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatRon(cents) {
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${cents < 0 ? '-' : ''}${whole}.${frac}`;
}

// ------------------------------------------------------------------ ZIP writer

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function createZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (11 << 5) | 30;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = zlib.deflateRawSync(raw);
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localChunks.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralChunks.push(central, name);

    offset += 30 + name.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDirectory, eocd]);
}

// ------------------------------------------------------------------ bank XLSX

const XLSX_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="3">
<font><sz val="11"/><name val="Calibri"/></font>
<font><b/><sz val="11"/><name val="Calibri"/></font>
<font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font>
</fonts>
<fills count="4">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF1F4E79"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFD9D9D9"/></left><right style="thin"><color rgb="FFD9D9D9"/></right><top style="thin"><color rgb="FFD9D9D9"/></top><bottom style="thin"><color rgb="FFD9D9D9"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
<xf numFmtId="4" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function columnName(index) {
  return String.fromCharCode(65 + index);
}

function buildSheetXml() {
  const rows = [];
  const addRow = (cells) => {
    rows.push(cells || []);
    return rows.length;
  };
  const addMeta = (pairs) => addRow(pairs.map(([value, style]) => ({ value, style })));

  addMeta([['Perioada:', 1], [`de la ${PERIOD_FROM} la ${PERIOD_TO}`, 0]]);
  addMeta([['Data generare extras:', 1], ['30.11.2026', 0]]);
  addMeta([['EXEMPLU SINTETIC - nume, adrese, conturi si tranzactii fictive.', 1]]);
  addRow(null);
  addMeta([['Nume client:', 1], [HOLDER, 1]]);
  addMeta([['Adresa:', 1], ['Strada Exemplu nr. 1', 0], ['Oras Demo', 0], ['Romania', 0]]);
  addMeta([['Numar client:', 1], ['DEMO-000001', 0]]);
  addMeta([['Cod BIC Raiffeisen Bank:', 1], ['RZBRROBU', 0]]);
  addMeta([['Unitate Bancara:', 1], ['RAIFFEISEN BANK S.A.', 0], ['AGENT.DEMO', 0], ['ORAS DEMO', 0]]);
  addRow(null);
  addMeta([['Cod IBAN:', 1], [IBAN, 1], ['Tip cont:', 1], ['curent', 0], ['Valuta:', 1], ['LEI', 0]]);
  addRow(null);

  const debitTotal = BANK_TRANSACTIONS.filter((t) => t.amountCents < 0).reduce((s, t) => s - t.amountCents, 0);
  const creditTotal = BANK_TRANSACTIONS.filter((t) => t.amountCents > 0).reduce((s, t) => s + t.amountCents, 0);
  const initialCents = 100000;
  const finalCents = initialCents - debitTotal + creditTotal;

  addMeta([
    ['Sold initial', 1], ['Rulaj debitor', 1], ['Rulaj creditor', 1], ['Sold final', 1],
  ]);
  addMeta([
    [formatRon(initialCents), 0], [formatRon(debitTotal), 0], [formatRon(creditTotal), 0], [formatRon(finalCents), 0],
  ]);
  addRow(null);

  const headers = [
    'Data inregistrare', 'Data tranzactiei', 'Suma debit', 'Suma credit', 'Nr. OP',
    'Cod fiscal beneficiar', 'Ordonator final', 'Beneficiar final',
    'Nume/Denumire \n ordonator/beneficiar', 'Denumire Banca \nordonator/ beneficiar',
    'Nr. cont in/din care se \n efectueaza tranzactiile', 'Descrierea tranzactiei',
  ];
  const headerRow = addRow(headers.map((value) => ({ value, style: 2 })));

  for (const tx of BANK_TRANSACTIONS) {
    const displayDate = isoToDisplay(tx.date);
    const cells = [];
    cells[0] = { value: displayDate, style: 6 };
    cells[1] = { value: displayDate, style: 6 };
    if (tx.kind === 'card') {
      cells[2] = { value: -tx.amountCents / 100, style: 3 };
      const segments = [
        tx.raw,
        ...(tx.extra || []),
        CARD,
        `Data utilizarii cardului ${isoToDisplay(tx.date)}`,
      ];
      cells[11] = { value: segments.join('\n'), style: 4 };
    } else {
      if (tx.amountCents < 0) cells[2] = { value: -tx.amountCents / 100, style: 3 };
      else cells[3] = { value: tx.amountCents / 100, style: 3 };
      cells[4] = { value: tx.op || '', style: 6 };
      cells[5] = { value: tx.fiscal || '', style: 6 };
      cells[8] = { value: tx.raw, style: 4 };
      cells[9] = { value: tx.bank || '', style: 4 };
      cells[10] = { value: tx.iban || '', style: 4 };
      cells[11] = { value: (tx.segments || []).join('\n'), style: 4 };
    }
    addRow(cells);
  }

  const transactionsEndRow = rows.length;
  addRow(null);
  addMeta([['Total debit:', 1], [formatRon(debitTotal), 0], ['Total credit:', 1], [formatRon(creditTotal), 0]]);
  addMeta([['Sfarsit extras - document sintetic', 1]]);

  const lastRow = rows.length;
  const rowsXml = rows
    .map((cells, rowIdx) => {
      const rowNumber = rowIdx + 1;
      if (!cells || cells.length === 0) return `<row r="${rowNumber}"></row>`;
      const cellsXml = cells
        .map((cell, colIdx) => {
          if (!cell || cell.value == null || cell.value === '') return '';
          const ref = `${columnName(colIdx)}${rowNumber}`;
          const style = cell.style || 0;
          if (typeof cell.value === 'number') {
            return `<c r="${ref}" s="${style}"><v>${cell.value}</v></c>`;
          }
          return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(cell.value)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rowNumber}">${cellsXml}</row>`;
    })
    .join('\n');

  const cols = [
    [2.5, 22], [22, 15], [15, 14], [14, 14], [14, 16], [16, 18],
    [18, 16], [16, 16], [30, 26], [28, 26], [32, 32], [55, 68],
  ];
  const colsXml = cols
    .map(([width, custom], i) => `<col min="${i + 1}" max="${i + 1}" width="${width}"${custom ? ' customWidth="1"' : ''}/>`)
    .join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:L${lastRow}"/>
<sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${colsXml}</cols>
<sheetData>
${rowsXml}
</sheetData>
<autoFilter ref="A${headerRow}:L${transactionsEndRow}"/>
</worksheet>`;
}

function buildBankXlsx() {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<workbookPr date1904="false"/>
<bookViews><workbookView activeTab="0"/></bookViews>
<sheets><sheet name="Pagina 1" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>Synthetic bank statement sample</dc:title>
<dc:creator>Lion synthetic sample generator</dc:creator>
</cp:coreProperties>`;

  return createZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'docProps/core.xml', data: core },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
    { name: 'xl/styles.xml', data: XLSX_STYLES },
    { name: 'xl/worksheets/sheet1.xml', data: buildSheetXml() },
  ]);
}

// ------------------------------------------------------------------ Pluxee PDF

function pdfEscape(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function buildPdf(pagesContent) {
  const pageCount = pagesContent.length;
  const pageObjNums = [];
  for (let i = 0; i < pageCount; i++) pageObjNums.push(3 + i);
  const contentObjNums = [];
  for (let i = 0; i < pageCount; i++) contentObjNums.push(3 + pageCount + i);
  const boldFontObj = 3 + 2 * pageCount;
  const regularFontObj = boldFontObj + 1;
  const infoObj = boldFontObj + 2;

  const streams = pagesContent.map((text) => zlib.deflateSync(Buffer.from(text, 'latin1')));
  const objects = new Array(infoObj + 1);

  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageCount} >>`;
  for (let i = 0; i < pageCount; i++) {
    objects[pageObjNums[i]] =
      `<< /Type /Page /MediaBox [0 0 595 842] /Parent 2 0 R /Contents ${contentObjNums[i]} 0 R ` +
      `/Resources << /Font << /F1 ${boldFontObj} 0 R /F2 ${regularFontObj} 0 R >> >> >>`;
    objects[contentObjNums[i]] =
      `<< /Length ${streams[i].length} /Filter /FlateDecode >>\nstream\n${streams[i].toString('latin1')}\nendstream`;
  }
  objects[boldFontObj] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  objects[regularFontObj] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[infoObj] =
    '<< /Title (Synthetic Pluxee meal ticket sample) /Producer (Lion synthetic sample generator) ' +
    '/CreationDate (D:20261130120000Z) >>';

  const chunks = ['%PDF-1.4\n'];
  const offsets = [0];
  let length = chunks[0].length;
  for (let i = 1; i <= infoObj; i++) {
    offsets[i] = length;
    const part = `${i} 0 obj\n${objects[i]}\nendobj\n`;
    chunks.push(part);
    length += part.length;
  }
  const xrefOffset = length;
  let xref = `xref\n0 ${infoObj + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= infoObj; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${infoObj + 1} /Root 1 0 R /Info ${infoObj} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(xref);
  return Buffer.from(chunks.join(''), 'latin1');
}

function buildMealPage(pageIndex, transactions, isFirstPage) {
  const ops = [];
  const rect = (x, y, w, h, rgb) => {
    ops.push(`q ${rgb} rg ${x} ${y} ${w} ${h} re f Q`);
  };
  const text = (x, y, value, font = 'F2', size = 9) => {
    ops.push(`BT /${font} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${pdfEscape(value)}) Tj ET`);
  };

  let y;
  if (isFirstPage) {
    rect(40, 762, 515, 46, '0.12 0.31 0.47');
    text(54, 786, 'Lista tranzactii - exemplu sintetic', 'F1', 16);
    text(54, 768, 'Toate datele sunt fictive', 'F2', 9);
    text(50, 738, `Titular card: ${HOLDER}`, 'F2', 10);
    text(50, 722, 'Numar card: ROU00000000000000000000 (fictiv)', 'F2', 10);
    text(50, 706, 'Perioada: 10.11.2026 - 27.11.2026', 'F2', 10);
    y = 676;
  } else {
    text(50, 796, `Lista tranzactii - pagina ${pageIndex + 1}`, 'F1', 13);
    y = 768;
  }

  rect(50, y - 4, 495, 18, '0.94 0.94 0.94');
  text(59, y, 'Data', 'F1', 9);
  text(202, y, 'Detalii tranzactie', 'F1', 9);
  text(475, y, 'Suma', 'F1', 9);
  y -= 24;

  for (const tx of transactions) {
    const amountText = `${Math.abs(tx.amountCents) / 100 >= 1 ? '' : ''}${formatRon(tx.amountCents)} RON`;
    const amountX = 522 - amountText.length * 4.6;
    text(59, y, `${tx.date} ${tx.time}`, 'F2', 9);
    text(202, y, tx.merchant, 'F2', 9);
    text(amountX, y, amountText, 'F2', 9);
    if (tx.detail) {
      y -= 12;
      text(202, y, tx.detail, 'F2', 8.5);
      y -= 10;
    } else {
      y -= 22;
    }
  }
  return ops.join('\n');
}

function buildMealPdf() {
  const page1 = MEAL_TRANSACTIONS.slice(0, 16);
  const page2 = MEAL_TRANSACTIONS.slice(16);
  return buildPdf([
    buildMealPage(0, page1, true),
    buildMealPage(1, page2, false),
  ]);
}

// ------------------------------------------------------------------ main

function main() {
  fs.mkdirSync(SAMPLES_DIR, { recursive: true });
  const xlsxPath = path.join(SAMPLES_DIR, 'bank-statement.xlsx');
  const pdfPath = path.join(SAMPLES_DIR, 'pluxee-meal-tickets.pdf');
  fs.writeFileSync(xlsxPath, buildBankXlsx());
  fs.writeFileSync(pdfPath, buildMealPdf());

  console.log(`Wrote ${path.relative(process.cwd(), xlsxPath)} (${BANK_TRANSACTIONS.length} synthetic transactions)`);
  console.log(`Wrote ${path.relative(process.cwd(), pdfPath)} (${MEAL_TRANSACTIONS.length} synthetic transactions)`);
}

if (require.main === module) main();

module.exports = {
  BANK_TRANSACTIONS,
  MEAL_TRANSACTIONS,
  buildBankXlsx,
  buildMealPdf,
  displayToIso,
};
