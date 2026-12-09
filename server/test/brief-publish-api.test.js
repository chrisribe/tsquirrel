'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ApiStoryService = require('../services/ApiStoryService');
const controller = require('../controllers/ApiStoryController');

function apiServiceWith(stories) {
  const service = Object.create(ApiStoryService.prototype);
  service.stories = stories;
  return service;
}

test('API brief publish passes revision and summary decision, with no reviewer', async () => {
  let received;
  const service = apiServiceWith({
    async getById(id) { return { id }; },
    async publishBrief(storyId, opts) { received = { storyId, ...opts }; return { status: 'published', revision: 3 }; },
  });
  const brief = await service.publishBrief(42, { expectedRevision: 3, summaryDecision: 'keep' });
  assert.equal(brief.status, 'published');
  assert.deepEqual(received, { storyId: 42, expectedRevision: 3, reviewedBy: null, summaryDecision: 'keep' });
});

test('API brief publish returns undefined for a missing story', async () => {
  const service = apiServiceWith({
    async getById() { return null; },
    async publishBrief() { throw new Error('must not be called'); },
  });
  assert.equal(await service.publishBrief(999, { expectedRevision: 1 }), undefined);
});

function mockRes() {
  return {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

test('controller publishes and returns the brief', async () => {
  const svc = { async publishBrief(id, o) { return { story_id: id, status: 'published', revision: o.expectedRevision }; } };
  const res = mockRes();
  await controller.publishBrief({ params: { id: '7' }, body: { expected_revision: 2 }, app: { get: () => svc } }, res, assert.fail);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, brief: { story_id: 7, status: 'published', revision: 2 } });
});

test('controller rejects a bad story id', async () => {
  const res = mockRes();
  await controller.publishBrief({ params: { id: 'abc' }, body: {}, app: { get: () => ({}) } }, res, assert.fail);
  assert.equal(res.statusCode, 400);
});

test('controller maps a stale revision to 409 with its code', async () => {
  const svc = { async publishBrief() {
    const e = new Error('brief revision changed'); e.status = 409; e.code = 'stale_brief_revision'; throw e;
  } };
  const res = mockRes();
  await controller.publishBrief({ params: { id: '5' }, body: { expected_revision: 1 }, app: { get: () => svc } }, res, assert.fail);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'stale_brief_revision');
});
