'use strict';

function serviceFor(req) {
  return req.app.get('digestService');
}

function sendError(res, next, error) {
  if (![400, 404].includes(error.status)) return next(error);
  return res.status(error.status).json({ error: error.message });
}

const ApiDigestController = {
  async get(req, res, next) {
    try {
      const digest = await serviceFor(req).get(req.params.date);
      if (!digest) return res.status(404).json({ error: 'digest not found' });
      return res.json({ ok: true, digest });
    } catch (error) { return sendError(res, next, error); }
  },

  async put(req, res, next) {
    try {
      const digest = await serviceFor(req).upsert(req.params.date, req.body || {});
      return res.json({ ok: true, digest });
    } catch (error) { return sendError(res, next, error); }
  },

  async publish(req, res, next) {
    try {
      const digest = await serviceFor(req).publish(req.params.date);
      return res.json({ ok: true, digest, url: `/whats-changed/${digest.digest_date}` });
    } catch (error) { return sendError(res, next, error); }
  },
};

module.exports = ApiDigestController;
