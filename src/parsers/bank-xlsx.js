'use strict';

// Parser for Raiffeisen Bank account statements exported as .xlsx
// ("Extras de cont"). The header row and columns are located by name, so
// column order and surrounding metadata rows can vary between exports.

const { readXlsx } = require('./xlsx');
const { canonicalMerchant, normalizeForMatch } = require('../categorize');
const { parseDateToIso, parseAmountToCents, cleanText, splitSegments } = require('./util');

function mapHeaderRow(row) {
  if (!row || row.length === 0) return null;
  const map = {};
  for (let i = 0; i < row.length; i++) {
    const h = normalizeForMatch(row[i]).toLowerCase();
    if (!h) continue;
    if (map.posted == null && h.includes('data inregistrare')) map.posted = i;
    else if (map.date == null && h.includes('data tranzactiei')) map.date = i;
    else if (map.debit == null && h.includes('suma debit')) map.debit = i;
    else if (map.credit == null && h.includes('suma credit')) map.credit = i;
    else if (map.description == null && h.includes('descrierea tranzactiei')) map.description = i;
    else if (map.counterparty == null && h.includes('nume') && h.includes('ordonator')) map.counterparty = i;
    else if (map.bank == null && h.includes('denumire banca')) map.bank = i;
    else if (map.iban == null && h.includes('nr. cont')) map.iban = i;
  }
  const hasDate = map.date != null || map.posted != null;
  const hasAmounts = map.debit != null || map.credit != null;
  if (hasDate && hasAmounts && map.description != null) return map;
  return null;
}

function findHeader(rows) {
  for (let r = 0; r < rows.length; r++) {
    const map = mapHeaderRow(rows[r]);
    if (map) return { rowIndex: r, map };
  }
  return null;
}

function extractMeta(rows, headerIndex) {
  const meta = {};
  for (let r = 0; r < headerIndex && r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c++) {
      const label = normalizeForMatch(row[c]).toLowerCase();
      if (!label) continue;
      const nextValue = () => {
        for (let k = c + 1; k < row.length; k++) {
          const value = cleanText(row[k]);
          if (value) return value;
        }
        return '';
      };
      if (!meta.holder && label.startsWith('nume client')) meta.holder = nextValue();
      else if (!meta.iban && label.startsWith('cod iban')) meta.iban = nextValue();
      else if (!meta.period && label.startsWith('perioada')) meta.period = nextValue();
      else if (!meta.bank && label.startsWith('unitate bancara')) meta.bank = nextValue();
    }
  }
  return meta;
}

/**
 * Clean the raw multi-line description.
 * - Card payments: the first segment is the raw merchant string; keep only
 *   useful extra notes (foreign-amount details), dropping card-number/date boilerplate.
 * - Transfers: the counterparty is the merchant; keep the payment note and
 *   drop bank reference codes.
 */
function buildDescription(segments, isTransfer) {
  let notes;
  if (isTransfer) {
    notes = segments.filter(
      (s) => !/^OP[A-Z]*\//i.test(s) && !/^[A-Z0-9]{8,}$/.test(s)
    );
  } else {
    notes = segments
      .slice(1)
      .filter((s) => !/^Card nr\./i.test(s) && !/^Data utilizarii\b/i.test(s));
  }
  return cleanText(notes.join(' · '));
}

function parseBankSheet(rows) {
  const header = findHeader(rows);
  if (!header) return null;
  const { rowIndex, map } = header;
  const meta = extractMeta(rows, rowIndex);
  const transactions = [];

  for (let r = rowIndex + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.length === 0) continue;

    const rawDate = cleanText(row[map.date]) || cleanText(row[map.posted]);
    const date = parseDateToIso(rawDate);
    if (!date) continue; // footer / notes / blank rows

    const debit = map.debit != null ? parseAmountToCents(row[map.debit]) : null;
    const credit = map.credit != null ? parseAmountToCents(row[map.credit]) : null;
    if (debit == null && credit == null) continue;

    const deltaCents = Math.abs(credit || 0) - Math.abs(debit || 0);
    if (deltaCents === 0) continue;

    const segments = splitSegments(row[map.description]);
    const counterparty = map.counterparty != null ? cleanText(row[map.counterparty]) : '';
    const isTransfer = counterparty.length > 0;
    const rawMerchant = isTransfer ? counterparty : (segments[0] || 'Unknown');
    const description = buildDescription(segments, isTransfer);
    const normalizedFull = normalizeForMatch(segments.join(' '));
    const excluded = /TRANSFER INTRE CONTURILE PROPRII/.test(normalizedFull) ? 1 : 0;

    transactions.push({
      source: 'bank',
      date,
      merchant: canonicalMerchant(rawMerchant),
      description,
      amountCents: deltaCents,
      excluded,
    });
  }

  return {
    source: 'bank',
    formatLabel: meta.bank ? `${meta.bank} statement` : 'Raiffeisen bank statement',
    meta,
    transactions,
  };
}

function parseBankXlsx(buffer) {
  const workbook = readXlsx(buffer);
  let headerFound = false;
  for (const sheet of workbook.sheets) {
    const parsed = parseBankSheet(sheet.rows);
    if (!parsed) continue;
    headerFound = true;
    if (parsed.transactions.length > 0) return parsed;
  }
  if (headerFound) {
    throw new Error('No transactions were found in this bank statement.');
  }
  throw new Error(
    'Unsupported XLSX file: could not find a bank statement table. Expected a Raiffeisen "Extras de cont" with columns such as "Data tranzactiei", "Suma debit", "Suma credit" and "Descrierea tranzactiei".'
  );
}

module.exports = { parseBankXlsx, parseBankSheet };
