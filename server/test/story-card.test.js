'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const { resolveStoryCard, loadStoryCard, normalizeCard } = require('../lib/storyCard');
const ctrl = require('../controllers/ApiStoryCardController');

const box = (i, extra = {}) => ({ label: `L${i}`, value: `V${i}`, question: `Q${i}?`, answer: `A${i} <b>x</b>`, article_ids: [1], ...extra });
const goodCard = { status_label: 'Live', countdown: { date: '2999-01-01', label: 'until x' }, why_now: 'Because.', boxes: [box(1), box(2), box(3), box(4)] };

// Minimal fake pool: story 7 has a card, story 8 an expired countdown, story 5 exists with articles [1,2].
function fakePool() {
  const cards = new Map([
    [7, goodCard],
    [8, { ...goodCard, countdown: { date: '2000-01-01', label: 'old' } }],
  ]);
  const calls = [];
  return {
    cards, calls,
    async query(sql, params) {
      calls.push(sql);
      if (/FROM story_cards c/.test(sql)) {
        const c = cards.get(params[0]);
        return { rows: c ? [{ card: c, sources: [{ id: 1, name: 'BBC' }] }] : [] };
      }
      if (/FROM stories s LEFT JOIN story_articles/.test(sql)) return { rows: params[0] === 5 ? [{ id: 5, ids: [1, 2] }] : [] };
      if (/INSERT INTO story_cards/.test(sql)) { cards.set(params[0], params[1]); return { rowCount: 1 }; }
      if (/DELETE FROM story_cards/.test(sql)) return { rowCount: cards.delete(params[0]) ? 1 : 0 };
      throw new Error(`unexpected sql ${sql}`);
    },
  };
}

async function withMode(mode, fn) {
  const prev = process.env.TSQ_STORY_CARD;
  if (mode === undefined) delete process.env.TSQ_STORY_CARD; else process.env.TSQ_STORY_CARD = mode;
  try { return await fn(); } finally { if (prev === undefined) delete process.env.TSQ_STORY_CARD; else process.env.TSQ_STORY_CARD = prev; }
}

function mockRes() {
  return { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
}

test('flag off by default: no card and no DB query', async () => {
  const pool = fakePool();
  await withMode(undefined, async () => assert.equal(await resolveStoryCard(pool, 7, { card: '1' }), null));
  await withMode('garbage', async () => assert.equal(await resolveStoryCard(pool, 7, { card: '1' }), null));
  assert.equal(pool.calls.length, 0);
});

test('preview mode: only with ?card=1, marks preview (noindex)', async () => {
  const pool = fakePool();
  await withMode('preview', async () => {
    assert.equal(await resolveStoryCard(pool, 7, {}), null);
    const r = await resolveStoryCard(pool, 7, { card: '1' });
    assert.equal(r.preview, true);
    assert.deepEqual(r.card.boxes[0].sourceNames, ['BBC']);
  });
});

test('on mode: card when row exists; none otherwise; DB error never throws', async () => {
  const pool = fakePool();
  await withMode('on', async () => {
    assert.equal((await resolveStoryCard(pool, 7, {})).preview, false);
    assert.equal(await resolveStoryCard(pool, 12345, {}), null);
    assert.equal(await resolveStoryCard({ query: async () => { throw new Error('relation does not exist'); } }, 7, {}), null);
  });
});

test('expired countdown hidden; bad ids rejected', async () => {
  const pool = fakePool();
  assert.equal((await loadStoryCard(pool, 8)).countdown, null);
  assert.equal(await loadStoryCard(pool, 'x'), null);
  assert.equal(await loadStoryCard(pool, -1), null);
});

test('normalizeCard validates shape, lengths, citations, countdown', () => {
  const allowed = new Set([1, 2]);
  assert.ok(normalizeCard(goodCard, allowed).card);
  assert.match(normalizeCard({ boxes: [box(1), box(2)] }, allowed).error, /3-6/);
  assert.match(normalizeCard({ boxes: [box(1), box(2), box(3, { answer: '' })] }, allowed).error, /answer required/);
  assert.match(normalizeCard({ boxes: [box(1), box(2), box(3, { label: 'x'.repeat(41) })] }, allowed).error, /too long/);
  assert.match(normalizeCard({ boxes: [box(1), box(2), box(3, { article_ids: [99] })] }, allowed).error, /99 not attached/);
  assert.match(normalizeCard({ ...goodCard, countdown: { date: 'May 26' } }, allowed).error, /YYYY-MM-DD/);
  const n = normalizeCard({ ...goodCard, extra: 'drop me', boxes: goodCard.boxes.map((b) => ({ ...b, evil: 1 })) }, allowed).card;
  assert.equal(n.extra, undefined);
  assert.equal(n.boxes[0].evil, undefined);
});

test('API: PUT validates + upserts, GET returns, DELETE removes', async () => {
  const pool = fakePool();
  const req = (params, body) => ({ params, body, app: { get: () => pool } });
  let res = mockRes();
  await ctrl.put(req({ id: '999' }, { card: goodCard }), res, assert.fail);
  assert.equal(res.code, 404);
  res = mockRes();
  await ctrl.put(req({ id: '5' }, { card: { boxes: [box(1)] } }), res, assert.fail);
  assert.equal(res.code, 400);
  res = mockRes();
  await ctrl.put(req({ id: '5' }, { card: goodCard, brief_revision: 2, model: 'm' }), res, assert.fail);
  assert.equal(res.code, 200);
  assert.ok(pool.cards.has(5));
  res = mockRes();
  await ctrl.get(req({ id: '5' }), res, assert.fail);
  assert.equal(res.body.card.boxes.length, 4);
  res = mockRes();
  await ctrl.remove(req({ id: '5' }), res, assert.fail);
  assert.equal(res.body.deleted, 1);
});

test('partial renders escaped content, all boxes, hidden answers', async () => {
  const tpl = path.join(__dirname, '..', 'views', 'partials', 'story-card.ejs');
  const card = await loadStoryCard(fakePool(), 7);
  const html = ejs.render(fs.readFileSync(tpl, 'utf8'), { card }, { filename: tpl });
  assert.equal((html.match(/class="tsq-card-q/g) || []).length, 4);
  assert.equal((html.match(/class="tsq-card-ans" id="tsq-ans-\d" hidden/g) || []).length, 4);
  assert.ok(html.includes('A1 &lt;b&gt;x&lt;/b&gt;'));
  assert.ok(!html.includes('<b>x</b>'));
  assert.ok(/data-countdown="2999-01-01"/.test(html));
});
