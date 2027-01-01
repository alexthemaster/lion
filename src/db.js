'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  color TEXT NOT NULL DEFAULT '#64748b',
  emoji TEXT NOT NULL DEFAULT '',
  fallback_income INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rules_category ON rules(category_id);

CREATE TABLE IF NOT EXISTS imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  source TEXT NOT NULL,
  imported_at TEXT NOT NULL DEFAULT (datetime('now')),
  parsed INTEGER NOT NULL DEFAULT 0,
  inserted INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  date_from TEXT,
  date_to TEXT
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_id INTEGER REFERENCES imports(id) ON DELETE SET NULL,
  source TEXT NOT NULL,
  date TEXT NOT NULL,
  merchant TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  amount_cents INTEGER NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  category_source TEXT,
  excluded INTEGER NOT NULL DEFAULT 0,
  fingerprint TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
CREATE INDEX IF NOT EXISTS idx_tx_category ON transactions(category_id);
CREATE INDEX IF NOT EXISTS idx_tx_merchant ON transactions(merchant);
CREATE INDEX IF NOT EXISTS idx_tx_import ON transactions(import_id);
`;

// Seed data is only inserted when the database has no categories yet.
// `priority: 100` marks built-in rules; user-created keyword rules get priority 0
// and therefore win over the built-ins.
const SEED_CATEGORIES = [
  {
    name: 'Groceries',
    emoji: '🛒',
    color: '#22c55e',
    keywords: [
      'PROFI', 'LIDL', 'AUCHAN', 'KAUFLAND', 'MEGA IMAGE', 'CARREFOUR', 'PENNY',
      'MARKET', 'SUPERMARKET', 'BIM', 'ANNANAS', 'SUPECO',
    ],
  },
  {
    name: 'Eating Out',
    emoji: '🍽️',
    color: '#f97316',
    keywords: [
      'GLOVO', 'CHALLENGE FOOD', 'MAGIC KEBAB', 'DIANA', 'INDPRODCOM', 'RESTAURANT',
      'PIZZA', 'KEBAB', 'CAFE', 'COFFEE', 'BURGER', 'KFC', 'MCDONALD', 'SHAORMA',
      'BISTRO', 'TAVERN', 'BRUTARIE',
      // Company canteen (the salary payer "ANDREAS STIHL POWER TOOLS" is still matched
      // first because the longer keyword wins) and workplace vending machines.
      'ANDREAS STIHL', 'INDECO SOFT',
    ],
  },
  {
    name: 'Transport & Fuel',
    emoji: '⛽',
    color: '#3b82f6',
    keywords: [
      'OMV', 'BOLT', 'TRANSMAR', 'BORSULUI', 'PETROM', 'MOL', 'LUKOIL', 'ROMSPETROL',
      'SOCAR', 'UBER', 'STB', 'METROREX', 'PARKING', 'PARCARE', 'NETBERLET', 'CFR',
      'TAROM', 'WIZZ',
    ],
  },
  {
    name: 'Car & Maintenance',
    emoji: '🔧',
    color: '#ef4444',
    keywords: [
      'AUTO', 'AUTOSERVICE', 'AUTO SERVICE', 'SERVICE AUTO', 'PIESE AUTO', 'REPARATII AUTO',
      'AUTOPARTS', 'AUTO PARTS', 'AUTOMOBILUS', 'ROVINIETE', 'ANVELOPE', 'ANVELOPA',
      'VULCANIZARE', 'ITP', 'REVIZIE', 'TYRES', 'TIRES', 'CAR WASH',
    ],
  },
  {
    name: 'Shopping',
    emoji: '🛍️',
    color: '#ec4899',
    keywords: [
      'ALTEX', 'EMAG', 'KIK', 'TEDI', 'DM', 'ALINORA', 'FLANCO',
      'MEDIA GALAXY', 'DECATHLON', 'ZARA', 'SHEIN', 'TEMU', 'ABOUT YOU',
      'FASHION DAYS', 'INTERSPORT', 'SPORT DIRECT',
    ],
  },
  {
    name: 'Bills & Utilities',
    emoji: '💡',
    color: '#eab308',
    keywords: [
      'DIGI', 'ELECTRICA', 'ENEL', 'EON', 'GAZE', 'APA', 'ORANGE', 'VODAFONE',
      'TELEKOM', 'RCS', 'INTERNET', 'UPC', 'HIDROELECTRICA', 'PREMIER ENERGY', 'ENGIE',
    ],
  },
  {
    name: 'Installments',
    emoji: '💳',
    color: '#0ea5e9',
    keywords: ['HEYBLU', 'IFN'],
  },
  {
    name: 'Home & Garden',
    emoji: '🏡',
    color: '#14b8a6',
    keywords: ['DEDEMAN', 'LEROY MERLIN', 'IKEA', 'HORNBACH', 'JYSK', 'MOBILA', 'MATEROM'],
  },
  {
    name: 'Vaping & Smoking',
    emoji: '💨',
    color: '#8b5cf6',
    keywords: [
      'VAPING', 'VAPE', 'VAPES', 'ECIGARETTE', 'E-CIGARETTE',
      'TUTUN', 'TUTUNG', 'TOBACCO', 'TIGARI', 'TIGARA', 'TIGARETA', 'TIGARETE',
      'CIGARETTE', 'CIGARETTES', 'CIGAR', 'IQOS', 'HEETS', 'TEREA', 'HOOKAH', 'SHISHA',
    ],
  },
  {
    name: 'Other',
    emoji: '📦',
    color: '#78716c',
    keywords: [],
  },
  {
    name: 'Salary',
    emoji: '💼',
    color: '#059669',
    keywords: ['SALARY', 'SALARIU', 'WAGE', 'ANDREAS STIHL POWER TOOLS'],
  },
  {
    name: 'Meal Tickets',
    emoji: '🍱',
    color: '#84cc16',
    keywords: ['PLUXEE', 'TOPUP', 'MEAL TICKET', 'TICHETE'],
  },
  {
    name: 'Other Income',
    emoji: '💰',
    color: '#06b6d4',
    keywords: [],
    fallbackIncome: true,
  },
];

function seedDatabase(db) {
  const row = db.prepare('SELECT COUNT(*) AS count FROM categories').get();
  if (row.count > 0) return false;

  db.exec('BEGIN');
  try {
    const insertCategory = db.prepare(
      'INSERT INTO categories (name, color, emoji, fallback_income) VALUES (?, ?, ?, ?)'
    );
    const insertRule = db.prepare('INSERT INTO rules (category_id, pattern, priority) VALUES (?, ?, 100)');
    for (const cat of SEED_CATEGORIES) {
      const res = insertCategory.run(cat.name, cat.color, cat.emoji, cat.fallbackIncome ? 1 : 0);
      for (const keyword of cat.keywords) {
        insertRule.run(res.lastInsertRowid, keyword);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return true;
}

function openDatabase(file = ':memory:') {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec(SCHEMA);
  seedDatabase(db);
  return db;
}

module.exports = { openDatabase, seedDatabase, SEED_CATEGORIES, SCHEMA };
