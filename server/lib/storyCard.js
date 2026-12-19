'use strict';

// CE2 "story card": tappable at-a-glance card generated from a story's Deep Dive.
// Data: Postgres table story_cards (migration 28). Written via PUT /api/v1/stories/:id/card.
// Flag: TSQ_STORY_CARD = off (default) | preview (only with ?card=1, forces noindex) | on.
// Rollback = set flag off.

const LIMITS = { label: 40, value: 60, question: 80, answer: 400 };

function storyCardMode() {
  const v = String(process.env.TSQ_STORY_CARD || 'off').trim().toLowerCase();
  return ['on', 'preview'].includes(v) ? v : 'off';
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

// Validate + normalize an incoming card. allowedArticleIds: Set of article ids attached to the story.
// Returns { card } or { error }.
function normalizeCard(input, allowedArticleIds) {
  const c = input && typeof input === 'object' ? input : {};
  const boxes = Array.isArray(c.boxes) ? c.boxes : [];
  if (boxes.length < 3 || boxes.length > 6) return { error: 'boxes must have 3-6 items' };
  const out = [];
  for (const [i, b] of boxes.entries()) {
    const box = {};
    for (const k of Object.keys(LIMITS)) {
      box[k] = str(b?.[k]);
      if (!box[k]) return { error: `boxes[${i}].${k} required` };
      if (box[k].length > LIMITS[k]) return { error: `boxes[${i}].${k} too long (max ${LIMITS[k]})` };
    }
    const ids = [...new Set((Array.isArray(b.article_ids) ? b.article_ids : []).map(Number).filter(Number.isInteger))];
    if (!ids.length) return { error: `boxes[${i}].article_ids required` };
    const bad = ids.find((id) => !allowedArticleIds.has(id));
    if (bad !== undefined) return { error: `boxes[${i}].article_ids: ${bad} not attached to story` };
    box.article_ids = ids;
    out.push(box);
  }
  let countdown = null;
  if (c.countdown) {
    const date = str(c.countdown.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return { error: 'countdown.date must be YYYY-MM-DD' };
    countdown = { date, label: str(c.countdown.label).slice(0, 60) || 'to go' };
  }
  return {
    card: {
      status_label: str(c.status_label).slice(0, 60) || null,
      why_now: str(c.why_now).slice(0, 300) || null,
      countdown,
      boxes: out,
    },
  };
}

async function loadStoryCard(pool, storyId) {
  const id = Number.parseInt(storyId, 10);
  if (!Number.isFinite(id) || id <= 0) return null;
  const { rows } = await pool.query(`
    SELECT c.card,
           COALESCE(json_agg(json_build_object('id', a.id, 'name', src.name))
                    FILTER (WHERE a.id IS NOT NULL), '[]') AS sources
    FROM story_cards c
    LEFT JOIN story_articles sa ON sa.story_id = c.story_id
    LEFT JOIN articles a ON a.id = sa.article_id
    LEFT JOIN sources src ON src.id = a.source_id
    WHERE c.story_id = $1
    GROUP BY c.story_id, c.card
  `, [id]);
  if (!rows[0]) return null;
  const card = { ...rows[0].card, story_id: id };
  if (!Array.isArray(card.boxes) || card.boxes.length < 3) return null;
  if (card.countdown && Date.parse(`${card.countdown.date}T00:00:00Z`) < Date.now()) card.countdown = null; // expired → hide
  const nameById = new Map(rows[0].sources.map((s) => [Number(s.id), s.name]));
  card.boxes = card.boxes.map((b) => ({
    ...b,
    sourceNames: [...new Set((b.article_ids || []).map((a) => nameById.get(Number(a))).filter(Boolean))],
  }));
  return card;
}

// Returns { card, preview } or null. preview=true means the page must be noindexed.
async function resolveStoryCard(pool, storyId, query = {}) {
  const mode = storyCardMode();
  if (mode === 'off') return null;
  const wantsPreview = ['1', 'true', 'on'].includes(String(query.card || '').toLowerCase());
  if (mode === 'preview' && !wantsPreview) return null;
  try {
    const card = await loadStoryCard(pool, storyId);
    return card ? { card, preview: mode === 'preview' } : null;
  } catch {
    return null; // never break the story page over the card
  }
}

module.exports = { resolveStoryCard, loadStoryCard, normalizeCard, storyCardMode, LIMITS };
