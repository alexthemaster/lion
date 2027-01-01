'use strict';

// Shared helpers for the file parsers (dates, amounts, text cleanup).

const { normalizeForMatch } = require('../categorize');

const MONTH_KEYS = {
  jan: 1, ian: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5, mai: 5,
  jun: 6, iun: 6,
  jul: 7, iul: 7,
  aug: 8,
  sep: 9, sept: 9,
  oct: 10,
  nov: 11, noi: 11,
  dec: 12,
};

function monthFromName(name) {
  const n = normalizeForMatch(name).toLowerCase();
  if (!n) return null;
  if (n.startsWith('sept')) return 9;
  return MONTH_KEYS[n.slice(0, 3)] || null;
}

function isoFromParts(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normalizeYear(y) {
  const n = Number(y);
  if (n >= 100) return n;
  return n >= 70 ? 1900 + n : 2000 + n;
}

/**
 * Parse the date formats found in bank statements and exports into YYYY-MM-DD.
 * Supports DD/MM/YYYY, DD.MM.YYYY, YYYY-MM-DD, "29-Nov-2026", "29 Nov 2026"
 * and Excel serial numbers.
 */
function parseDateToIso(value) {
  if (value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Excel serial date (1900 date system)
    if (value >= 20000 && value <= 80000) {
      const ms = Math.round(value) * 86400000;
      const dt = new Date(Date.UTC(1899, 11, 30) + ms);
      return isoFromParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    }
    return null;
  }

  let s = String(value).replace(/\u00a0/g, ' ').trim();
  if (!s) return null;

  // Drop a trailing time component ("29-Nov-2026 13:09:33", "2026-11-29T13:09:33")
  s = s.replace(/[T\s]+\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/, '').trim();

  // Pure Excel serial number
  if (/^\d{5}(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (n >= 20000 && n <= 80000) return parseDateToIso(n);
    return null;
  }

  // YYYY-MM-DD (also YYYY/MM/DD)
  let m = s.match(/^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})$/);
  if (m) return isoFromParts(m[1], m[2], m[3]);

  // DD/MM/YYYY, DD.MM.YYYY, DD-MM-YYYY (also tolerate MM/DD/YYYY when unambiguous)
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})(?:\s.*)?$/);
  if (m) {
    let a = Number(m[1]);
    let b = Number(m[2]);
    const year = normalizeYear(m[3]);
    let day = a;
    let month = b;
    if (a <= 12 && b > 12) {
      month = a;
      day = b;
    }
    return isoFromParts(year, month, day);
  }

  // 29-Nov-2026 / 29 Nov 2026
  m = s.match(/^(\d{1,2})[\s\-.]*([A-Za-zÀ-ÿ]{3,12})[\s\-,.]*(\d{4})$/);
  if (m) {
    const month = monthFromName(m[2]);
    if (month) return isoFromParts(m[3], month, m[1]);
  }

  return null;
}

/**
 * Parse a money value into integer cents. Handles "1.234,56", "1,234.56",
 * "-20.54 RON", "66.78", numbers, and accounting parentheses.
 */
function parseAmountToCents(input) {
  if (input == null) return null;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    return Math.round(input * 100);
  }

  let s = String(input).replace(/[\s\u00a0]/g, '').trim();
  if (!s) return null;

  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }

  s = s.replace(/[A-Za-z€$£]/g, ''); // strip currency names / symbols
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  s = s.replace(/[^\d.,]/g, '');
  if (!s) return null;

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let normalized;

  if (lastComma !== -1 && lastDot !== -1) {
    // Whichever separator comes last is the decimal separator
    normalized = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma !== -1) {
    const decimals = s.length - lastComma - 1;
    normalized = decimals <= 2 ? s.replace(',', '.') : s.replace(/,/g, '');
  } else if (lastDot !== -1) {
    const parts = s.split('.');
    if (parts.length > 2) {
      const decimals = parts.pop();
      normalized = parts.join('') + '.' + decimals;
    } else {
      normalized = s;
    }
  } else {
    normalized = s;
  }

  const value = Number(normalized);
  if (!Number.isFinite(value)) return null;
  return Math.round((negative ? -1 : 1) * value * 100);
}

/** Collapse whitespace into single spaces and trim. */
function cleanText(value) {
  if (value == null) return '';
  return String(value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Split a bank description cell into trimmed non-empty segments. */
function splitSegments(raw) {
  if (raw == null) return [];
  return String(raw)
    .split(/\r?\n|\|/)
    .map((part) => part.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

module.exports = {
  parseDateToIso,
  parseAmountToCents,
  cleanText,
  splitSegments,
  monthFromName,
};
