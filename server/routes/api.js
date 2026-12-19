'use strict';

const express = require('express');
const router = express.Router();
const apiTokenAuth = require('../middleware/apiTokenAuthMiddleware');
const apiIdempotency = require('../middleware/apiIdempotencyMiddleware');
const apiStoryController = require('../controllers/ApiStoryController');
const apiStoryCardController = require('../controllers/ApiStoryCardController');
const apiDigestController = require('../controllers/ApiDigestController');

router.use(apiTokenAuth);
router.use(apiIdempotency);

router.get('/me', async (req, res) => {
  res.json({
    ok: true,
    token: req.apiToken,
  });
});

// ── Agent API MVP (paid structured feed) ───────────────────────────────────
router.get('/signals', apiStoryController.listSignalFeed);
router.get('/changes', apiStoryController.listChanges);
router.get('/research-requests', apiStoryController.researchRequests);

router.get('/stories', apiStoryController.list);
router.post('/stories', apiStoryController.create);
router.post('/stories/bulk', apiStoryController.bulkAction);
router.get('/stories/:id', apiStoryController.get);
router.patch('/stories/:id', apiStoryController.patch);
router.delete('/stories/:id', apiStoryController.delete);
router.get('/stories/:storyRef/research-context', apiStoryController.researchContext);
router.get('/stories/:id/brief', apiStoryController.getBrief);
router.get('/stories/:id/card', apiStoryCardController.get);
router.put('/stories/:id/card', apiStoryCardController.put);
router.delete('/stories/:id/card', apiStoryCardController.remove);
router.put('/stories/:id/brief', apiStoryController.putBrief);
router.post('/stories/:id/brief/publish', apiStoryController.publishBrief);
router.post('/stories/:id/research-sources', apiStoryController.registerResearchSource);
router.post('/stories/:id/sources', apiStoryController.addSource);
router.delete('/stories/:id/sources/:articleId', apiStoryController.removeSource);

// ── Suggested sources (Radar-proposed follow-ups awaiting review) ──────────
router.get('/stories/:id/suggestions', apiStoryController.listSuggestions);
router.post('/stories/:id/suggestions/:articleId/accept', apiStoryController.acceptSuggestion);
router.post('/stories/:id/suggestions/:articleId/reject', apiStoryController.rejectSuggestion);

router.post('/stories/:id/feature', apiStoryController.feature);
router.get('/stories/:id/publish-preflight', apiStoryController.publishPreflight);
router.get('/stories/:id/editorial-audit', apiStoryController.editorialAudit);
router.post('/stories/:id/publish', apiStoryController.publish);
router.post('/stories/:id/unpublish', apiStoryController.unpublish);
router.post('/stories/:id/hide', apiStoryController.hide);

// ── Articles access (avoids attach/detach probe workflows) ─────────────────
router.get('/articles/recent', apiStoryController.listRecentArticles);
router.get('/articles/:articleId', apiStoryController.getArticle);

// ── Radar signals access (client-first API) ─────────────────────────────────
router.get('/radar/convergence', apiStoryController.previewConvergence);
router.get('/radar/signals', apiStoryController.listRadarSignals);
router.get('/radar/signals/:signalId', apiStoryController.getRadarSignal);
router.post('/radar/signals/scan', apiStoryController.scanRadarSignals);
router.post('/radar/signals/:signalId/create-story', apiStoryController.createStoryFromSignal);
router.post('/radar/signals/:signalId/dismiss', apiStoryController.dismissSignal);

// ── Daily "What changed" digests ───────────────────────────────────────────
router.get('/digests/:date', apiDigestController.get);
router.put('/digests/:date', apiDigestController.put);
router.post('/digests/:date/publish', apiDigestController.publish);

module.exports = router;
