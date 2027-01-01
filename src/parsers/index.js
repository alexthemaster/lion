'use strict';

const path = require('node:path');
const { parseBankXlsx } = require('./bank-xlsx');
const { parsePluxeePdf } = require('./pluxee-pdf');

function startsWithBytes(buffer, bytes) {
  if (!buffer || buffer.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (buffer[i] !== bytes[i]) return false;
  }
  return true;
}

/**
 * Detect the file type and parse it into a normalized transaction list.
 * Returns { source, formatLabel, transactions, meta? }.
 */
function parseFile(filename, buffer) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  if (!buffer || buffer.length === 0) {
    throw new Error('The file is empty.');
  }

  const looksZip = startsWithBytes(buffer, [0x50, 0x4b]); // PK
  const looksPdf = buffer.subarray(0, 5).toString('latin1') === '%PDF-';

  if (ext === '.xlsx' || ext === '.xlsm' || looksZip) {
    return parseBankXlsx(buffer);
  }
  if (ext === '.pdf' || looksPdf) {
    return parsePluxeePdf(buffer);
  }
  throw new Error(
    'Unsupported file type. Upload a Raiffeisen bank statement (.xlsx) or a Pluxee meal-ticket list (.pdf).'
  );
}

module.exports = { parseFile };
