#!/usr/bin/env node
'use strict';

// Start the dashboard with the synthetic sample files already imported.
// Uses a separate demo database (data/demo.db by default) so the normal
// ledger in data/finance.db is never touched.
// Usage: node scripts/demo.js   (or npm run demo)

const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../src/db');
const { FinanceService } = require('../src/service');
const { startServer } = require('../server');

const SAMPLES_DIR = path.join(__dirname, '..', 'samples');
const SAMPLE_FILES = ['bank-statement.xlsx', 'pluxee-meal-tickets.pdf'];
const DEFAULT_DEMO_DB = path.join(__dirname, '..', 'data', 'demo.db');

function loadSampleData(dbPath) {
  const db = openDatabase(dbPath);
  try {
    const service = new FinanceService(db);
    const files = SAMPLE_FILES.map((name) => {
      const filePath = path.join(SAMPLES_DIR, name);
      if (!fs.existsSync(filePath)) {
        throw new Error(`Missing sample file: ${filePath}. Run "node scripts/generate-samples.js" first.`);
      }
      return { name, data: fs.readFileSync(filePath).toString('base64') };
    });
    const result = service.importFiles(files);
    for (const r of result.results) {
      if (!r.ok) throw new Error(`${r.filename}: ${r.error}`);
    }
    const inserted = result.results.reduce((sum, r) => sum + r.inserted, 0);
    const skipped = result.results.reduce((sum, r) => sum + r.skipped, 0);
    console.log(`Synthetic demo data: ${inserted} added, ${skipped} already present`);
  } finally {
    db.close();
  }
}

function main() {
  const dbPath = process.env.DEMO_DB || DEFAULT_DEMO_DB;
  loadSampleData(dbPath);
  const server = startServer({ dbPath });
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`Port ${process.env.PORT || 3000} is already in use. Try another one, e.g. PORT=3001 npm run demo`);
      process.exit(1);
    }
    console.error(err);
    process.exit(1);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) main();

module.exports = { DEFAULT_DEMO_DB, SAMPLE_FILES, loadSampleData };
