'use strict';

// Small dependency-free PDF text extractor.
// It reads classic (non-object-stream) PDFs with FlateDecode content streams,
// replays the text operators (BT/ET, Tm, Td, T*, Tj, TJ, ', ") and groups the
// positioned text pieces into visual rows. That is enough for app-generated
// reports such as the Pluxee transaction list.

const zlib = require('node:zlib');

const CP1252 = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡',
  0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘',
  0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜',
  0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};

function decodePdfBytes(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    out += code >= 0x80 && code <= 0x9f && CP1252[code] ? CP1252[code] : s[i];
  }
  return out;
}

function parseObjects(s) {
  const objects = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const num = Number(m[1]);
    const bodyStart = re.lastIndex;
    let streamPos = s.indexOf('stream', bodyStart);
    let endObj = s.indexOf('endobj', bodyStart);
    if (endObj === -1) endObj = s.length;
    let dictEnd = endObj;
    let rawStream = null;

    if (streamPos !== -1 && streamPos < endObj) {
      const before = s[streamPos - 1] || '';
      const after = s[streamPos + 6] || '';
      if (!/[A-Za-z0-9]/.test(before) && (after === '\r' || after === '\n')) {
        let dataStart = streamPos + 6;
        if (s[dataStart] === '\r' && s[dataStart + 1] === '\n') dataStart += 2;
        else dataStart += 1;

        const dictText = s.slice(bodyStart, streamPos);
        const endStreamPos = s.indexOf('endstream', dataStart);
        let dataEnd = endStreamPos === -1 ? -1 : endStreamPos;
        const lenMatch = dictText.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
        if (lenMatch) {
          const declaredEnd = dataStart + Number(lenMatch[1]);
          if (declaredEnd <= s.length && /^\s*endstream/.test(s.slice(declaredEnd, declaredEnd + 24))) {
            dataEnd = declaredEnd;
          }
        }
        if (dataEnd !== -1 && dataEnd >= dataStart) {
          while (dataEnd > dataStart && (s[dataEnd - 1] === '\n' || s[dataEnd - 1] === '\r')) dataEnd--;
          rawStream = Buffer.from(s.slice(dataStart, dataEnd), 'latin1');
          const afterStream = s.indexOf('endstream', dataEnd);
          endObj = afterStream === -1 ? s.indexOf('endobj', dataEnd) : s.indexOf('endobj', afterStream + 9);
          if (endObj === -1) endObj = s.length;
          dictEnd = streamPos;
        }
      }
    }

    objects.set(num, { num, dict: s.slice(bodyStart, dictEnd), rawStream });
    re.lastIndex = Math.min(s.length, endObj + 6);
    if (re.lastIndex <= m.index) re.lastIndex = m.index + m[0].length;
  }
  return objects;
}

