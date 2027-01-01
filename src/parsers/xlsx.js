'use strict';

// Minimal XLSX reader: returns the cell values of every worksheet as string grids.
// Only what is needed for statements: inline strings, shared strings, numbers,
// sparse cells and the workbook/relationship files.

const { readZip } = require('./zip');

function decodeXml(value) {
  if (value == null) return '';
  return String(value).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, entity) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X'
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : whole;
    }
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
    return Object.prototype.hasOwnProperty.call(named, entity) ? named[entity] : whole;
  });
}

function stripTags(xml) {
  return decodeXml(String(xml).replace(/<[^>]*>/g, ''));
}

function collectTextRuns(xml) {
  // Concatenate every <t> element (handles rich text runs inside <si> / <is>)
  let out = '';
  const re = /<(?:[\w.-]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?t>/g;
  let m;
  while ((m = re.exec(xml))) out += decodeXml(m[1]);
  return out;
}

function columnIndexFromRef(ref) {
  const letters = String(ref || '').match(/^[A-Za-z]+/);
  if (!letters) return -1;
  let index = 0;
  for (const ch of letters[0].toUpperCase()) {
    index = index * 26 + (ch.charCodeAt(0) - 64);
  }
  return index - 1;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  const re = /<(?:[\w.-]+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?si>|<(?:[\w.-]+:)?si(?:\s[^>]*)?\/>/g;
  let m;
  while ((m = re.exec(xml))) {
    strings.push(m[1] ? collectTextRuns(m[1]) : '');
  }
  return strings;
}

function parseSheet(xml, sharedStrings) {
  const rows = [];
  const rowRe = /<(?:[\w.-]+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?row>)/g;
  let rowMatch;
  let implicitRow = 0;
  while ((rowMatch = rowRe.exec(xml))) {
    const attrs = rowMatch[1] || '';
    const rMatch = attrs.match(/\br\s*=\s*["'](\d+)["']/);
    const rowNumber = rMatch ? Number(rMatch[1]) : implicitRow + 1;
    implicitRow = rowNumber;
    const rowContent = rowMatch[2] || '';
    const cells = [];
    if (rowContent) {
      const cellRe = /<(?:[\w.-]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?c>)/g;
      let cellMatch;
      let implicitCol = 0;
      while ((cellMatch = cellRe.exec(rowContent))) {
        const cAttrs = cellMatch[1] || '';
        const cBody = cellMatch[2] || '';
        const refMatch = cAttrs.match(/\br\s*=\s*["']([A-Za-z]+\d+)["']/);
        const col = refMatch ? columnIndexFromRef(refMatch[1]) : implicitCol;
        implicitCol = col + 1;
        if (col < 0) continue;
        const typeMatch = cAttrs.match(/\bt\s*=\s*["']([^"']+)["']/);
        const type = typeMatch ? typeMatch[1] : '';
        let value = '';
        if (type === 'inlineStr') {
          const isMatch = cBody.match(/<(?:[\w.-]+:)?is\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?is>/);
          value = collectTextRuns(isMatch ? isMatch[1] : cBody);
        } else {
          const vMatch = cBody.match(/<(?:[\w.-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?v>/);
          const raw = vMatch ? decodeXml(vMatch[1]) : '';
          if (type === 's') {
            const idx = Number(raw);
            value = Number.isInteger(idx) && sharedStrings[idx] != null ? sharedStrings[idx] : '';
          } else {
            value = raw;
          }
        }
        cells[col] = value;
      }
    }
    if (!rows[rowNumber - 1]) rows[rowNumber - 1] = [];
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] !== undefined) rows[rowNumber - 1][i] = cells[i];
    }
  }
  // Make every row dense
  for (let r = 0; r < rows.length; r++) {
    if (!rows[r]) {
      rows[r] = [];
      continue;
    }
    for (let c = 0; c < rows[r].length; c++) {
      if (rows[r][c] == null) rows[r][c] = '';
    }
  }
  return rows;
}

function resolveTarget(target) {
  let t = String(target || '').replace(/\\/g, '/');
  if (t.startsWith('/')) return t.slice(1);
  if (t.startsWith('xl/')) return t;
  const parts = ('xl/' + t).split('/');
  const out = [];
  for (const part of parts) {
    if (part === '..') out.pop();
    else if (part && part !== '.') out.push(part);
  }
  return out.join('/');
}

function parseRelationships(xml) {
  const map = new Map();
  if (!xml) return map;
  const re = /<(?:[\w.-]+:)?Relationship\b([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const id = (attrs.match(/\bId\s*=\s*["']([^"']+)["']/) || [])[1];
    const target = (attrs.match(/\bTarget\s*=\s*["']([^"']+)["']/) || [])[1];
    if (id && target) map.set(id, target);
  }
  return map;
}

function readXlsx(buffer) {
  const files = readZip(buffer);
  const getText = (name) => (files.has(name) ? files.get(name).toString('utf8') : '');

  const sharedStrings = parseSharedStrings(getText('xl/sharedStrings.xml'));
  const workbookXml = getText('xl/workbook.xml');
  if (!workbookXml) throw new Error('Not a valid XLSX workbook (missing xl/workbook.xml).');
  const rels = parseRelationships(getText('xl/_rels/workbook.xml.rels'));

  const sheets = [];
  const sheetRe = /<(?:[\w.-]+:)?sheet\b([^>]*?)\/?>/g;
  let m;
  let fallbackIndex = 0;
  while ((m = sheetRe.exec(workbookXml))) {
    const attrs = m[1];
    const name = decodeXml((attrs.match(/\bname\s*=\s*["']([^"']*)["']/) || [])[1] || `Sheet ${sheets.length + 1}`);
    const relId = (attrs.match(/\b[\w.-]+:id\s*=\s*["']([^"']+)["']/) || [])[1];
    fallbackIndex++;
    let target = relId && rels.has(relId) ? resolveTarget(rels.get(relId)) : '';
    if (!target || !files.has(target)) {
      // Try the conventional location, then the n-th worksheet file
      const candidates = [`xl/worksheets/sheet${fallbackIndex}.xml`, ...files.keys()].filter((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k));
      target = candidates.find((k) => files.has(k)) || '';
    }
    if (!target || !files.has(target)) continue;
    const rows = parseSheet(files.get(target).toString('utf8'), sharedStrings);
    sheets.push({ name, rows });
  }

  if (sheets.length === 0) {
    // Last resort: any worksheet XML present in the archive
    for (const [name, data] of files) {
      if (/^xl\/worksheets\/[^/]+\.xml$/.test(name)) {
        sheets.push({ name, rows: parseSheet(data.toString('utf8'), sharedStrings) });
      }
    }
  }
  if (sheets.length === 0) throw new Error('The XLSX file does not contain any readable sheets.');
  return { sheets };
}

module.exports = { readXlsx, decodeXml };
