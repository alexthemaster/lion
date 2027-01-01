'use strict';

const crypto = require('node:crypto');
const { parseFile } = require('./parsers');
const { pickCategoryId, parseKeywords, normalizeForMatch } = require('./categorize');
const { AppError } = require('./errors');

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 20;
const SOURCES = {
  bank: 'Bank account',
  pluxee: 'Meal tickets',
};

function pad2(n) {
  return String(n).padStart(2, '0');
}

function monthRange(year, month) {
  const from = `${year}-${pad2(month)}-01`;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const to = `${nextYear}-${pad2(nextMonth)}-01`;
  return { from, to };
}

function yearRange(year) {
  return { from: `${year}-01-01`, to: `${year + 1}-01-01` };
}

// Sentinel range covering every ISO date, used when `year=all`.
const ALL_TIME_RANGE = { from: '0000-01-01', to: '9999-12-31' };

function normalizeFingerprintPart(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().toUpperCase();
}

function pctDelta(current, previous) {
  if (previous == null || previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

function cleanName(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function cleanEmoji(value) {
  const chars = Array.from(cleanName(value));
  return chars.slice(0, 4).join('');
}

function validColor(value) {
  return /^#[0-9a-fA-F]{6}$/.test(String(value || '')) ? String(value).toLowerCase() : null;
}

const TX_SELECT = `
  SELECT t.id, t.import_id AS importId, t.source, t.date, t.merchant, t.description,
         t.amount_cents AS amountCents, t.category_id AS categoryId,
         c.name AS categoryName, c.color AS categoryColor, c.emoji AS categoryEmoji,
         t.category_source AS categorySource, t.excluded
  FROM transactions t
  LEFT JOIN categories c ON c.id = t.category_id
`;

// Whitelisted ORDER BY clauses; unknown/missing sort falls back to newest first.
// Amount sorting uses magnitude so "largest first" puts the biggest expenses at the top too.
const TX_SORTS = {
  date_desc: 't.date DESC, t.id DESC',
  date_asc: 't.date ASC, t.id ASC',
  amount_desc: 'ABS(t.amount_cents) DESC, t.date DESC, t.id DESC',
  amount_asc: 'ABS(t.amount_cents) ASC, t.date DESC, t.id DESC',
};

function mapTransaction(row) {
  if (!row) return null;
  return {
    id: row.id,
    importId: row.importId,
    source: row.source,
    date: row.date,
    merchant: row.merchant,
    description: row.description || '',
    amountCents: row.amountCents,
    categoryId: row.categoryId == null ? null : row.categoryId,
    categoryName: row.categoryName == null ? null : row.categoryName,
    categoryColor: row.categoryColor == null ? null : row.categoryColor,
    categoryEmoji: row.categoryEmoji == null ? null : row.categoryEmoji,
    categorySource: row.categorySource == null ? null : row.categorySource,
    excluded: !!row.excluded,
  };
}

class FinanceService {
  constructor(db) {
    this.db = db;
  }

  // ---------------------------------------------------------------- helpers

  _rules() {
    return this.db
      .prepare(
        'SELECT category_id, pattern, priority FROM rules ORDER BY priority ASC, LENGTH(pattern) DESC, id ASC'
      )
      .all();
  }

  _fallbackIncomeId() {
    const byFlag = this.db.prepare('SELECT id FROM categories WHERE fallback_income = 1 ORDER BY id LIMIT 1').get();
    if (byFlag) return byFlag.id;
    const byName = this.db.prepare("SELECT id FROM categories WHERE name = 'Other Income' COLLATE NOCASE").get();
    return byName ? byName.id : null;
  }

  _getTransaction(id) {
    const row = this.db.prepare(`${TX_SELECT} WHERE t.id = ?`).get(id);
    return mapTransaction(row);
  }

  // -------------------------------------------------------------------- meta

  meta() {
    const yearRows = this.db
      .prepare(
        "SELECT CAST(substr(date, 1, 4) AS INTEGER) AS year, COUNT(*) AS count FROM transactions WHERE excluded = 0 GROUP BY year ORDER BY year DESC"
      )
      .all();
    let years = yearRows.map((r) => ({ year: r.year, count: r.count }));
    if (years.length === 0) {
      years = this.db
        .prepare(
          "SELECT CAST(substr(date, 1, 4) AS INTEGER) AS year, COUNT(*) AS count FROM transactions GROUP BY year ORDER BY year DESC"
        )
        .all()
        .map((r) => ({ year: r.year, count: r.count }));
    }

    const sourceRows = this.db
      .prepare('SELECT source, COUNT(*) AS count FROM transactions WHERE excluded = 0 GROUP BY source')
      .all();
    const sourceCounts = new Map(sourceRows.map((r) => [r.source, r.count]));
    const sources = Object.entries(SOURCES).map(([id, label]) => ({
      id,
      label,
      count: sourceCounts.get(id) || 0,
    }));

    const totals = this.db
      .prepare(
        "SELECT COUNT(*) AS allCount, COALESCE(SUM(CASE WHEN excluded = 0 THEN 1 ELSE 0 END), 0) AS counted, COALESCE(SUM(CASE WHEN excluded = 1 THEN 1 ELSE 0 END), 0) AS excluded, MIN(date) AS firstDate, MAX(date) AS lastDate FROM transactions"
      )
      .get();
    const importCount = this.db.prepare('SELECT COUNT(*) AS count FROM imports').get().count;

    const categories = this.db
      .prepare('SELECT id, name, color, emoji, fallback_income AS fallbackIncome FROM categories ORDER BY id')
      .all()
      .map((c) => ({ ...c, fallbackIncome: !!c.fallbackIncome }));

    return {
      years,
      sources,
      categories,
      totals: {
        all: totals.allCount,
        counted: totals.counted,
        excluded: totals.excluded,
        firstDate: totals.firstDate,
        lastDate: totals.lastDate,
        imports: importCount,
      },
    };
  }

  // --------------------------------------------------------------- dashboard

  dashboard(query = {}) {
    const db = this.db;
    const source = SOURCES[query.source] ? query.source : null;
    const allTime = String(query.year || '').toLowerCase() === 'all';
    const yearRows = db
      .prepare(
        "SELECT DISTINCT CAST(substr(date, 1, 4) AS INTEGER) AS year FROM transactions WHERE excluded = 0 ORDER BY year DESC"
      )
      .all();
    let availableYears = yearRows.map((r) => r.year);
    if (availableYears.length === 0) {
      availableYears = db
        .prepare("SELECT DISTINCT CAST(substr(date, 1, 4) AS INTEGER) AS year FROM transactions ORDER BY year DESC")
        .all()
        .map((r) => r.year);
    }

    let year = null;
    if (!allTime) {
      year = Number.parseInt(query.year, 10);
      if (!Number.isInteger(year) || !availableYears.includes(year)) {
        year = availableYears.length > 0 ? availableYears[0] : new Date().getFullYear();
      }
    }
    let month = Number.parseInt(query.month, 10);
    if (allTime || !Number.isInteger(month) || month < 1 || month > 12) month = null;

    const range = allTime ? ALL_TIME_RANGE : month ? monthRange(year, month) : yearRange(year);
    let prevYear = null;
    let prevMonth = null;
    if (!allTime) {
      if (month) {
        prevYear = month === 1 ? year - 1 : year;
        prevMonth = month === 1 ? 12 : month - 1;
      } else {
        prevYear = year - 1;
        prevMonth = null;
      }
    }
    const prevRange = allTime ? null : prevMonth ? monthRange(prevYear, prevMonth) : yearRange(prevYear);

    const srcWhere = source ? ' AND source = ?' : '';
    const srcParams = source ? [source] : [];

    const summaryFor = (r) =>
      db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0) AS incomeCents,
             COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS expensesCents,
             COUNT(*) AS count
           FROM transactions
           WHERE excluded = 0 AND date >= ? AND date < ?${srcWhere}`
        )
        .get(r.from, r.to, ...srcParams);

    const cur = summaryFor(range);
    const prev = allTime ? { incomeCents: 0, expensesCents: 0, count: 0 } : summaryFor(prevRange);
    const curNet = cur.incomeCents - cur.expensesCents;
    const prevNet = prev.incomeCents - prev.expensesCents;
    const excludedCount = db
      .prepare(`SELECT COUNT(*) AS count FROM transactions WHERE excluded = 1 AND date >= ? AND date < ?${srcWhere}`)
      .get(range.from, range.to, ...srcParams).count;

    const summary = {
      incomeCents: cur.incomeCents,
      expensesCents: cur.expensesCents,
      netCents: curNet,
      count: cur.count,
      savingsRate: cur.incomeCents > 0 ? Math.round((curNet / cur.incomeCents) * 1000) / 10 : null,
      excludedCount,
      previous: {
        incomeCents: prev.incomeCents,
        expensesCents: prev.expensesCents,
        netCents: prevNet,
        count: prev.count,
      },
      deltas: {
        incomePct: pctDelta(cur.incomeCents, prev.incomeCents),
        expensesPct: pctDelta(cur.expensesCents, prev.expensesCents),
        netCents: curNet - prevNet,
      },
    };

    // Monthly cash flow for the whole selected year (or aggregated by calendar month for all time)
    const yr = allTime ? ALL_TIME_RANGE : yearRange(year);
    const monthRows = db
      .prepare(
        `SELECT CAST(substr(date, 6, 2) AS INTEGER) AS month,
                COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0) AS incomeCents,
                COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS expensesCents
         FROM transactions
         WHERE excluded = 0 AND date >= ? AND date < ?${srcWhere}
         GROUP BY month`
      )
      .all(yr.from, yr.to, ...srcParams);
    const byMonth = new Map(monthRows.map((r) => [r.month, r]));
    const monthly = [];
    for (let m = 1; m <= 12; m++) {
      const row = byMonth.get(m);
      monthly.push({
        month: m,
        incomeCents: row ? row.incomeCents : 0,
        expensesCents: row ? row.expensesCents : 0,
      });
    }

    // Expense breakdown per category for the selected period
    const catRows = db
      .prepare(
        `SELECT t.category_id AS categoryId, c.name AS name, c.color AS color, c.emoji AS emoji,
                SUM(-t.amount_cents) AS amountCents, COUNT(*) AS count
         FROM transactions t
         LEFT JOIN categories c ON c.id = t.category_id
         WHERE t.excluded = 0 AND t.amount_cents < 0 AND t.date >= ? AND t.date < ?${source ? ' AND t.source = ?' : ''}
         GROUP BY t.category_id
         ORDER BY amountCents DESC`
      )
      .all(range.from, range.to, ...srcParams);
    const totalExpenses = cur.expensesCents;
    const categories = catRows.map((row) => ({
      id: row.categoryId == null ? null : row.categoryId,
      name: row.categoryId == null ? 'Uncategorized' : row.name,
      color: row.categoryId == null ? '#94a3b8' : row.color,
      emoji: row.categoryId == null ? '❔' : row.emoji || '',
      amountCents: row.amountCents,
      count: row.count,
      pct: totalExpenses > 0 ? Math.round((row.amountCents / totalExpenses) * 1000) / 10 : 0,
    }));

    // Top companies (expenses only) for the selected period
    const merchants = db
      .prepare(
        `SELECT merchant, SUM(-amount_cents) AS amountCents, COUNT(*) AS count
         FROM transactions
         WHERE excluded = 0 AND amount_cents < 0 AND date >= ? AND date < ?${srcWhere}
         GROUP BY merchant
         ORDER BY amountCents DESC, merchant ASC
         LIMIT 100`
      )
      .all(range.from, range.to, ...srcParams);

    // Yearly totals (all years, respecting the source filter)
    const yearly = db
      .prepare(
        `SELECT CAST(substr(date, 1, 4) AS INTEGER) AS year,
                COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0) AS incomeCents,
                COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS expensesCents,
                COUNT(*) AS count
         FROM transactions
         WHERE excluded = 0${source ? ' AND source = ?' : ''}
         GROUP BY year
         ORDER BY year DESC`
      )
      .all(...srcParams)
      .map((r) => ({
        year: r.year,
        incomeCents: r.incomeCents,
        expensesCents: r.expensesCents,
        netCents: r.incomeCents - r.expensesCents,
        count: r.count,
      }));

    // Largest single expenses in the selected period
    const largest = db
      .prepare(
        `${TX_SELECT}
         WHERE t.excluded = 0 AND t.amount_cents < 0 AND t.date >= ? AND t.date < ?${source ? ' AND t.source = ?' : ''}
         ORDER BY ABS(t.amount_cents) DESC, t.date DESC, t.id DESC
         LIMIT 6`
      )
      .all(range.from, range.to, ...srcParams)
      .map(mapTransaction);

    return {
      period: {
        year,
        month,
        allTime,
        source,
        from: range.from,
        to: range.to,
        prevYear,
        prevMonth,
      },
      availableYears,
      summary,
      monthly,
      categories,
      merchants,
      yearly,
      largest,
    };
  }

  // ------------------------------------------------------------ transactions

  listTransactions(query = {}) {
    const db = this.db;
    const where = [];
    const params = [];

    const source = SOURCES[query.source] ? query.source : null;
    if (source) {
      where.push('t.source = ?');
      params.push(source);
    }

    let year = Number.parseInt(query.year, 10);
    if (Number.isInteger(year) && year >= 1900 && year <= 2200) {
      let month = Number.parseInt(query.month, 10);
      if (!Number.isInteger(month) || month < 1 || month > 12) month = null;
      const range = month ? monthRange(year, month) : yearRange(year);
      where.push('t.date >= ? AND t.date < ?');
      params.push(range.from, range.to);
    }

    const category = query.category == null ? 'all' : String(query.category);
    if (category === 'uncategorized' || category === 'none') {
      where.push('t.category_id IS NULL');
    } else if (category !== 'all' && category !== '') {
      const catId = Number.parseInt(category, 10);
      if (Number.isInteger(catId)) {
        where.push('t.category_id = ?');
        params.push(catId);
      }
    }

    const merchant = cleanName(query.merchant);
    if (merchant) {
      where.push('t.merchant = ?');
      params.push(merchant);
    }

    const search = String(query.search == null ? '' : query.search).trim().slice(0, 120);
    if (search) {
      const escaped = search.replace(/[\\%_]/g, '\\$&');
      where.push("(t.merchant LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')");
      params.push(`%${escaped}%`, `%${escaped}%`);
    }

    const type = String(query.type || 'all');
    if (type === 'expense') where.push('t.amount_cents < 0');
    else if (type === 'income') where.push('t.amount_cents > 0');

    const includeExcluded = ['1', 'true', 'yes', 'on'].includes(String(query.includeExcluded || '').toLowerCase());
    if (!includeExcluded) where.push('t.excluded = 0');

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const sortKey = Object.prototype.hasOwnProperty.call(TX_SORTS, query.sort) ? query.sort : 'date_desc';
    const orderSql = TX_SORTS[sortKey];

    let limit = Number.parseInt(query.limit, 10);
    if (!Number.isInteger(limit) || limit <= 0) limit = 50;
    limit = Math.min(limit, 200);
    let offset = Number.parseInt(query.offset, 10);
    if (!Number.isInteger(offset) || offset < 0) offset = 0;

    const total = db.prepare(`SELECT COUNT(*) AS count FROM transactions t ${whereSql}`).get(...params).count;
    const items = db
      .prepare(`${TX_SELECT} ${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`)
      .all(...params, limit, offset)
      .map(mapTransaction);

    return { total, items, limit, offset };
  }

  updateTransaction(id, patch = {}) {
    const db = this.db;
    const txId = Number.parseInt(id, 10);
    if (!Number.isInteger(txId)) throw new AppError(400, 'Invalid transaction id.');
    const existing = db.prepare('SELECT * FROM transactions WHERE id = ?').get(txId);
    if (!existing) throw new AppError(404, 'Transaction not found.');

    const hasCategory = Object.prototype.hasOwnProperty.call(patch, 'categoryId');
    const hasExcluded = Object.prototype.hasOwnProperty.call(patch, 'excluded');
    if (!hasCategory && !hasExcluded) throw new AppError(400, 'Nothing to update.');

    let categoryId = existing.category_id;
    let categorySource = existing.category_source;
    let excluded = existing.excluded;

    if (hasCategory) {
      if (patch.categoryId == null || patch.categoryId === '') {
        categoryId = null;
        categorySource = null;
      } else {
        const newId = Number.parseInt(patch.categoryId, 10);
        if (!Number.isInteger(newId)) throw new AppError(400, 'Invalid category id.');
        const cat = db.prepare('SELECT id FROM categories WHERE id = ?').get(newId);
        if (!cat) throw new AppError(400, 'Category not found.');
        categoryId = newId;
        categorySource = 'manual';
      }
    }

    if (hasExcluded) {
      const wantExcluded = patch.excluded === true || patch.excluded === 1 || patch.excluded === '1';
      if (wantExcluded) {
        // Auto-assigned categories are cleared while excluded; manual ones are kept.
        if (categorySource === 'auto') {
          categoryId = null;
          categorySource = null;
        }
      } else if (categorySource !== 'manual' && !hasCategory) {
        // Re-included transaction without a manual category: run auto-categorization now.
        const picked = pickCategoryId(
          this._rules(),
          existing.merchant,
          existing.description,
          existing.amount_cents,
          this._fallbackIncomeId()
        );
        categoryId = picked;
        categorySource = picked == null ? null : 'auto';
      }
      excluded = wantExcluded ? 1 : 0;
    }

    db.prepare('UPDATE transactions SET category_id = ?, category_source = ?, excluded = ? WHERE id = ?').run(
      categoryId,
      categorySource,
      excluded,
      txId
    );
    return this._getTransaction(txId);
  }

  autoCategorize() {
    const db = this.db;
    const rules = this._rules();
    const fallback = this._fallbackIncomeId();
    const rows = db
      .prepare(
        "SELECT id, merchant, description, amount_cents, category_id, category_source, excluded FROM transactions WHERE category_source IS NULL OR category_source = 'auto'"
      )
      .all();
    const update = db.prepare('UPDATE transactions SET category_id = ?, category_source = ? WHERE id = ?');

    let updated = 0;
    let categorized = 0;
    let uncategorized = 0;
    db.exec('BEGIN');
    try {
      for (const tx of rows) {
        let newId = null;
        let newSource = null;
        if (!tx.excluded) {
          newId = pickCategoryId(rules, tx.merchant, tx.description, tx.amount_cents, fallback);
          if (newId != null) newSource = 'auto';
        }
        if (newId !== tx.category_id || newSource !== tx.category_source) {
          update.run(newId, newSource, tx.id);
          updated++;
        }
        if (newId != null) categorized++;
        else uncategorized++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { checked: rows.length, updated, categorized, uncategorized };
  }

  // -------------------------------------------------------------- categories

  listCategories() {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT c.id, c.name, c.color, c.emoji, c.fallback_income AS fallbackIncome,
                COALESCE(SUM(CASE WHEN t.excluded = 0 AND t.amount_cents < 0 THEN -t.amount_cents ELSE 0 END), 0) AS spentCents,
                COALESCE(SUM(CASE WHEN t.excluded = 0 AND t.amount_cents > 0 THEN t.amount_cents ELSE 0 END), 0) AS receivedCents,
                COALESCE(SUM(CASE WHEN t.excluded = 0 THEN 1 ELSE 0 END), 0) AS txCount
         FROM categories c
         LEFT JOIN transactions t ON t.category_id = c.id
         GROUP BY c.id
         ORDER BY c.id`
      )
      .all();

    const ruleRows = db.prepare('SELECT id, category_id AS categoryId, pattern, priority FROM rules ORDER BY id').all();
    const keywordsByCategory = new Map();
    for (const rule of ruleRows) {
      if (!keywordsByCategory.has(rule.categoryId)) keywordsByCategory.set(rule.categoryId, []);
      keywordsByCategory.get(rule.categoryId).push({ id: rule.id, pattern: rule.pattern, priority: rule.priority });
    }

    const categories = rows.map((row) => {
      const rules = keywordsByCategory.get(row.id) || [];
      return {
        id: row.id,
        name: row.name,
        color: row.color,
        emoji: row.emoji || '',
        fallbackIncome: !!row.fallbackIncome,
        spentCents: row.spentCents,
        receivedCents: row.receivedCents,
        txCount: row.txCount,
        keywords: rules.map((r) => r.pattern),
      };
    });

    const uncategorized = db
      .prepare(
        `SELECT COUNT(*) AS txCount,
                COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS spentCents,
                COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0) AS receivedCents
         FROM transactions WHERE excluded = 0 AND category_id IS NULL`
      )
      .get();

    return { categories, uncategorized };
  }

  createCategory(input = {}) {
    const db = this.db;
    const name = cleanName(input.name);
    if (!name || name.length > 60) throw new AppError(400, 'Category name must be between 1 and 60 characters.');
    const color = validColor(input.color) || '#64748b';
    const emoji = cleanEmoji(input.emoji);
    const keywords = parseKeywords(input.keywords).slice(0, 80);

    const duplicate = db.prepare('SELECT id FROM categories WHERE name = ?').get(name);
    if (duplicate) throw new AppError(409, `A category named "${name}" already exists.`);

    let categoryId;
    db.exec('BEGIN');
    try {
      const res = db
        .prepare('INSERT INTO categories (name, color, emoji, fallback_income) VALUES (?, ?, ?, 0)')
        .run(name, color, emoji);
      categoryId = res.lastInsertRowid;
      const insertRule = db.prepare('INSERT INTO rules (category_id, pattern, priority) VALUES (?, ?, 0)');
      for (const keyword of keywords) insertRule.run(categoryId, keyword);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const auto = this.autoCategorize();
    return { id: categoryId, auto };
  }

  updateCategory(id, input = {}) {
    const db = this.db;
    const catId = Number.parseInt(id, 10);
    if (!Number.isInteger(catId)) throw new AppError(400, 'Invalid category id.');
    const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(catId);
    if (!existing) throw new AppError(404, 'Category not found.');

    const name = cleanName(input.name);
    if (!name || name.length > 60) throw new AppError(400, 'Category name must be between 1 and 60 characters.');
    const color = validColor(input.color) || existing.color;
    const emoji = cleanEmoji(input.emoji);
    const keywords = parseKeywords(input.keywords).slice(0, 80);

    const duplicate = db.prepare('SELECT id FROM categories WHERE name = ? AND id != ?').get(name, catId);
    if (duplicate) throw new AppError(409, `A category named "${name}" already exists.`);

    db.exec('BEGIN');
    try {
      db.prepare('UPDATE categories SET name = ?, color = ?, emoji = ? WHERE id = ?').run(name, color, emoji, catId);

      // Keep built-in priority for keywords that were already present; new keywords
      // are user-defined (priority 0) and take precedence over the defaults.
      const existingRules = db.prepare('SELECT pattern, priority FROM rules WHERE category_id = ?').all(catId);
      const priorityByKeyword = new Map();
      for (const rule of existingRules) {
        priorityByKeyword.set(normalizeForMatch(rule.pattern), rule.priority);
      }
      db.prepare('DELETE FROM rules WHERE category_id = ?').run(catId);
      const insertRule = db.prepare('INSERT INTO rules (category_id, pattern, priority) VALUES (?, ?, ?)');
      for (const keyword of keywords) {
        const norm = normalizeForMatch(keyword);
        const priority = priorityByKeyword.has(norm) ? priorityByKeyword.get(norm) : 0;
        insertRule.run(catId, keyword, priority);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const auto = this.autoCategorize();
    return { id: catId, auto };
  }

  deleteCategory(id) {
    const db = this.db;
    const catId = Number.parseInt(id, 10);
    if (!Number.isInteger(catId)) throw new AppError(400, 'Invalid category id.');
    const existing = db.prepare('SELECT id FROM categories WHERE id = ?').get(catId);
    if (!existing) throw new AppError(404, 'Category not found.');

    db.exec('BEGIN');
    try {
      // Manual assignments become uncategorized and are auto-categorized again if
      // another category's keywords match.
      db.prepare('UPDATE transactions SET category_id = NULL, category_source = NULL WHERE category_id = ?').run(catId);
      db.prepare('DELETE FROM categories WHERE id = ?').run(catId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const auto = this.autoCategorize();
    return { auto };
  }

  // ----------------------------------------------------------------- imports

  importFiles(files) {
    if (!Array.isArray(files) || files.length === 0) {
      throw new AppError(400, 'No files were uploaded.');
    }
    if (files.length > MAX_FILES) {
      throw new AppError(400, `Too many files at once (maximum ${MAX_FILES}).`);
    }

    const db = this.db;
    const insertImport = db.prepare(
      'INSERT INTO imports (filename, source, parsed, inserted, skipped, date_from, date_to) VALUES (?, ?, ?, 0, 0, ?, ?)'
    );
    const updateImport = db.prepare(
      'UPDATE imports SET parsed = ?, inserted = ?, skipped = ?, date_from = ?, date_to = ? WHERE id = ?'
    );
    const deleteEmptyImport = db.prepare('DELETE FROM imports WHERE id = ?');
    const insertTx = db.prepare(
      `INSERT OR IGNORE INTO transactions
         (import_id, source, date, merchant, description, amount_cents, excluded, fingerprint)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const results = [];
    for (const file of files) {
      const filename = cleanName(file && file.name).slice(0, 200) || 'upload';
      try {
        if (!file || typeof file.data !== 'string' || file.data.length === 0) {
          throw new Error('The file is empty.');
        }
        const buffer = Buffer.from(file.data, 'base64');
        if (buffer.length === 0) throw new Error('The file is empty.');
        if (buffer.length > MAX_FILE_BYTES) throw new Error('The file is too large (maximum 25 MB).');

        const parsed = parseFile(filename, buffer);

        // Fingerprint duplicates: base key + occurrence index so that two identical
        // purchases on the same day are kept, while re-importing the same file skips them.
        const seen = new Map();
        const prepared = [];
        for (const tx of parsed.transactions) {
          const base = [
            tx.source,
            tx.date,
            tx.amountCents,
            normalizeFingerprintPart(tx.merchant),
            normalizeFingerprintPart(tx.description),
          ].join('|');
          const occurrence = seen.get(base) || 0;
          seen.set(base, occurrence + 1);
          const fingerprint = crypto.createHash('sha1').update(`${base}|${occurrence}`).digest('hex');
          prepared.push({ ...tx, fingerprint });
        }
        if (prepared.length === 0) throw new Error('No transactions were found in this file.');

        const dates = prepared.map((t) => t.date).sort();
        const dateFrom = dates[0];
        const dateTo = dates[dates.length - 1];

        let importId;
        let inserted = 0;
        let skipped = 0;
        db.exec('BEGIN');
        try {
          importId = insertImport.run(filename, parsed.source, prepared.length, dateFrom, dateTo).lastInsertRowid;
          for (const tx of prepared) {
            const res = insertTx.run(
              importId,
              tx.source,
              tx.date,
              tx.merchant,
              tx.description || '',
              tx.amountCents,
              tx.excluded ? 1 : 0,
              tx.fingerprint
            );
            if (res.changes > 0) inserted++;
            else skipped++;
          }
          if (inserted === 0) {
            // Nothing new: don't clutter the import history with a no-op entry.
            deleteEmptyImport.run(importId);
          } else {
            updateImport.run(prepared.length, inserted, skipped, dateFrom, dateTo, importId);
          }
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }

        results.push({
          filename,
          ok: true,
          source: parsed.source,
          formatLabel: parsed.formatLabel,
          meta: parsed.meta || null,
          parsed: prepared.length,
          inserted,
          skipped,
          dateFrom,
          dateTo,
        });
        console.log(`[import] ${filename} (${parsed.source}) parsed=${prepared.length} inserted=${inserted} skipped=${skipped}`);
      } catch (err) {
        results.push({
          filename,
          ok: false,
          error: err && err.message ? err.message : 'Could not read this file.',
        });
        console.error(`[import] ${filename} FAILED: ${err && err.message ? err.message : 'Could not read this file.'}`);
      }
    }

    const auto = this.autoCategorize();
    if (auto && auto.updated > 0) {
      console.log(`[auto-categorize] updated ${auto.updated} transactions`);
    }
    return { results, auto };
  }

  listImports() {
    return this.db
      .prepare(
        `SELECT i.id, i.filename, i.source, i.imported_at AS importedAt, i.parsed, i.inserted, i.skipped,
                i.date_from AS dateFrom, i.date_to AS dateTo,
                (SELECT COUNT(*) FROM transactions t WHERE t.import_id = i.id) AS currentCount
         FROM imports i
         ORDER BY i.id DESC`
      )
      .all();
  }

  deleteImport(id) {
    const db = this.db;
    const importId = Number.parseInt(id, 10);
    if (!Number.isInteger(importId)) throw new AppError(400, 'Invalid import id.');
    const existing = db.prepare('SELECT id, filename FROM imports WHERE id = ?').get(importId);
    if (!existing) throw new AppError(404, 'Import not found.');

    db.exec('BEGIN');
    let deletedTransactions = 0;
    try {
      deletedTransactions = db.prepare('DELETE FROM transactions WHERE import_id = ?').run(importId).changes;
      db.prepare('DELETE FROM imports WHERE id = ?').run(importId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    console.log(`[import undo] ${existing.filename} deleted ${deletedTransactions} transactions`);
    return { deletedTransactions, filename: existing.filename };
  }
}

module.exports = { FinanceService, SOURCES, monthRange, yearRange };
