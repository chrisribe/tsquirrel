'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const path = require('node:path');
const ejs = require('ejs');

const DigestService = require('../services/DigestService');
const { normalizeDigestInput, isIsoDate } = DigestService;
const controller = require('../controllers/ApiDigestController');
const digestRouter = require('../routes/digest');

function item(over = {}) {
  return {
    story_slug: 'fed-hikes-rates-91e379',
    headline: 'Fed Hikes Rates',
    category: 'Business',
    source_count: 3,
    changed: 'On Dec 9, 2026 the Fed raised rates by 0.25 points.',
    changed_date: '2026-12-09',
    why_it_matters: 'Borrowing gets more expensive.',
    ...over,
  };
}

// In-memory DAO with the same contract as DigestDAO.
function memoryDao(seed = []) {
  const rows = new Map(seed.map(r => [r.digest_date, { ...r }]));
  const published = () => [...rows.values()].filter(r => r.status === 'published')
    .sort((a, b) => b.digest_date.localeCompare(a.digest_date));
  return {
    rows,
    async getByDate(date, { publishedOnly = false } = {}) {
      const r = rows.get(date);
      return r && (!publishedOnly || r.status === 'published') ? r : null;
    },
    async upsert(date, { items, comingUp }) {
      const r = rows.get(date) || { digest_date: date, status: 'draft', published_at: null };
      Object.assign(r, { items, coming_up: comingUp, updated_at: new Date() });
      rows.set(date, r);
      return r;
    },
    async publish(date) {
      const r = rows.get(date);
      if (!r) return null;
      r.status = 'published';
      r.published_at ||= new Date('2026-12-10T12:00:00Z');
      return r;
    },
    async getLatestPublished() { return published()[0] || null; },
    async listPublished({ limit = 14 } = {}) { return published().slice(0, limit); },
    async listPublishedDates() { return published(); },
    async getNeighbors(date) {
      const p = published();
      return {
        prev: p.find(r => r.digest_date < date)?.digest_date || null,
        next: [...p].reverse().find(r => r.digest_date > date)?.digest_date || null,
      };
    },
  };
}

// ── validation ───────────────────────────────────────────────────────────

test('isIsoDate accepts real dates only', () => {
  assert.equal(isIsoDate('2026-12-10'), true);
  assert.equal(isIsoDate('2026-02-30'), false);
  assert.equal(isIsoDate('2026-12-10T00:00:00Z'), false);
  assert.equal(isIsoDate('Dec 10'), false);
});

test('normalizeDigestInput accepts a valid digest and sorts coming_up', () => {
  const out = normalizeDigestInput({
    items: [item(), item({ story_slug: 'other-1', disagreement: { point: 'Is it a mistake?', views: [
      { source: 'Cem Karsan, Kai Wealth', view: 'Mistake.' }, { source: 'Michael Rosen', view: 'No choice.' },
    ] } })],
    coming_up: [{ date: '2026-12-20', text: 'B' }, { date: '2026-12-12', text: 'A', story_slug: 'x-1' }],
  });
  assert.equal(out.items.length, 2);
  assert.equal(out.items[0].disagreement, null);
  assert.equal(out.items[1].disagreement.views.length, 2);
  assert.deepEqual(out.comingUp.map(c => c.date), ['2026-12-12', '2026-12-20']);
});

test('normalizeDigestInput rejects bad shapes', () => {
  const bad = [
    {},
    { items: [] },
    { items: Array.from({ length: 8 }, (_, i) => item({ story_slug: `s-${i}` })) },
    { items: [item({ headline: '' })] },
    { items: [item({ why_it_matters: undefined })] },
    { items: [item({ source_count: 0 })] },
    { items: [item({ story_slug: 'Bad Slug' })] },
    { items: [item({ changed_date: '12/09/2026' })] },
    { items: [item(), item()] },
    { items: [item()], coming_up: [{ date: '2026-13-01', text: 'x' }] },
    { items: [item({ disagreement: { point: 'p', views: [{ source: 'A', view: 'x' }] } })] },
    { items: [item({ disagreement: { point: 'p', views: [{ source: 'A', view: 'x' }, { source: 'a', view: 'y' }] } })] },
    { items: [item({ disagreement: { point: 'p', views: [{ source: '', view: 'x' }, { source: 'B', view: 'y' }] } })] },
  ];
  for (const body of bad) {
    assert.throws(() => normalizeDigestInput(body), e => e.status === 400, JSON.stringify(body).slice(0, 120));
  }
});

// ── service ──────────────────────────────────────────────────────────────

test('service upserts draft, publishes, and keeps published on re-upsert', async () => {
  const dao = memoryDao();
  const svc = new DigestService(null, { dao });
  const d = await svc.upsert('2026-12-10', { items: [item()] });
  assert.equal(d.status, 'draft');
  assert.equal(await svc.getPublishedPage('2026-12-10'), null);
  const p = await svc.publish('2026-12-10');
  assert.equal(p.status, 'published');
  await svc.upsert('2026-12-10', { items: [item({ headline: 'Edited' })] });
  assert.equal((await svc.get('2026-12-10')).status, 'published');
});

