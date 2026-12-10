'use strict';

// Daily "What changed" digests. digest_date is returned as a YYYY-MM-DD string
// (to_char) so no timezone shifting happens between Postgres and JS.
const COLS = `id, to_char(digest_date, 'YYYY-MM-DD') AS digest_date, status, items, coming_up,
  created_at, updated_at, published_at`;

class DigestDAO {
  constructor(pool) {
    this.pool = pool;
  }

  async getByDate(date, { publishedOnly = false } = {}) {
    const { rows } = await this.pool.query(
      `SELECT ${COLS} FROM daily_digests WHERE digest_date = $1 ${publishedOnly ? "AND status = 'published'" : ''}`,
      [date]
    );
    return rows[0] || null;
  }

  // Upsert content. Editing a published digest keeps it published.
  async upsert(date, { items, comingUp }) {
    const { rows } = await this.pool.query(
      `INSERT INTO daily_digests (digest_date, items, coming_up)
       VALUES ($1, $2::jsonb, $3::jsonb)
       ON CONFLICT (digest_date) DO UPDATE
         SET items = EXCLUDED.items, coming_up = EXCLUDED.coming_up, updated_at = NOW()
       RETURNING ${COLS}`,
      [date, JSON.stringify(items), JSON.stringify(comingUp)]
    );
    return rows[0];
  }

  async publish(date) {
    const { rows } = await this.pool.query(
      `UPDATE daily_digests
         SET status = 'published', published_at = COALESCE(published_at, NOW()), updated_at = NOW()
       WHERE digest_date = $1
       RETURNING ${COLS}`,
      [date]
    );
    return rows[0] || null;
  }

  async getLatestPublished() {
    const { rows } = await this.pool.query(
      `SELECT ${COLS} FROM daily_digests WHERE status = 'published' ORDER BY digest_date DESC LIMIT 1`
    );
    return rows[0] || null;
  }

  async listPublished({ limit = 14 } = {}) {
    const { rows } = await this.pool.query(
      `SELECT ${COLS} FROM daily_digests WHERE status = 'published' ORDER BY digest_date DESC LIMIT $1`,
      [limit]
    );
    return rows;
  }

  async listPublishedDates() {
    const { rows } = await this.pool.query(
      `SELECT to_char(digest_date, 'YYYY-MM-DD') AS digest_date, updated_at
       FROM daily_digests WHERE status = 'published' ORDER BY digest_date DESC`
    );
    return rows;
  }

  async getNeighbors(date) {
    const { rows } = await this.pool.query(
      `SELECT
         (SELECT to_char(MAX(digest_date), 'YYYY-MM-DD') FROM daily_digests
           WHERE status = 'published' AND digest_date < $1) AS prev,
         (SELECT to_char(MIN(digest_date), 'YYYY-MM-DD') FROM daily_digests
           WHERE status = 'published' AND digest_date > $1) AS next`,
      [date]
    );
    return rows[0] || { prev: null, next: null };
  }
}

module.exports = DigestDAO;
