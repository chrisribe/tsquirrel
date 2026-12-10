'use strict';

const express = require('express');
const router = express.Router();

const SITE = 'https://tsquirrel.com';

function dateParts(date) {
  const d = new Date(`${date}T12:00:00Z`);
  const fmt = opts => d.toLocaleDateString('en-US', { timeZone: 'UTC', ...opts });
  return {
    short: fmt({ weekday: 'short', month: 'short', day: 'numeric' }).replace(',', ''), // Thu Dec 10
    weekday: fmt({ weekday: 'short' }),
    long: fmt({ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
  };
}

function digestDescription(digest) {
  const heads = (digest.items || []).slice(0, 3).map(it => it.headline);
  return `What changed on ${dateParts(digest.digest_date).long}: ${heads.join('; ')}.`.slice(0, 300);
}

function renderDigest(res, page) {
  const { digest, prev, next } = page;
  const parts = dateParts(digest.digest_date);
  res.set('Cache-Control', 'public, max-age=300');
  res.render('layout-main', {
    template: 'whats-changed-page',
    pageTitle: `What Changed — ${parts.long} | TSquirrel`,
    pageDescription: digestDescription(digest),
    pageUrl: `${SITE}/whats-changed/${digest.digest_date}`,
    noIndex: false,
    noFollow: false,
    pageData: {
      digest,
      dateLabel: parts.short,
      dateLong: parts.long,
      prev: prev ? { date: prev, label: dateParts(prev).weekday } : null,
      next: next ? { date: next, label: dateParts(next).weekday } : null,
    },
  });
}

function notFound(res) {
  return res.status(404).render('layout-main', {
    template: 'errors/404',
    pageTitle: 'Digest Not Found — TSquirrel',
    pageDescription: 'No published "What changed" digest for this date.',
    noIndex: true,
    pageData: {},
  });
}

router.get('/whats-changed', async (req, res, next) => {
  try {
    const latest = await req.app.get('digestService').getLatestPublished();
    if (!latest) return notFound(res);
    return res.redirect(302, `/whats-changed/${latest.digest_date}`);
  } catch (error) { return next(error); }
});

router.get('/whats-changed/:date', async (req, res, next) => {
  try {
    const page = await req.app.get('digestService').getPublishedPage(req.params.date);
    if (!page) return notFound(res);
    return renderDigest(res, page);
  } catch (error) { return next(error); }
});

module.exports = router;
module.exports.dateParts = dateParts;
