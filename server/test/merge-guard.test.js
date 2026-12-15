'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sharedNames, isGrabBagTitle, decideAttach } = require('../lib/mergeGuard');
const SignalService = require('../services/SignalService');
const { guardSuggestions } = require('../services/RadarService');

// Real bad merges from the last-7-days scan: [story title, wrongly attached article].
const BAD_MERGES = [
  ['Pereira Eyes Heavyweight Title After UFC 335 Win', 'Fury v Joshua - heavyweight title fight predictions'],
  ['Vibe-Coding Startup Anything Shuts Down After $100M Valuation', 'Pentagon prepares to pull troops from Europe if US government shuts down'],
  ['Vibe-Coding Startup Anything Shuts Down After $100M Valuation', 'Zagreb airport shuts down after bomb threat'],
  ['London Sushi Spot Sells Out Faster Than Glastonbury', 'Not sold out: Bobcat playoff tickets still available'],
  ['Belgian Woman Escapes Prison by Swapping Clothes', 'Deadly Drinks: Who Killed Greta & Arno?'],
  ['Supreme Court Weighs Arizona Voter Purge Laws', 'Utah supreme court to weigh reviving Gabby Petito wrongful death lawsuit'],
];

// Same event worded differently: must still match on names.
const SAME_EVENT = [
  ["Colombian President's Helicopter Targeted", 'Colombia president says his helicopter targeted'],
  ['Apricot Kernel Poisoning Hospitalises Two', 'Apricot kernel poisoning: woman fell ill after eating seeds'],
  ['Pereira Eyes Heavyweight Title After UFC 335 Win', 'Alex Pereira calls for heavyweight title shot after UFC 335 knockout'],
];

test('name overlap: unrelated articles sharing a generic phrase share no names', () => {
  for (const [story, article] of BAD_MERGES) {
    assert.deepEqual(sharedNames(article, [story]), [], `${article} vs ${story}`);
  }
});

test('name overlap: same event worded differently shares a name', () => {
  for (const [story, article] of SAME_EVENT) {
    assert.ok(sharedNames(article, [story]).length > 0, `${article} vs ${story}`);
  }
  assert.ok(sharedNames('Colombia president says his helicopter targeted', ['Colombian President\'s Helicopter Targeted']).includes('colomb'));
});

test('name overlap: attached source titles count as story context', () => {
  const story = ['Belgian Woman Escapes Prison by Swapping Clothes', 'Inmate in Bruges walks out wearing visitor clothes'];
  assert.ok(sharedNames('Bruges prison guards suspended after escape', story).includes('brug'));
});

test('grab-bag title validator', () => {
  assert.equal(isGrabBagTitle('Police Probe Multiple Cases Across UK and India'), true);
  assert.equal(isGrabBagTitle('Six Months: Two Very Different Stories: Lottery Win and Bolton Sentence'), true);
  assert.equal(isGrabBagTitle('Two Stories of Survival From the Floods'), true);
  assert.equal(isGrabBagTitle('Pereira Eyes Heavyweight Title After UFC 335 Win'), false);
  assert.equal(isGrabBagTitle('Two Climbers Rescued on Everest'), false);
  assert.equal(isGrabBagTitle('Colombian President\'s Helicopter Targeted'), false);
});

const silent = () => {};

test('decideAttach: name overlap attaches without calling the LLM', async () => {
  let calls = 0;
  const ask = async () => { calls += 1; return { same_event: false }; };
  const d = await decideAttach('Colombia president says his helicopter targeted', ["Colombian President's Helicopter Targeted"], { ask, log: silent });
  assert.equal(d.attach, true);
  assert.equal(d.reason, 'name_overlap');
  assert.equal(calls, 0);
});

test('decideAttach: no overlap asks the LLM and follows its answer', async () => {
  const no = await decideAttach(BAD_MERGES[0][1], [BAD_MERGES[0][0]], { ask: async () => ({ same_event: false, cost: 0.00005 }), log: silent });
  assert.equal(no.attach, false);
  assert.equal(no.reason, 'llm_different_event');
  const yes = await decideAttach('After $100M valuation, the startup closes', ['Vibe-Coding Startup Anything Shuts Down'], { ask: async () => ({ same_event: true }), log: silent });
  assert.equal(yes.attach, true);
  assert.equal(yes.reason, 'llm_same_event');
});

test('decideAttach: LLM failure without name overlap does not attach', async () => {
  const d = await decideAttach(BAD_MERGES[1][1], [BAD_MERGES[1][0]], { ask: async () => { throw new Error('boom'); }, log: silent });
  assert.equal(d.attach, false);
  assert.match(d.reason, /^llm_error/);
});

test('decideAttach: logs every decision', async () => {
  const lines = [];
  await decideAttach(BAD_MERGES[2][1], [BAD_MERGES[2][0]], { ask: async () => ({ same_event: false }), log: (l) => lines.push(l) });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /\[MergeGuard\] REJECT/);
});

test('SignalService._guardEvidence keeps only articles about the lead event', async () => {
  const svc = Object.create(SignalService.prototype);
  const articles = [
    { id: 1, title: 'Pereira eyes heavyweight title after UFC 335 win' },
    { id: 2, title: 'Fury v Joshua - heavyweight title fight predictions' },
    { id: 3, title: 'Alex Pereira calls for heavyweight title shot' },
  ];
  const decide = (title, ctx) => decideAttach(title, ctx, { ask: async () => ({ same_event: false }), log: silent });
  const kept = await svc._guardEvidence(articles, { decide });
  assert.deepEqual(kept.map(a => a.id), [1, 3]);
});

test('RadarService.guardSuggestions drops unrelated follow-ups', async () => {
  const titles = {
    10: 'Pereira Eyes Heavyweight Title After UFC 335 Win',
    11: 'Alex Pereira wins at UFC 335',
    20: 'Fury v Joshua - heavyweight title fight predictions',
    21: 'Pereira wants heavyweight belt next',
  };
  const dao = { getArticlesByIds: async (ids) => ids.map(id => ({ id, title: titles[id] })) };
  const story = { id: 1, title: titles[10], attached_ids: [11] };
  const decide = (title, ctx) => decideAttach(title, ctx, { ask: async () => ({ same_event: false }), log: silent });
  assert.deepEqual(await guardSuggestions(dao, story, [20, 21], { decide }), [21]);
});
