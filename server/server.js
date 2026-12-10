'use strict';

const express = require('express');
const { Pool } = require('pg');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execSync } = require('child_process');

function hashAssetFiles() {
  const assetPaths = [
    path.join(__dirname, 'static', 'css', 'styles.css'),
    path.join(__dirname, 'static', 'css', 'pico.min.css'),
    path.join(__dirname, 'static', 'js', 'analytics.js'),
    path.join(__dirname, 'static', 'js', 'htmx.min.js'),
    path.join(__dirname, 'static', 'js', 'feed-load-cycle.js'),
    path.join(__dirname, 'static', 'js', 'nav-menu.js'),
  ];
  const h = crypto.createHash('sha1');
  let added = 0;
  for (const p of assetPaths) {
    try {
      h.update(fs.readFileSync(p));
      added += 1;
    } catch (_) {
      // Ignore missing files; we still hash what exists.
    }
  }
  if (added > 0) return h.digest('hex').slice(0, 12);
  return null;
}

function resolveAssetVersion() {
  const assetsHash = hashAssetFiles();
  if (assetsHash) return assetsHash;

  if (process.env.ASSET_VERSION) return String(process.env.ASSET_VERSION).trim();
  const ciCommit = process.env.GIT_COMMIT || process.env.RENDER_GIT_COMMIT || process.env.RAILWAY_GIT_COMMIT_SHA;
  if (ciCommit) return String(ciCommit).trim().slice(0, 12);
  try {
    const sha = execSync('git rev-parse --short HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    if (sha) return sha;
  } catch (_) {}
  return Date.now().toString();
}

function envBool(name, fallback = false) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(raw).trim().toLowerCase());
}

const ASSET_VERSION = resolveAssetVersion();

async function startServer() {
  const app = express();

  // DB connection with retry
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  let connected = false, retries = 10;
  while (!connected && retries > 0) {
    try {
      await pool.query('SELECT 1');
      connected = true;
      console.log('Database connected');
    } catch (err) {
      console.log(`DB retry... ${--retries} left`);
      if (retries > 0) await new Promise(r => setTimeout(r, 2000));
      else throw err;
    }
  }

  const { runMigrations } = require('./services/MigrationService');
  await runMigrations(pool);

  // Middleware
  app.set('trust proxy', 1);

  // Canonical host redirect: collapse www → apex to avoid duplicate indexing.
  const publicUrl = String(process.env.PUBLIC_URL || 'https://tsquirrel.com').trim();
  let canonicalHost = 'tsquirrel.com';
  try {
    canonicalHost = new URL(publicUrl).hostname || canonicalHost;
  } catch (_) {}
  app.use((req, res, next) => {
    const host = String(req.hostname || '').toLowerCase();
    const targetHost = String(canonicalHost || '').toLowerCase();
    if (host && targetHost && host === `www.${targetHost}`) {
      return res.redirect(301, `https://${targetHost}${req.originalUrl}`);
    }
    return next();
  });

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use('/static', express.static(path.join(__dirname, 'static')));
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.set('pool', pool);
  const StoryAdminService = require('./services/StoryAdminService');
  app.set('storyAdminService', new StoryAdminService(pool));
  const SourceAdminService = require('./services/SourceAdminService');
  app.set('sourceAdminService', new SourceAdminService(pool));
  const TokenService = require('./services/TokenService');
  app.set('tokenService', new TokenService(pool));
  const SignalService = require('./services/SignalService');
  app.set('signalService', new SignalService(pool));
  const ApiStoryService = require('./services/ApiStoryService');
  app.set('apiStoryService', new ApiStoryService(pool));
  const DigestService = require('./services/DigestService');
  app.set('digestService', new DigestService(pool));

  // Auth/session services
  const authService = require('./services/authService');
  authService.initialize(pool);

  const SessionService = require('./services/SessionService');
  const sessionService = new SessionService(pool);
  await sessionService.initialize(app);
  app.use(require('./middleware/sessionMiddleware'));
  app.use(require('./middleware/responseHandler'));

  // Security headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Public traffic shield (fast-fail junk probes + anonymous throttling)
  const { botShield } = require('./middleware/botShield');
  app.use(botShield);

  // Category display helpers available in every template
  const { catMeta, catLabel, displaySourceName, plainText, secureUrl } = require('./lib/display');
  app.locals.catMeta = catMeta;
  app.locals.catLabel = catLabel;
  app.locals.displaySourceName = displaySourceName;
  app.locals.plainText = plainText;
  app.locals.secureUrl = secureUrl;

  // Inject globals into all views
  app.use(async (req, res, next) => {
    res.locals.assetVersion = ASSET_VERSION;
    res.locals.googleAnalyticsId = process.env.GOOGLE_ANALYTICS_ID || '';
    res.locals.googleAdsenseClient = process.env.GOOGLE_ADSENSE_CLIENT || (process.env.NODE_ENV === 'production' ? 'ca-pub-2362186025233604' : '');
    res.locals.googleAdsenseHomeEnabled = envBool('GOOGLE_ADSENSE_HOME_ENABLED', true);
    res.locals.googleAdsenseHomeFeedSlot = String(process.env.GOOGLE_ADSENSE_HOME_FEED_SLOT || '').trim();
    res.locals.nutsToday = 0;
    res.locals.currentPath = req.path;
    res.locals.currentCategory = typeof req.query?.category === 'string' ? req.query.category : null;
    if (!req.path.startsWith('/api') && !req.path.startsWith('/static')) {
      try {
        const { rows } = await pool.query(
          "SELECT COUNT(*)::int AS n FROM stories WHERE created_at > NOW() - INTERVAL '24 hours'"
        );
        res.locals.nutsToday = rows[0]?.n || 0;
      } catch (_) { /* non-fatal — header just shows 0 */ }
    }
    next();
  });

  // Health check
  app.get('/health', (req, res) => res.json({ status: 'ok', ts: new Date().toISOString() }));
  app.get('/robots.txt', (req, res) => res.sendFile(path.join(__dirname, 'static', 'robots.txt')));
  app.get('/ads.txt', (req, res) => res.sendFile(path.join(__dirname, 'static', 'ads.txt')));

  // Routes
  app.use('/auth', require('./routes/auth'));
  app.use('/admin', require('./routes/admin'));
  app.use('/api/v1', require('./routes/api'));
  app.use('/', require('./routes/digest'));
  app.use('/', require('./routes/web'));

  // Error handlers
  app.use((err, req, res, next) => {
    console.error(err.stack);

    if (req.path.startsWith('/api/')) {
      const status = err.status || err.statusCode || 500;
      return res.status(status).json({ error: err.message || 'internal server error' });
    }

    return res.status(500).render('layout-main', {
      template: 'errors/general-error',
      pageTitle: 'Error — TSquirrel',
      pageData: { error: 'Something went wrong' },
      googleAnalyticsId: '',
      assetVersion: ASSET_VERSION,
      nutsToday: 0,
    });
  });
  app.use((req, res) => {
    res.status(404).render('layout-main', {
      template: 'errors/404',
      pageTitle: '404 — TSquirrel',
      pageData: {},
    });
  });

  // Start cron
  if (process.env.NODE_ENV !== 'test') {
    const { startCron } = require('./services/CronService');
    startCron(pool);
  }

  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`TSquirrel listening on :${port}`));
}

startServer().catch(err => {
  console.error('Failed to start:', err);
  process.exit(1);
});
