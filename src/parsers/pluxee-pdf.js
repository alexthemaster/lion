'use strict';

// Parser for the Pluxee meal-ticket transaction report ("Lista tranzactii").
// Rows look like:
//   29-Nov-2026 13:09:33   PROFI        -20.54 RON
//   10-Nov-2026 09:36:22   Pluxee       990.00 RON
//                          Corporate NOPF TopUp

const { extractPdfPages } = require('./pdf');
const { canonicalMerchant, normalizeForMatch } = require('../categorize');
const { parseAmountToCents, parseDateToIso, cleanText } = require('./util');

const TX_RE = /^(\d{1,2})[\s-]+([A-Za-zÀ-ÿ]{3,12})[\s-]+(\d{4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?\s+(.+?)\s+(-?\d[\d.,]*)\s*([A-Z]{3})?$/;
const HEADER_WORDS = ['DETALII TRANZACTIE', 'DETALII TRANZACȚIE', 'DATA', 'SUMA', 'LISTA TRANZACTII', 'PAGINA'];

function looksLikeHeader(text) {
  const norm = normalizeForMatch(text);
  if (!norm) return true;
  if (HEADER_WORDS.some((w) => norm === normalizeForMatch(w))) return true;
  return HEADER_WORDS.some((w) => norm.startsWith(normalizeForMatch(w) + ' ')) && norm.length < 60;
}

function parsePluxeePdf(buffer) {
  const pages = extractPdfPages(buffer);
  const transactions = [];
  let current = null;

  for (const page of pages) {
    for (const row of page.rows) {
      const text = cleanText(row.text);
      if (!text) continue;

      const match = text.match(TX_RE);
      if (match) {
        const date = parseDateToIso(`${match[1]}-${match[2]}-${match[3]}`);
        const amountCents = parseAmountToCents(match[5]);
        if (date && amountCents != null && Math.abs(amountCents) > 0) {
          current = {
            date,
            merchantRaw: cleanText(match[4]),
            amountCents,
            details: [],
          };
          transactions.push(current);
          continue;
        }
      }

      // Detail lines ("Corporate NOPF TopUp") sit in the description column of the
      // preceding transaction. Ignore page headers and left-column text.
      if (current) {
        const first = row.items[0];
        const startsInDetailColumn = first && first.x > 100;
        const hasDatePrefix = /^\d{1,2}[\s-]+[A-Za-zÀ-ÿ]{3,}/.test(text);
        if (startsInDetailColumn && !hasDatePrefix && !looksLikeHeader(text)) {
          current.details.push(text);
        }
      }
    }
  }

  if (transactions.length === 0) {
    throw new Error(
      'No transactions were found in this PDF. Upload the transaction list exported from the Pluxee app ("Lista tranzactii").'
    );
  }

  return {
    source: 'pluxee',
    formatLabel: 'Pluxee meal tickets (PDF)',
    transactions: transactions.map((tx) => {
      const description = cleanText(tx.details.join(' '));
      return {
        source: 'pluxee',
        date: tx.date,
        merchant: canonicalMerchant(tx.merchantRaw),
        description,
        amountCents: tx.amountCents,
        excluded: 0,
      };
    }),
  };
}

module.exports = { parsePluxeePdf, TX_RE };
