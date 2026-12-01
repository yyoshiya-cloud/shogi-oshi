import dotenv from 'dotenv';
dotenv.config({ path: ['.env.local', '.env'], quiet: true });
import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import http from 'http';
import zlib from 'zlib';
import {
  initDatabase,
  closeDatabase,
  isTursoActive,
  isRemoteTursoConfigured,
  getStorageBackendInfo,
  getAllPlayers,
  getAllMatches,
  getAllMatchArchives,
  getNameHistory,
  getBootstrapBundle,
} from './src/db/index';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Ensure HMR is disabled in AI Studio dev server environment
process.env.DISABLE_HMR = 'true';

async function startServer() {
  // Initialize active DB backend (Turso Cloud or local libSQL file)
  let dbReady = true;
  let dbInitError: string | null = null;
  try {
    await initDatabase();
  } catch (err: any) {
    dbReady = false;
    dbInitError = err?.message || 'Database initialization failed';
    console.error('[DB Init Error]', dbInitError);
  }

  const app = express();
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  app.use(express.json({ limit: '60mb' }));

  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
  });

  app.get('/api/health', async (req, res) => {
    const backend = getStorageBackendInfo();
    res.json({
      success: true,
      dbReady,
      ...(dbInitError ? { dbInitError } : {}),
      backend: backend.mode,
      backendLabel: backend.label,
      tursoConfigured: isTursoActive(),
      tursoUrlConfigured: isRemoteTursoConfigured(),
      tursoAuthTokenConfigured: Boolean(process.env.TURSO_AUTH_TOKEN && process.env.TURSO_AUTH_TOKEN.trim()),
    });
  });

  // =========================================================================
  // PUBLIC READ-ONLY DATABASE ENDPOINTS (将棋推し活アプリ 表画面データ取得元)
  // =========================================================================

  const sendJsonMaybeGzip = (req: express.Request, res: express.Response, payload: unknown) => {
    const jsonStr = JSON.stringify(payload);
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    if (jsonStr.length > 65536 && acceptEncoding.includes('gzip')) {
      zlib.gzip(Buffer.from(jsonStr, 'utf-8'), (err, compressed) => {
        if (err || !compressed) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.send(jsonStr);
          return;
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.send(compressed);
      });
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(jsonStr);
  };

  app.get('/api/db/bootstrap', async (req, res) => {
    try {
      const bundle = await getBootstrapBundle();
      if (!bundle.fallback) {
        dbReady = true;
        dbInitError = null;
      }
      sendJsonMaybeGzip(req, res, {
        success: true,
        players: bundle.players,
        matches: bundle.matches,
        fiscalResults: bundle.fiscalResults,
        nameHistory: bundle.nameHistory,
        overview: bundle.overview,
        ...(bundle.fallback ? { fallback: true } : {}),
      });
    } catch (error: any) {
      dbReady = false;
      dbInitError = error?.message || 'Failed to load DB bootstrap';
      console.error('Error in /api/db/bootstrap:', error);
      res.status(500).json({ success: false, error: dbInitError });
    }
  });

  app.get('/api/db/players', async (req, res) => {
    try {
      const [players, nameHistory] = await Promise.all([getAllPlayers(), getNameHistory()]);
      res.json({ success: true, count: players.length, players, nameHistory });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error?.message || 'Failed to query players' });
    }
  });

  app.get('/api/db/matches', async (req, res) => {
    try {
      const matches = await getAllMatches();
      res.json({ success: true, count: matches.length, matches });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error?.message || 'Failed to query matches' });
    }
  });

  app.get('/api/db/results', async (req, res) => {
    try {
      const fiscalYear = req.query.fiscalYear ? parseInt(String(req.query.fiscalYear), 10) : undefined;
      const month = req.query.month ? String(req.query.month).trim() : undefined;
      const data = await getAllMatchArchives(fiscalYear, month);
      if (month) {
        return res.json({ success: true, month, results: data[month] || [] });
      }
      sendJsonMaybeGzip(req, res, { success: true, data });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error?.message || 'Failed to query match archives' });
    }
  });

  app.get('/api/db/name-history', async (req, res) => {
    try {
      const history = await getNameHistory();
      res.json({ success: true, count: history.length, history });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error?.message || 'Failed to query name history' });
    }
  });

  app.get('/api/shogidb/search', (req, res) => {
    const q = (req.query.q as string) || '';
    const cleanQ = q.replace(/[\s\u3000※＊\*]/g, ' ').trim();
    const targetUrl = `https://shogidb2.com/search?q=${encodeURIComponent(cleanQ)}`;
    res.json({ success: true, query: cleanQ, targetUrl });
  });

  // Secure Image Proxy for official Shogi Federation & LPSA player profile photos
  app.get('/api/proxy/image', async (req, res) => {
    try {
      const targetUrl = req.query.url as string;
      if (!targetUrl) {
        return res.status(400).send('Missing url parameter');
      }
      const parsed = new URL(targetUrl);
      if (
        !parsed.hostname.endsWith('shogi.or.jp') &&
        !parsed.hostname.endsWith('joshi-shogi.com')
      ) {
        return res.status(403).send('Forbidden host');
      }

      const imgRes = await fetch(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Referer: `${parsed.protocol}//${parsed.hostname}/`,
        },
      });

      if (!imgRes.ok) {
        return res.status(imgRes.status).send('Failed to fetch upstream image');
      }

      const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      const arrayBuffer = await imgRes.arrayBuffer();
      res.send(Buffer.from(arrayBuffer));
    } catch (err: any) {
      console.error('Error proxying image:', err);
      res.status(500).send('Error proxying image');
    }
  });

  // Explicit handlers for service workers: force immediate unregistration and cache clearing
  const selfDestroyingSw = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.registration.unregister())
      .then(() => self.clients.matchAll({ type: 'window' }))
      .then((clients) => clients.forEach((c) => { if (c.url && 'navigate' in c) c.navigate(c.url); }))
  );
});
self.addEventListener('fetch', (e) => e.respondWith(fetch(e.request)));
`;
  app.get(['/sw.js', '/dev-sw.js', '/registerSW.js', /workbox-.*\.js$/], (req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.send(selfDestroyingSw);
  });

  const httpServer = http.createServer(app);

  // Setup Vite in Dev mode or serve static files in Production
  const distPath = path.resolve(__dirname, 'dist');
  const isProduction = process.env.NODE_ENV === 'production';

  if (isProduction) {
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const backendInfo = getStorageBackendInfo();
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT} (DB: ${backendInfo.label})`);
  });

  const gracefulShutdown = (signal: string) => {
    console.log(`[Server] Received ${signal}, closing database cleanly...`);
    closeDatabase();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('beforeExit', () => {
    closeDatabase();
  });
}

startServer();
