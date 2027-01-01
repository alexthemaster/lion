'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('./src/db');
const { FinanceService } = require('./src/service');
const { AppError } = require('./src/errors');

const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_DB = path.join(__dirname, 'data', 'finance.db');
const MAX_BODY_BYTES = 36 * 1024 * 1024; // base64 uploads of up to ~25 MB
const SPA_ROUTES = new Set(['/dashboard', '/transactions', '/categories', '/import']);

// Request logging: enable with LOG_REQUESTS=1 (default), disable with LOG_REQUESTS=0
const LOG_REQUESTS = process.env.LOG_REQUESTS !== '0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, data) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(new AppError(413, 'Upload is too large (maximum 25 MB per file).'));
        return;
      }
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text.trim() ? JSON.parse(text) : {});
      } catch (err) {
        reject(new AppError(400, 'Invalid JSON request body.'));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function sendFile(req, res, filePath, stat) {
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath)
    .on('error', () => {
      res.destroy();
    })
    .pipe(res);
}

function sendNotFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end('Method not allowed');
    return;
  }
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch (err) {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }
  const routePath = rel.replace(/\/+$/, '') || '/';
  const isSpaRoute = SPA_ROUTES.has(routePath);
  if (rel === '/') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (!err && stat.isFile()) {
      sendFile(req, res, filePath, stat);
      return;
    }
    if (!isSpaRoute) {
      sendNotFound(res);
      return;
    }
    // Deep links to client routes (e.g. /transactions) load the SPA shell.
    const indexPath = path.join(PUBLIC_DIR, 'index.html');
    fs.stat(indexPath, (err2, stat2) => {
      if (err2 || !stat2.isFile()) {
        sendNotFound(res);
        return;
      }
      sendFile(req, res, indexPath, stat2);
    });
  });
}

async function handleApi(service, req, res, url) {
  const { pathname } = url;
  const method = req.method || 'GET';
  const query = Object.fromEntries(url.searchParams.entries());

  if (pathname === '/api/meta' && method === 'GET') {
    return sendJson(res, 200, service.meta());
  }
  if (pathname === '/api/dashboard' && method === 'GET') {
    return sendJson(res, 200, service.dashboard(query));
  }
  if (pathname === '/api/transactions' && method === 'GET') {
    return sendJson(res, 200, service.listTransactions(query));
  }
  if (pathname === '/api/transactions/auto-categorize' && method === 'POST') {
    return sendJson(res, 200, service.autoCategorize());
  }
  let m = pathname.match(/^\/api\/transactions\/(\d+)$/);
  if (m && method === 'PATCH') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, service.updateTransaction(Number(m[1]), body));
  }

  if (pathname === '/api/categories' && method === 'GET') {
    return sendJson(res, 200, service.listCategories());
  }
  if (pathname === '/api/categories' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 201, service.createCategory(body));
  }
  m = pathname.match(/^\/api\/categories\/(\d+)$/);
  if (m && method === 'PUT') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, service.updateCategory(Number(m[1]), body));
  }
  if (m && method === 'DELETE') {
    return sendJson(res, 200, service.deleteCategory(Number(m[1])));
  }

  if (pathname === '/api/import' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, service.importFiles(body.files));
  }
  if (pathname === '/api/imports' && method === 'GET') {
    return sendJson(res, 200, service.listImports());
  }
  m = pathname.match(/^\/api\/imports\/(\d+)$/);
  if (m && method === 'DELETE') {
    return sendJson(res, 200, service.deleteImport(Number(m[1])));
  }

  throw new AppError(404, 'API endpoint not found.');
}

function createServer(service) {
  return http.createServer(async (req, res) => {
    const start = Date.now();
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        await handleApi(service, req, res, url);
      } else {
        serveStatic(req, res, url.pathname);
      }
    } catch (err) {
      if (err instanceof AppError) {
        sendJson(res, err.status, { error: err.message });
      } else {
        console.error('[server error]', err);
        sendJson(res, 500, { error: 'Something went wrong on the server. Check the terminal for details.' });
      }
    } finally {
      if (LOG_REQUESTS) {
        const ms = Date.now() - start;
        const status = res.statusCode;
        const method = req.method;
        const path = new URL(req.url || '/', 'http://localhost').pathname;
        console.log(`${method} ${path} ${status} ${ms}ms`);
      }
    }
  });
}

function startServer(options = {}) {
  const port = options.port != null ? options.port : (Number(process.env.PORT) || 3000);
  const host = options.host || process.env.HOST || '127.0.0.1';
  const dbPath = options.dbPath || process.env.LEDGER_DB || DEFAULT_DB;
  const db = openDatabase(dbPath);
  const service = new FinanceService(db);
  const server = createServer(service);
  server.on('close', () => {
    try {
      db.close();
    } catch (err) {
      // already closed
    }
  });
  server.listen(port, host, () => {
    if (options.quiet) return;
    const address = server.address();
    const shownHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
    console.log(`\n  Lion is running at http://${shownHost}:${address.port}`);
    if (dbPath !== ':memory:') console.log(`  Database: ${path.resolve(dbPath)}\n`);
  });
  return server;
}

if (require.main === module) {
  const server = startServer();
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`Port ${process.env.PORT || 3000} is already in use. Try another one, e.g. PORT=3001 npm start`);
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

module.exports = { createServer, startServer, handleApi };