function decodeStream(obj) {
  if (!obj || !obj.rawStream) return null;
  if (/\/Filter\s*(?:\[\s*)?\/FlateDecode\b/.test(obj.dict)) {
    try {
      return zlib.inflateSync(obj.rawStream).toString('latin1');
    } catch (err) {
      try {
        return zlib.inflateRawSync(obj.rawStream).toString('latin1');
      } catch (err2) {
        return null;
      }
    }
  }
  if (/\/Filter\b/.test(obj.dict)) return null;
  return obj.rawStream.toString('latin1');
}

function getPages(objects) {
  const pages = [];
  const visited = new Set();
  let rootRef = null;

  for (const obj of objects.values()) {
    if (/\/Type\s*\/Catalog\b/.test(obj.dict)) {
      const m = obj.dict.match(/\/Pages\s+(\d+)\s+\d+\s+R/);
      if (m) rootRef = Number(m[1]);
      break;
    }
  }

  const walk = (ref) => {
    if (visited.has(ref)) return;
    visited.add(ref);
    const obj = objects.get(ref);
    if (!obj) return;
    if (/\/Type\s*\/Pages\b/.test(obj.dict)) {
      const kids = obj.dict.match(/\/Kids\s*\[([\s\S]*?)\]/);
      if (kids) {
        for (const km of kids[1].matchAll(/(\d+)\s+\d+\s+R/g)) walk(Number(km[1]));
      }
    } else if (/\/Type\s*\/Page\b/.test(obj.dict)) {
      pages.push(obj);
    }
  };

  if (rootRef != null) walk(rootRef);
  if (pages.length === 0) {
    const sorted = [...objects.values()].sort((a, b) => a.num - b.num);
    for (const obj of sorted) {
      if (/\/Type\s*\/Page\b/.test(obj.dict) && !/\/Type\s*\/Pages\b/.test(obj.dict)) pages.push(obj);
    }
  }
  return pages;
}

function pageContent(page, objects) {
  const refs = [];
  const single = page.dict.match(/\/Contents\s+(\d+)\s+\d+\s+R/);
  if (single) {
    refs.push(Number(single[1]));
  } else {
    const array = page.dict.match(/\/Contents\s*\[([\s\S]*?)\]/);
    if (array) {
      for (const m of array[1].matchAll(/(\d+)\s+\d+\s+R/g)) refs.push(Number(m[1]));
    }
  }
  return refs
    .map((ref) => decodeStream(objects.get(ref)))
    .filter((content) => content != null && content !== '')
    .join('\n');
}

function tokenize(content) {
  const tokens = [];
  const n = content.length;
  let i = 0;

  while (i < n) {
    const ch = content[i];

    if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t' || ch === '\f' || ch === '\0') {
      i++;
      continue;
    }
    if (ch === '%') {
      while (i < n && content[i] !== '\n' && content[i] !== '\r') i++;
      continue;
    }
    if (ch === '(') {
      let depth = 1;
      let out = '';
      i++;
      while (i < n && depth > 0) {
        let c = content[i++];
        if (c === '\\') {
          const e = content[i++];
          if (e === undefined) break;
          if (e === 'n') out += '\n';
          else if (e === 'r') out += '\r';
          else if (e === 't') out += '\t';
          else if (e === 'b') out += '\b';
          else if (e === 'f') out += '\f';
          else if (e === '\r') {
            if (content[i] === '\n') i++;
          } else if (e === '\n') {
            // line continuation
          } else if (e >= '0' && e <= '7') {
            let oct = e;
            while (oct.length < 3 && content[i] >= '0' && content[i] <= '7') oct += content[i++];
            out += String.fromCharCode(parseInt(oct, 8));
          } else {
            out += e;
          }
        } else if (c === '(') {
          depth++;
          out += c;
        } else if (c === ')') {
          depth--;
          if (depth > 0) out += c;
        } else {
          out += c;
        }
      }
      tokens.push({ type: 'string', value: out });
      continue;
    }
    if (ch === '<') {
      if (content[i + 1] === '<') {
        tokens.push({ type: 'op', value: '<<' });
        i += 2;
        continue;
      }
      const end = content.indexOf('>', i + 1);
      if (end === -1) break;
      const hex = content.slice(i + 1, end).replace(/\s+/g, '');
      let out = '';
      for (let k = 0; k < hex.length; k += 2) {
        const byte = parseInt(hex.slice(k, k + 2).padEnd(2, '0'), 16);
        if (Number.isFinite(byte)) out += String.fromCharCode(byte);
      }
      tokens.push({ type: 'string', value: out });
      i = end + 1;
      continue;
    }
    if (ch === '>' && content[i + 1] === '>') {
      tokens.push({ type: 'op', value: '>>' });
      i += 2;
      continue;
    }
    if (ch === '[' || ch === ']' || ch === '{' || ch === '}') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '/') {
      let j = i + 1;
      while (j < n && !/[\s[\]<>()/{}%]/.test(content[j])) j++;
      tokens.push({ type: 'name', value: content.slice(i + 1, j) });
      i = j;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '.' || (ch >= '0' && ch <= '9')) {
      let j = i + 1;
      while (j < n && /[0-9.]/.test(content[j])) j++;
      const num = Number(content.slice(i, j));
      if (content.slice(i, j) !== '' && !Number.isNaN(num)) {
        tokens.push({ type: 'number', value: num });
      } else {
        tokens.push({ type: 'op', value: content.slice(i, j) });
      }
      i = j;
      continue;
    }
    let j = i;
    while (j < n && !/[\s[\]<>()/{}%]/.test(content[j])) j++;
    if (j === i) {
      i++;
      continue;
    }
    tokens.push({ type: 'op', value: content.slice(i, j) });
    i = j;
  }
  return tokens;
}

