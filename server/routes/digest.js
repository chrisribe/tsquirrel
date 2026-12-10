'use strict';

const express = require('express');
const router = express.Router();

const SITE = 'https://tsquirrel.com';

function xmlEscape(value = '') {
  return String(value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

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

router.get('/whats-changed/rss.xml', async (req, res, next) => {
  try {
    const digests = await req.app.get('digestService').listPublished({ limit: 14 });
    const items = digests.map((d) => {
      const url = `${SITE}/whats-changed/${d.digest_date}`;
      const body = (d.items || []).map(it => `<p><b>${xmlEscape(it.headline)}</b> — ${xmlEscape(it.changed)}</p>`).join('');
      return [
        '  <item>',
        `    <title>${xmlEscape(`What changed — ${dateParts(d.digest_date).long}`)}</title>`,
        `    <link>${url}</link>`,
        `    <guid isPermaLink="true">${url}</guid>`,
        `    <pubDate>${new Date(d.published_at || `${d.digest_date}T12:00:00Z`).toUTCString()}</pubDate>`,
        `    <description>${xmlEscape(body)}</description>`,
        '  </item>',
      ].join('\n');
    });
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
      '<channel>',
      '  <title>TSquirrel — What changed</title>',
      `  <link>${SITE}/whats-changed</link>`,
      `  <atom:link href="${SITE}/whats-changed/rss.xml" rel="self" type="application/rss+xml"/>`,
      '  <description>Daily: the stories that actually moved in the last 24 hours.</description>',
      '  <language>en</language>',
      ...items,
      '</channel>',
      '</rss>',
    ].join('\n');
    res.set('Content-Type', 'application/rss+xml; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=300');
    return res.send(xml);
  } catch (error) { return next(error); }
});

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
