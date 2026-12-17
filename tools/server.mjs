// Dev server for Dart Scorer: serves the static app AND persists stats to
// data/darts-data.json so they survive between test sessions. No dependencies.
//
//   node tools/server.mjs            → http://localhost:8000
//   PORT=5000 node tools/server.mjs  → custom port
//
// The browser app talks to GET/PUT /api/data; everything else is served as a
// static file from the project root. Without this server the app just uses
// localStorage (e.g. on GitHub Pages).
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');            // project root (one up from tools/)
const DATA_DIR = join(ROOT, 'data');
const DATA_FILE = join(DATA_DIR, 'darts-data.json');
const PORT = Number(process.env.PORT) || 8000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const JSON_HEADERS = { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' };

function send(res, status, body, headers = {}) {
  res.writeHead(status, headers);
  res.end(body);
}

async function readData() {
  try { return await readFile(DATA_FILE, 'utf8'); }
  catch { return '{}'; } // file not created yet
}

async function writeData(body) {
  if (!existsSync(DATA_DIR)) await mkdir(DATA_DIR, { recursive: true });
  await writeFile(DATA_FILE, body, 'utf8');
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  let pathname = decodeURIComponent(url.pathname);

  // ── Data API ──
  if (pathname === '/api/data') {
    if (req.method === 'GET') {
      return send(res, 200, await readData(), JSON_HEADERS);
    }
    if (req.method === 'PUT' || req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        const body = Buffer.concat(chunks).toString('utf8');
        try { JSON.parse(body); }
        catch { return send(res, 400, '{"error":"invalid json"}', JSON_HEADERS); }
        try { await writeData(body); send(res, 200, '{"ok":true}', JSON_HEADERS); }
        catch { send(res, 500, '{"error":"write failed"}', JSON_HEADERS); }
      });
      return;
    }
    return send(res, 405, 'Method Not Allowed');
  }

  // ── Static files ──
  if (pathname === '/') pathname = '/index.html';
  const safePath = normalize(join(ROOT, pathname));
  if (safePath !== ROOT && !safePath.startsWith(ROOT + sep)) {
    return send(res, 403, 'Forbidden');
  }
  try {
    const data = await readFile(safePath);
    const type = MIME[extname(safePath).toLowerCase()] || 'application/octet-stream';
    send(res, 200, data, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  } catch {
    send(res, 404, 'Not found');
  }
});

server.listen(PORT, () => {
  console.log(`Dart Scorer  →  http://localhost:${PORT}`);
  console.log(`Saving stats →  ${DATA_FILE}`);
});