function extractTextItems(content) {
  const tokens = tokenize(content);
  const items = [];
  let tm = [1, 0, 0, 1, 0, 0];
  let tlm = [1, 0, 0, 1, 0, 0];
  let leading = 0;
  let fontSize = 12;

  const moveLine = (tx, ty) => {
    tlm = [
      tlm[0], tlm[1], tlm[2], tlm[3],
      tx * tlm[0] + ty * tlm[2] + tlm[4],
      tx * tlm[1] + ty * tlm[3] + tlm[5],
    ];
    tm = tlm.slice();
  };
  const advance = (text) => {
    tm[4] += text.length * fontSize * 0.5;
  };
  const show = (str) => {
    const text = decodePdfBytes(str);
    if (text.trim()) items.push({ x: tm[4], y: tm[5], text });
    advance(str);
  };

  const operands = [];
  let collecting = null;

  for (const tok of tokens) {
    if (tok.type === 'op' && tok.value === '[') {
      const arr = { type: 'array', value: [] };
      operands.push(arr);
      collecting = arr;
      continue;
    }
    if (tok.type === 'op' && tok.value === ']') {
      collecting = null;
      continue;
    }
    if (tok.type !== 'op') {
      if (collecting) collecting.value.push(tok);
      else {
        operands.push(tok);
        if (operands.length > 24) operands.shift();
      }
      continue;
    }

    const op = tok.value;
    if (op === 'q') {
      operands.length = 0;
      continue;
    }
    if (op === 'BT') {
      tm = [1, 0, 0, 1, 0, 0];
      tlm = [1, 0, 0, 1, 0, 0];
    } else if (op === 'Tf') {
      const size = operands[operands.length - 1];
      if (size && size.type === 'number') fontSize = size.value;
    } else if (op === 'Tm') {
      const last = operands.slice(-6);
      if (last.length === 6 && last.every((t) => t.type === 'number')) {
        tm = last.map((t) => t.value);
        tlm = tm.slice();
      }
    } else if (op === 'Td' || op === 'TD') {
      const last = operands.slice(-2);
      if (last.length === 2 && last.every((t) => t.type === 'number')) {
        const tx = last[0].value;
        const ty = last[1].value;
        if (op === 'TD') leading = -ty;
        moveLine(tx, ty);
      }
    } else if (op === 'TL') {
      const last = operands[operands.length - 1];
      if (last && last.type === 'number') leading = last.value;
    } else if (op === 'T*') {
      moveLine(0, -leading);
    } else if (op === 'Tj') {
      const last = operands[operands.length - 1];
      if (last && last.type === 'string') show(last.value);
    } else if (op === "'") {
      moveLine(0, -leading);
      const last = operands[operands.length - 1];
      if (last && last.type === 'string') show(last.value);
    } else if (op === '"') {
      moveLine(0, -leading);
      const last = operands[operands.length - 1];
      if (last && last.type === 'string') show(last.value);
    } else if (op === 'TJ') {
      const arr = operands[operands.length - 1];
      if (arr && arr.type === 'array') {
        for (const part of arr.value) {
          if (part.type === 'string') show(part.value);
          else if (part.type === 'number') tm[4] -= (part.value / 1000) * fontSize;
        }
      }
    }
    operands.length = 0;
  }
  return items;
}

function itemsToRows(items, tolerance = 2.5) {
  const sorted = items
    .filter((it) => it.text && it.text.trim())
    .sort((a, b) => (b.y - a.y) || (a.x - b.x));
  const rows = [];
  let current = null;
  for (const item of sorted) {
    if (current && Math.abs(current.y - item.y) <= tolerance) {
      current.items.push(item);
    } else {
      current = { y: item.y, items: [item] };
      rows.push(current);
    }
  }
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
    row.text = row.items.map((i) => i.text.trim()).filter(Boolean).join(' ');
  }
  return rows;
}

/**
 * Extract positioned text rows for every page of a PDF buffer.
 * Returns [{ rows: [{ y, items: [{x, y, text}], text }] }].
 */
function extractPdfPages(buffer) {
  const source = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const latin1 = source.toString('latin1');
  if (!latin1.startsWith('%PDF-') && latin1.indexOf('%PDF-', 0, 1024) === -1) {
    throw new Error('Not a valid PDF file.');
  }
  const objects = parseObjects(latin1);
  const pages = getPages(objects);
  if (pages.length === 0) throw new Error('The PDF does not contain any readable pages.');
  return pages.map((page) => {
    const content = pageContent(page, objects);
    const items = content ? extractTextItems(content) : [];
    return { rows: itemsToRows(items) };
  });
}

module.exports = { extractPdfPages, extractTextItems, tokenize };
