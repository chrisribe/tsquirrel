'use strict';

const { normalizeCard, loadStoryCard } = require('../lib/storyCard');

function parseId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isFinite(id) && id > 0 ? id : null;
}

module.exports = {
  async get(req, res, next) {
    try {
      const id = parseId(req.params.id);
      if (id === null) return res.status(400).json({ error: 'invalid story id' });
      const card = await loadStoryCard(req.app.get('pool'), id);
      if (!card) return res.status(404).json({ error: 'no card' });
      return res.json({ ok: true, card });
    } catch (error) { return next(error); }
  },

  async put(req, res, next) {
    try {
      const pool = req.app.get('pool');
      const id = parseId(req.params.id);
      if (id === null) return res.status(400).json({ error: 'invalid story id' });
      const { rows } = await pool.query(
        'SELECT s.id, COALESCE(array_agg(sa.article_id) FILTER (WHERE sa.article_id IS NOT NULL), \'{}\') AS ids FROM stories s LEFT JOIN story_articles sa ON sa.story_id = s.id WHERE s.id = $1 GROUP BY s.id',
        [id],
      );
      if (!rows[0]) return res.status(404).json({ error: 'story not found' });
      const { card, error } = normalizeCard(req.body?.card, new Set(rows[0].ids.map(Number)));
      if (error) return res.status(400).json({ error, code: 'story_card_invalid' });
      const briefRevision = Number.isInteger(req.body?.brief_revision) ? req.body.brief_revision : null;
      const model = typeof req.body?.model === 'string' ? req.body.model.slice(0, 120) : null;
      await pool.query(`
        INSERT INTO story_cards (story_id, card, brief_revision, model)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (story_id) DO UPDATE
          SET card = EXCLUDED.card, brief_revision = EXCLUDED.brief_revision, model = EXCLUDED.model, updated_at = NOW()
      `, [id, card, briefRevision, model]);
      return res.json({ ok: true, story_id: id, boxes: card.boxes.length });
    } catch (error) { return next(error); }
  },

  async remove(req, res, next) {
    try {
      const id = parseId(req.params.id);
      if (id === null) return res.status(400).json({ error: 'invalid story id' });
      const { rowCount } = await req.app.get('pool').query('DELETE FROM story_cards WHERE story_id = $1', [id]);
      return res.json({ ok: true, deleted: rowCount });
    } catch (error) { return next(error); }
  },
};
