#!/usr/bin/env node
'use strict';

// Import files from the command line using the same parsers and database as the web UI.
// Usage: node scripts/import.js [--db <path>] <file...>

const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../src/db');
const { FinanceService } = require('../src/service');

function main() {
  const args = process.argv.slice(2);
  let dbPath = process.env.LEDGER_DB || path.join(__dirname, '..', 'data', 'finance.db');
  const files = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--db') {
      dbPath = args[++i];
    } else {
      files.push(args[i]);
    }
  }
  if (files.length === 0) {
    console.error('Usage: node scripts/import.js [--db <path>] <file...>');
    process.exit(1);
  }

  const db = openDatabase(dbPath);
  const service = new FinanceService(db);
  const payload = files.map((file) => ({
    name: path.basename(file),
    data: fs.readFileSync(file).toString('base64'),
  }));

  const result = service.importFiles(payload);
  for (const r of result.results) {
    if (r.ok) {
      console.log(
        `✓ ${r.filename}: ${r.inserted} new, ${r.skipped} duplicates skipped (${r.formatLabel}, ${r.dateFrom} → ${r.dateTo})`
      );
    } else {
      console.log(`✗ ${r.filename}: ${r.error}`);
    }
  }
  console.log(
    `Auto-categorization: ${result.auto.categorized} categorized, ${result.auto.uncategorized} uncategorized (${result.auto.updated} updated)`
  );
  db.close();
  if (result.results.some((r) => !r.ok)) process.exitCode = 1;
}

main();
