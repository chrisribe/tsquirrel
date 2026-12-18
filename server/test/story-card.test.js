'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ejs = require('ejs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsq-card-'));
process.env.TSQ_STORY_CARD_DIR = dir;
const { resolveStoryCard, loadStoryCard } = require('../lib/storyCard');

const box = (i, extra = {}) => ({ label: `L${i}`, value: `V${i}`, question: `Q${i}?`, answer: `A${i} <b>x</b>`, article_ids: [1], ...extra });
fs.writeFileSync(path.join(dir, '7.json'), JSON.stringify({
  story_id: 7, status_label: 'Live', countdown: { date: '2999-01-01', label: 'until x' }, why_now: 'Because.',
  boxes: [box(1), box(2), box(3), box(4, { wide: true })], sources: [{ article_id: 1, name: 'BBC' }],
}));
fs.writeFileSync(path.join(dir, '8.json'), JSON.stringify({ story_id: 8, countdown: { date: '2000-01-01', label: 'old' }, boxes: [box(1), box(2), box(3)] }));
fs.writeFileSync(path.join(dir, '9.json'), JSON.stringify({ story_id: 99, boxes: [box(1), box(2), box(3)] }));
fs.writeFileSync(path.join(dir, '10.json'), '{not json');

function withMode(mode, fn) {
  const prev = process.env.TSQ_STORY_CARD;
  if (mode === undefined) delete process.env.TSQ_STORY_CARD; else process.env.TSQ_STORY_CARD = mode;
  try { return fn(); } finally { if (prev === undefined) delete process.env.TSQ_STORY_CARD; else process.env.TSQ_STORY_CARD = prev; }
}

test('flag off by default: never shows a card', () => {
  withMode(undefined, () => assert.equal(resolveStoryCard(7, { card: '1' }), null));
  withMode('garbage', () => assert.equal(resolveStoryCard(7, { card: '1' }), null));
});

test('preview mode: only with ?card=1, and marks preview (noindex)', () => {
  withMode('preview', () => {
    assert.equal(resolveStoryCard(7, {}), null);
    const r = resolveStoryCard(7, { card: '1' });
    assert.equal(r.preview, true);
    assert.equal(r.card.boxes[0].sourceNames[0], 'BBC');
  });
});

test('on mode: shows for stories with a card file, not preview', () => {
  withMode('on', () => {
    assert.equal(resolveStoryCard(7, {}).preview, false);
    assert.equal(resolveStoryCard(12345, {}), null);
  });
});

test('bad files are ignored; expired countdown is hidden', () => {
  assert.equal(loadStoryCard(9), null, 'story_id mismatch');
  assert.equal(loadStoryCard(10), null, 'invalid json');
  assert.equal(loadStoryCard('../7'), null, 'path traversal');
  assert.equal(loadStoryCard(8).countdown, null);
});

test('partial renders escaped content, all boxes, hidden answers', () => {
  const tpl = path.join(__dirname, '..', 'views', 'partials', 'story-card.ejs');
  const html = ejs.render(fs.readFileSync(tpl, 'utf8'), { card: loadStoryCard(7) }, { filename: tpl });
  assert.equal((html.match(/class="tsq-card-q/g) || []).length, 4);
  assert.equal((html.match(/class="tsq-card-ans" id="tsq-ans-\d" hidden/g) || []).length, 4);
  assert.ok(html.includes('A1 &lt;b&gt;x&lt;/b&gt;'), 'answer escaped');
  assert.ok(!html.includes('<b>x</b>'));
  assert.ok(/class="tsq-card-q wide"/.test(html));
  assert.ok(/data-countdown="2999-01-01"/.test(html));
});

test('layout: regular boxes pair up, wide go last, odd regular becomes wide', () => {
  const c = loadStoryCard(7); // 3 regular + 1 wide → 2 regular + 2 wide
  assert.deepEqual(c.boxes.map((b) => Boolean(b.wide)), [false, false, true, true]);
  assert.equal(c.boxes[3].label, 'L4');
});
