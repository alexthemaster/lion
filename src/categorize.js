'use strict';

// Text normalisation, merchant canonicalisation and rule matching.

const STOP_WORDS = new Set([
  // Legal forms and generic company words
  'SRL', 'SA', 'SC', 'SCS', 'SNC', 'II', 'PFA', 'IF', 'LTD', 'LIMITED', 'GMBH', 'KFT',
  'BT', 'ZRT', 'NYRT', 'CORP', 'INC', 'CO', 'COMPANY', 'GROUP', 'HOLDING', 'TRADING',
  'ENTERPRISE', 'ENTERPRISES', 'INTERNATIONAL', 'SOLUTIONS', 'SERVICES', 'SERVICE',
  'SERVICII', 'FILIALA', 'SUCURSALA', 'AGENTIA', 'PUNCT', 'LUCRU', 'ROMANIA', 'RO',
  'HU', 'HUNGARY', 'EU', 'CA', 'NR', 'NO', 'THE', 'AND', 'OF', 'DE', 'LA', 'CU',
  'PENTRU', 'SI', 'DIN', 'IN',
  // Cities / towns that commonly trail merchant strings
  'ORADEA', 'BUCURESTI', 'CLUJ', 'NAPOCA', 'TIMISOARA', 'BRASOV', 'IASI', 'CONSTANTA',
  'CRAIOVA', 'GALATI', 'PLOIESTI', 'PITESTI', 'ARAD', 'SATU', 'BAIA', 'MARE',
  'MARGHITA', 'DEBRECEN', 'BUDAPEST', 'ABRAM', 'BEIUS', 'SALONTA', 'ALBA', 'IULIA',
  'SIBIU', 'MURES', 'TARGU', 'SUCEAVA', 'BACAU', 'BRAILA', 'BOTOSANI', 'PIATRA',
  'NEAMT', 'RAMNICU', 'VALCEA', 'DROBETA', 'JIU', 'DEVA', 'HUNEDOARA', 'ZALAU',
  'BISTRITA', 'FOCSANI', 'BUZAU', 'TULCEA', 'CALARASI', 'GIURGIU', 'SLOBOZIA',
  'ALEXANDRIA', 'RESITA', 'CARANSEBES', 'LUGOJ', 'MEDIAS', 'SIGHISOARA', 'MIERCUREA',
  'CIUC', 'ODORHEIU', 'SECUIESC', 'SFANTU', 'GHEORGHE', 'COVASNA', 'TURDA', 'CAMPIA',
  'TURZII', 'SIGHETU', 'MARMATIEI', 'DORNEI', 'CAMPULUNG', 'CURTEA', 'ARGES', 'SEBES',
  'BLAJ', 'AIUD', 'OCNA', 'SANTANDREI', 'NAGYVARAD', 'BIHARKERESZTES', 'BERETTYOUJFALU',
]);

/** Uppercase, strip diacritics and turn every non-alphanumeric run into a single space. */
function normalizeForMatch(input) {
  return String(input == null ? '' : input)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

/**
 * Turn a raw merchant / counterparty string into a compact, human-friendly
 * canonical name used for grouping and rules (e.g. "PROFI 3221 C1 ORADEA" -> "PROFI").
 */
function canonicalMerchant(raw) {
  let s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!s) return 'UNKNOWN';

  // Payment processor prefixes such as "PayU*eMAG.ro", "SIMPLEP*NETBERLET.MINI", "mpy*ruvix"
  const star = s.match(/^([A-Za-z0-9 ._-]+?)\s*\*\s*(.+)$/);
  if (star) {
    const prefix = normalizeForMatch(star[1]);
    if (prefix === 'PAYPAL' || prefix === 'PP') return 'PAYPAL';
    s = star[2];
  }

  const tokens = normalizeForMatch(s).split(' ').filter(Boolean);
  if (tokens.length === 0) return 'UNKNOWN';

  const kept = [];
  for (const token of tokens) {
    if (/\d/.test(token)) break; // store numbers, dates, order references
    if (token.length === 1) break; // leftovers from "S.R.L." style suffixes
    if (STOP_WORDS.has(token)) break; // cities, legal forms, filler words
    kept.push(token);
    if (kept.length >= 4) break;
  }

  if (kept.length > 0) return kept.join(' ');
  const fallback = tokens.find((t) => !/\d/.test(t) && !STOP_WORDS.has(t)) || tokens[0];
  return fallback;
}

/**
 * Pick a category for a transaction from an ordered list of rules.
 * Rules must already be sorted by precedence (priority ASC, pattern length DESC, id ASC).
 * Returns a category id or null. Positive amounts without a matching rule fall back to
 * the "Other Income" category when provided.
 */
function pickCategoryId(rules, merchant, description, amountCents, fallbackIncomeId) {
  const haystack = ' ' + normalizeForMatch(`${merchant || ''} ${description || ''}`) + ' ';
  for (const rule of rules) {
    const keyword = normalizeForMatch(rule.pattern);
    if (!keyword) continue;
    if (haystack.includes(' ' + keyword + ' ')) {
      return rule.category_id;
    }
  }
  if (amountCents > 0 && fallbackIncomeId != null) return fallbackIncomeId;
  return null;
}

/** Split a comma/newline separated keyword string into a clean, de-duplicated list. */
function parseKeywords(input) {
  const parts = Array.isArray(input) ? input : String(input == null ? '' : input).split(/[,\n]/);
  const seen = new Set();
  const out = [];
  for (const part of parts) {
    const cleaned = String(part).replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    const norm = normalizeForMatch(cleaned);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(cleaned.slice(0, 60));
  }
  return out;
}

module.exports = {
  normalizeForMatch,
  canonicalMerchant,
  pickCategoryId,
  parseKeywords,
  STOP_WORDS,
};
