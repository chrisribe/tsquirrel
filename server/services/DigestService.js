'use strict';

const DigestDAO = require('../dao/DigestDAO');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const MAX_ITEMS = 7;
const MAX_COMING_UP = 10;

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

function isIsoDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function str(value, field, { max = 400, required = true } = {}) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) {
    if (required) throw badRequest(`${field} is required`);
    return null;
  }
  if (s.length > max) throw badRequest(`${field} must be at most ${max} characters`);
  return s;
}

function normalizeDisagreement(raw, field) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw badRequest(`${field} must be an object or null`);
  const point = str(raw.point, `${field}.point`, { max: 200 });
  const views = Array.isArray(raw.views) ? raw.views : [];
  if (views.length !== 2) throw badRequest(`${field}.views must have exactly 2 entries`);
  const out = views.map((v, i) => ({
    source: str(v && v.source, `${field}.views[${i}].source`, { max: 120 }),
    view: str(v && v.view, `${field}.views[${i}].view`, { max: 300 }),
  }));
  if (out[0].source.toLowerCase() === out[1].source.toLowerCase()) {
    throw badRequest(`${field}.views must name two different sources`);
  }
  return { point, views: out };
}

function normalizeItem(raw, i) {
  const f = `items[${i}]`;
  if (!raw || typeof raw !== 'object') throw badRequest(`${f} must be an object`);
  const slug = str(raw.story_slug, `${f}.story_slug`, { max: 200 });
  if (!SLUG_RE.test(slug)) throw badRequest(`${f}.story_slug is invalid`);
  const sourceCount = Number(raw.source_count);
  if (!Number.isInteger(sourceCount) || sourceCount < 1) throw badRequest(`${f}.source_count must be a positive integer`);
  const changedDate = raw.changed_date == null ? null : raw.changed_date;
  if (changedDate !== null && !isIsoDate(changedDate)) throw badRequest(`${f}.changed_date must be YYYY-MM-DD`);
  return {
    story_slug: slug,
    headline: str(raw.headline, `${f}.headline`, { max: 160 }),
    category: str(raw.category, `${f}.category`, { max: 60 }),
    source_count: sourceCount,
    changed: str(raw.changed, `${f}.changed`, { max: 500 }),
    changed_date: changedDate,
    why_it_matters: str(raw.why_it_matters, `${f}.why_it_matters`, { max: 400 }),
    disagreement: normalizeDisagreement(raw.disagreement, `${f}.disagreement`),
    has_deep_dive: Boolean(raw.has_deep_dive),
  };
}

function normalizeComingUp(raw, i) {
  const f = `coming_up[${i}]`;
  if (!raw || typeof raw !== 'object') throw badRequest(`${f} must be an object`);
  if (!isIsoDate(raw.date)) throw badRequest(`${f}.date must be YYYY-MM-DD`);
  const slug = raw.story_slug == null || raw.story_slug === '' ? null : String(raw.story_slug).trim();
  if (slug && !SLUG_RE.test(slug)) throw badRequest(`${f}.story_slug is invalid`);
  return { date: raw.date, text: str(raw.text, `${f}.text`, { max: 240 }), story_slug: slug };
}

function normalizeDigestInput(body = {}) {
  const items = body.items;
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_ITEMS) {
    throw badRequest(`items must be an array of 1-${MAX_ITEMS} entries`);
  }
  const comingUp = body.coming_up == null ? [] : body.coming_up;
  if (!Array.isArray(comingUp) || comingUp.length > MAX_COMING_UP) {
    throw badRequest(`coming_up must be an array of at most ${MAX_COMING_UP} entries`);
  }
  const normItems = items.map(normalizeItem);
  const slugs = new Set(normItems.map(it => it.story_slug));
  if (slugs.size !== normItems.length) throw badRequest('items must not repeat a story_slug');
  const normComing = comingUp.map(normalizeComingUp).sort((a, b) => a.date.localeCompare(b.date));
  return { items: normItems, comingUp: normComing };
}

function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

class DigestService {
  constructor(pool, { dao } = {}) {
    this.dao = dao || new DigestDAO(pool);
  }

  static assertDate(date) {
    if (!isIsoDate(date)) throw badRequest('date must be YYYY-MM-DD');
    return date;
  }

  async get(date, opts) {
    return this.dao.getByDate(DigestService.assertDate(date), opts);
  }

  async upsert(date, body) {
    DigestService.assertDate(date);
    const { items, comingUp } = normalizeDigestInput(body || {});
    return this.dao.upsert(date, { items, comingUp });
  }

  async publish(date) {
    DigestService.assertDate(date);
    const digest = await this.dao.publish(date);
    if (!digest) {
      const err = new Error('digest not found');
      err.status = 404;
      throw err;
    }
    return digest;
  }

  // Page view model: published digest + nav to neighbouring published days.
  async getPublishedPage(date) {
    if (!isIsoDate(date)) return null;
    const digest = await this.dao.getByDate(date, { publishedOnly: true });
    if (!digest) return null;
    const nav = await this.dao.getNeighbors(date);
    return { digest, prev: nav.prev || null, next: nav.next || null };
  }

  async getLatestPublished() { return this.dao.getLatestPublished(); }
  async listPublished(opts) { return this.dao.listPublished(opts); }
  async listPublishedDates() { return this.dao.listPublishedDates(); }
}

module.exports = DigestService;
module.exports.normalizeDigestInput = normalizeDigestInput;
module.exports.isIsoDate = isIsoDate;
module.exports.addDays = addDays;