test('service publish of a missing digest is 404; bad date is 400', async () => {
  const svc = new DigestService(null, { dao: memoryDao() });
  await assert.rejects(svc.publish('2026-12-10'), e => e.status === 404);
  await assert.rejects(svc.upsert('20261210', { items: [item()] }), e => e.status === 400);
});

// ── API controller ───────────────────────────────────────────────────────

function mockRes() {
  return {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

function reqFor(svc, params, body) {
  return { params, body, app: { get: () => svc } };
}

test('API PUT validates and upserts; GET 404s when missing; publish returns url', async () => {
  const svc = new DigestService(null, { dao: memoryDao() });
  let res = mockRes();
  await controller.get(reqFor(svc, { date: '2026-12-10' }), res, assert.fail);
  assert.equal(res.statusCode, 404);

  res = mockRes();
  await controller.put(reqFor(svc, { date: '2026-12-10' }, { items: [] }), res, assert.fail);
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await controller.put(reqFor(svc, { date: '2026-12-10' }, { items: [item()] }), res, assert.fail);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.digest.status, 'draft');

  res = mockRes();
  await controller.publish(reqFor(svc, { date: '2026-12-10' }), res, assert.fail);
  assert.equal(res.body.url, '/whats-changed/2026-12-10');

  res = mockRes();
  await controller.publish(reqFor(svc, { date: 'nope' }), res, assert.fail);
  assert.equal(res.statusCode, 400);
});

// ── public routes ────────────────────────────────────────────────────────

const seed = [
  { digest_date: '2026-12-08', status: 'published', items: [item()], coming_up: [], published_at: new Date('2026-12-08T12:00:00Z') },
  { digest_date: '2026-12-09', status: 'draft', items: [item()], coming_up: [] },
  { digest_date: '2026-12-10', status: 'published', items: [item({ disagreement: { point: 'Mistake?', views: [{ source: 'A Co', view: 'yes' }, { source: 'B Co', view: 'no' }] }, has_deep_dive: true })],
    coming_up: [{ date: '2026-12-17', text: 'Fed minutes', story_slug: null }], published_at: new Date('2026-12-10T12:00:00Z') },
];

function startApp(dao) {
  const app = express();
  app.set('digestService', new DigestService(null, { dao }));
  // Render only the page template (layout needs globals set up in server.js).
  app.use((req, res, next) => {
    res.render = (_layout, locals) => {
      ejs.renderFile(path.join(__dirname, '../views', `${locals.template}.ejs`), { pageData: locals.pageData }, (err, html) => {
        if (err) return next(err);
        res.type('html').send(`<title>${locals.pageTitle}</title><link rel="canonical" href="${locals.pageUrl || ''}">${html}`);
      });
    };
    next();
  });
  app.use('/', digestRouter);
  return new Promise(resolve => {
    const server = app.listen(0, () => resolve(server));
  });
}

async function get(server, p) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    http.get({ port, path: p }, (res) => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

test('public digest routes: latest redirect, published-only, prev/next, rss', async (t) => {
  const server = await startApp(memoryDao(seed));
  t.after(() => server.close());

  const latest = await get(server, '/whats-changed');
  assert.equal(latest.status, 302);
  assert.equal(latest.headers.location, '/whats-changed/2026-12-10');

  const page = await get(server, '/whats-changed/2026-12-10');
  assert.equal(page.status, 200);
  assert.match(page.body, /<title>What Changed — Thursday, December 10, 2026 \| TSquirrel<\/title>/);
  assert.match(page.body, /canonical" href="https:\/\/tsquirrel.com\/whats-changed\/2026-12-10"/);
  assert.match(page.body, /href="\/whats-changed\/2026-12-08" rel="prev">← Tue/); // skips draft 12-09
  assert.doesNotMatch(page.body, /rel="next"/);
  assert.match(page.body, /Where they differ/);
  assert.match(page.body, /#dig-deeper/);
  assert.match(page.body, /Fed minutes/);

  const older = await get(server, '/whats-changed/2026-12-08');
  assert.match(older.body, /href="\/whats-changed\/2026-12-10" rel="next">Thu →/);
  assert.doesNotMatch(older.body, /Where they differ/);

  assert.equal((await get(server, '/whats-changed/2026-12-09')).status, 404); // draft
  assert.equal((await get(server, '/whats-changed/not-a-date')).status, 404);

  const rss = await get(server, '/whats-changed/rss.xml');
  assert.equal(rss.status, 200);
  assert.match(rss.headers['content-type'], /rss\+xml/);
  assert.equal((rss.body.match(/<item>/g) || []).length, 2);
});

test('/whats-changed 404s when nothing is published', async (t) => {
  const server = await startApp(memoryDao());
  t.after(() => server.close());
  assert.equal((await get(server, '/whats-changed')).status, 404);
});
