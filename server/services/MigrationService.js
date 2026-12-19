/**
 * MigrationService — TSquirrel
 * Tracks versions in schema_migrations. Idempotent DDL (IF NOT EXISTS).
 */

const migrations = [
  {
    version: 1,
    description: 'Baseline — sessions + secrets',
    up: async (pool) => {
      console.log('Migration 1: Baseline schema marked');
    }
  },
  {
    version: 2,
    description: 'News schema — sources, articles, stories',
    up: async (pool) => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS sources (
          id SERIAL PRIMARY KEY,
          name VARCHAR(100) NOT NULL,
          slug VARCHAR(100) UNIQUE NOT NULL,
          url VARCHAR(500) NOT NULL,
          feed_url VARCHAR(500),
          type VARCHAR(20) DEFAULT 'rss',
          active BOOLEAN DEFAULT TRUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS articles (
          id SERIAL PRIMARY KEY,
          source_id INTEGER REFERENCES sources(id),
          external_id VARCHAR(255),
          title TEXT NOT NULL,
          url TEXT NOT NULL,
          published_at TIMESTAMP,
          fetched_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(source_id, external_id)
        )
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_articles_published ON articles(published_at DESC)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_articles_source ON articles(source_id)`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS stories (
          id SERIAL PRIMARY KEY,
          title TEXT NOT NULL,
          slug VARCHAR(255) UNIQUE NOT NULL,
          summary TEXT,
          category VARCHAR(50),
          tags TEXT[],
          sentiment NUMERIC(3,2),
          heat_score INTEGER DEFAULT 0,
          image_url TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          is_featured BOOLEAN DEFAULT FALSE
        )
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_stories_created ON stories(created_at DESC)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_stories_heat ON stories(heat_score DESC)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_stories_category ON stories(category)`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS story_articles (
          story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE,
          article_id INTEGER REFERENCES articles(id) ON DELETE CASCADE,
          PRIMARY KEY (story_id, article_id)
        )
      `);
      console.log('Migration 2: News schema created');
    }
  },
  {
    version: 3,
    description: 'Seed default sources',
    up: async (pool) => {
      await pool.query(`
        INSERT INTO sources (name, slug, url, feed_url, type) VALUES
          ('Hacker News',    'hackernews',  'https://news.ycombinator.com',  NULL,                                                  'hn'),
          ('BBC News',       'bbc',         'https://www.bbc.com/news',      'https://feeds.bbci.co.uk/news/rss.xml',               'rss'),
          ('Reuters',        'reuters',     'https://www.reuters.com',       'https://feeds.reuters.com/reuters/topNews',           'rss'),
          ('The Guardian',   'guardian',    'https://www.theguardian.com',   'https://www.theguardian.com/world/rss',               'rss'),
          ('Ars Technica',   'arstechnica', 'https://arstechnica.com',       'https://feeds.arstechnica.com/arstechnica/index',     'rss'),
          ('TechCrunch',     'techcrunch',  'https://techcrunch.com',        'https://techcrunch.com/feed/',                        'rss')
        ON CONFLICT (slug) DO NOTHING
      `);
      console.log('Migration 3: Default sources seeded');
    }
  },
  {
    version: 4,
    description: 'Legacy articles — 65 original tsquirrel.com indexed URLs',
    up: async (pool) => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS legacy_articles (
          id INTEGER PRIMARY KEY,
          slug VARCHAR(300) UNIQUE NOT NULL,
          title TEXT NOT NULL,
          description TEXT,
          source_url TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      // Insert all 65 legacy articles
      const fs = require('fs');
      const path = require('path');
      const sql = fs.readFileSync(path.join(__dirname, '../../db/03-legacy.sql'), 'utf8');
      // Run only the INSERT portion (skip the CREATE TABLE which we already ran)
      const insertPart = sql.split('INSERT INTO')[1];
      if (insertPart) {
        await pool.query('INSERT INTO' + insertPart);
      }
      console.log('Migration 4: Legacy articles table + 65 rows seeded');
    }
  },
  {
    version: 5,
    description: 'Add stories.squirrel_take — editorial one-liner',
    up: async (pool) => {
      await pool.query(`ALTER TABLE stories ADD COLUMN IF NOT EXISTS squirrel_take TEXT`);
      console.log('Migration 5: stories.squirrel_take added');
    }
  },
  {
    version: 6,
    description: 'Users table — admin auth (user_session/session_secrets already exist from 01-init.sql)',
    up: async (pool) => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id SERIAL PRIMARY KEY,
          username VARCHAR(60) UNIQUE NOT NULL,
          password VARCHAR(255) NOT NULL,
          email VARCHAR(254) UNIQUE NOT NULL,
          role VARCHAR(20) DEFAULT 'user',
          status VARCHAR(20) DEFAULT 'active',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_users_status ON users(status)`);
      console.log('Migration 6: users table created');
    }
  },
  {
    version: 7,
    description: 'Seed Google Trends CA source (type trends)',
    up: async (pool) => {
      await pool.query(`
        INSERT INTO sources (name, slug, url, feed_url, type) VALUES
          ('Google Trends (Canada)', 'google-trends-ca', 'https://trends.google.com/trending?geo=CA', NULL, 'trends')
        ON CONFLICT (slug) DO NOTHING
      `);
      console.log('Migration 7: Google Trends CA source seeded');
    }
  },
  {
    version: 8,
    description: 'Story publishing lifecycle — status/author/published_at + api_tokens; hide existing auto-generated stories',
    up: async (pool) => {
      await pool.query(`
        ALTER TABLE stories
          ADD COLUMN IF NOT EXISTS status       VARCHAR(20) DEFAULT 'draft',
          ADD COLUMN IF NOT EXISTS author_type  VARCHAR(20),
          ADD COLUMN IF NOT EXISTS author_id    TEXT,
          ADD COLUMN IF NOT EXISTS published_at TIMESTAMP
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_stories_status_published ON stories(status, published_at DESC)`);
      // Cutover: existing auto-generated stories were never human-reviewed → hide them.
      // (Nothing unreviewed stays live. Publish the good ones from /admin/stories.)
      await pool.query(`UPDATE stories SET status = 'hidden' WHERE status IS NULL OR status = 'draft'`);
      // Revocable per-agent API tokens (for future /api/v1 external contributors).
      await pool.query(`
        CREATE TABLE IF NOT EXISTS api_tokens (
          id         SERIAL PRIMARY KEY,
          label      VARCHAR(100) NOT NULL,
          token_hash VARCHAR(255) NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          revoked_at TIMESTAMP
        )
      `);
      console.log('Migration 8: story lifecycle columns + api_tokens; existing stories hidden');
    }
  },
  {
    version: 9,
    description: 'Add articles.description — captured from RSS description/summary for search + disambiguation in admin picker',
    up: async (pool) => {
      await pool.query(`ALTER TABLE articles ADD COLUMN IF NOT EXISTS description TEXT`);
      console.log('Migration 9: articles.description added');
    }
  },
  {
    version: 10,
    description: 'Limit active sources for initial testing (keep hackernews + bbc, deactivate the rest); ingest is now hourly-scale not every 30min',
    up: async (pool) => {
      await pool.query(`
        UPDATE sources SET active = FALSE
        WHERE slug NOT IN ('hackernews', 'bbc')
      `);
      console.log('Migration 10: deactivated all sources except hackernews + bbc for initial testing');
    }
  },
  {
    version: 11,
    description: 'Radar signals table (convergence detector output) + re-activate sources for cross-source detection',
    up: async (pool) => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS signals (
          id          SERIAL PRIMARY KEY,
          detector    VARCHAR(30) NOT NULL,
          topic       TEXT NOT NULL,
          strength    INTEGER NOT NULL DEFAULT 0,
          evidence    JSONB,
          status      VARCHAR(20) NOT NULL DEFAULT 'new',
          story_id    INTEGER REFERENCES stories(id) ON DELETE SET NULL,
          fired_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          expires_at  TIMESTAMP
        )
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_signals_status ON signals(status, fired_at DESC)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_signals_topic ON signals(topic)`);
      // Radar needs multiple active sources to detect cross-source convergence —
      // re-activate the sources migration 10 turned off for initial testing.
      await pool.query(`
        UPDATE sources SET active = TRUE
        WHERE slug IN ('hackernews', 'bbc', 'guardian', 'arstechnica', 'techcrunch', 'google-trends-ca')
      `);
      console.log('Migration 11: signals table created, sources re-activated for radar');
    }
  },
  {
    version: 12,
    description: 'Article image_url — hotlink thumbnails captured from feed payloads (no extra HTTP)',
    up: async (pool) => {
      await pool.query(`ALTER TABLE articles ADD COLUMN IF NOT EXISTS image_url TEXT`);
      console.log('Migration 12: articles.image_url added');
    }
  },
  {
    version: 13,
    description: 'API token usage tracking + lookup indexes',
    up: async (pool) => {
      await pool.query(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMP`);
      await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_api_tokens_active ON api_tokens(revoked_at)`);
      console.log('Migration 13: api_tokens.last_used_at + hash/active indexes');
    }
  },
  {
    version: 14,
    description: 'Add stories.why_it_matters — the plus-value one-liner distinct from the summary',
    up: async (pool) => {
      await pool.query(`ALTER TABLE stories ADD COLUMN IF NOT EXISTS why_it_matters TEXT`);
      console.log('Migration 14: stories.why_it_matters added');
    }
  },
  {
    version: 15,
    description: 'Add stories.needs_review — flags a published story when Radar auto-attaches new follow-up sources',
    up: async (pool) => {
      await pool.query(`ALTER TABLE stories ADD COLUMN IF NOT EXISTS needs_review BOOLEAN DEFAULT FALSE`);
      await pool.query(`ALTER TABLE stories ADD COLUMN IF NOT EXISTS needs_review_at TIMESTAMP`);
      console.log('Migration 15: stories.needs_review + needs_review_at added');
    }
  },
  {
    version: 16,
    description: 'Add story_source_suggestions — Radar proposes follow-up sources for editor review instead of auto-attaching',
    up: async (pool) => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS story_source_suggestions (
          id SERIAL PRIMARY KEY,
          story_id INTEGER REFERENCES stories(id) ON DELETE CASCADE,
          article_id INTEGER REFERENCES articles(id) ON DELETE CASCADE,
          reason TEXT,
          status VARCHAR(20) NOT NULL DEFAULT 'pending', -- pending | accepted | rejected
          created_at TIMESTAMP DEFAULT NOW(),
          resolved_at TIMESTAMP,
          UNIQUE (story_id, article_id)
        )
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_suggestions_story_status ON story_source_suggestions(story_id, status)`);
      console.log('Migration 16: story_source_suggestions table created');
    }
  },
  {
    version: 17,
    description: 'Legacy archive images — add legacy_articles.image_url + image_status',
    up: async (pool) => {
      await pool.query(`ALTER TABLE legacy_articles ADD COLUMN IF NOT EXISTS image_url TEXT`);
      await pool.query(`ALTER TABLE legacy_articles ADD COLUMN IF NOT EXISTS image_status VARCHAR(20) DEFAULT 'pending'`);
      await pool.query(`UPDATE legacy_articles SET image_status = 'pending' WHERE image_status IS NULL`);
      console.log('Migration 17: legacy_articles.image_url + image_status added');
    }
  },
  {
    version: 18,
    description: 'API idempotency ledger for mutation request replay safety',
    up: async (pool) => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS api_request_idempotency (
          id SERIAL PRIMARY KEY,
          request_fingerprint TEXT NOT NULL UNIQUE,
          token_id INTEGER REFERENCES api_tokens(id) ON DELETE SET NULL,
          method VARCHAR(10) NOT NULL,
          route_path TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          response_status INTEGER NOT NULL,
          response_body JSONB,
          created_at TIMESTAMP DEFAULT NOW()
        )
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_api_request_idempotency_created_at ON api_request_idempotency(created_at DESC)`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_api_request_idempotency_token_id ON api_request_idempotency(token_id)`);
      console.log('Migration 18: api_request_idempotency ledger created');
    }
  },
  {
    version: 19,
    description: 'Story slug redirects table for SEO-safe slug backfills',
    up: async (pool) => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS story_slug_redirects (
          id SERIAL PRIMARY KEY,
          story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
          old_slug VARCHAR(255) NOT NULL UNIQUE,
          created_at TIMESTAMP DEFAULT NOW()
        )
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_story_slug_redirects_story_id ON story_slug_redirects(story_id)`);
      console.log('Migration 19: story_slug_redirects table created');
    }
  },
  {
    version: 20,
    description: 'Agent API monetization primitives — token plans/quotas + daily usage ledger',
    up: async (pool) => {
      await pool.query(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS plan VARCHAR(40) DEFAULT 'internal'`);
      await pool.query(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS monthly_quota INTEGER`);
      await pool.query(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS api_token_usage_daily (
          token_id INTEGER NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
          day DATE NOT NULL,
          request_count INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (token_id, day)
        )
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_api_token_usage_daily_day ON api_token_usage_daily(day DESC)`);
      console.log('Migration 20: api token plan/quota columns + usage ledger created');
    }
  },
  {
    version: 21,
    description: 'Legacy R&D brief fields on stories',
    up: async (pool) => {
      await pool.query(`ALTER TABLE stories ADD COLUMN IF NOT EXISTS rd_brief_markdown TEXT`);
      await pool.query(`ALTER TABLE stories ADD COLUMN IF NOT EXISTS rd_brief_generated_at TIMESTAMP`);
      await pool.query(`ALTER TABLE stories ADD COLUMN IF NOT EXISTS rd_brief_model VARCHAR(120)`);
      console.log('Migration 21: legacy stories R&D brief fields added');
    }
  },
  {
    version: 22,
    description: 'Rename old premium_* R&D columns to neutral rd_* names',
    up: async (pool) => {
      await pool.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'stories' AND column_name = 'premium_rd_brief_markdown'
          ) AND NOT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'stories' AND column_name = 'rd_brief_markdown'
          ) THEN
            ALTER TABLE stories RENAME COLUMN premium_rd_brief_markdown TO rd_brief_markdown;
          END IF;
        END $$;
      `);
      await pool.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'stories' AND column_name = 'premium_rd_generated_at'
          ) AND NOT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'stories' AND column_name = 'rd_brief_generated_at'
          ) THEN
            ALTER TABLE stories RENAME COLUMN premium_rd_generated_at TO rd_brief_generated_at;
          END IF;
        END $$;
      `);
      await pool.query(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'stories' AND column_name = 'premium_rd_model'
          ) AND NOT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'stories' AND column_name = 'rd_brief_model'
          ) THEN
            ALTER TABLE stories RENAME COLUMN premium_rd_model TO rd_brief_model;
          END IF;
        END $$;
      `);
      console.log('Migration 22: ensured neutral rd_* story brief columns');
    }
  },
  {
    version: 23,
    description: 'Reconcile Agent API quota schema after migration-number collision',
    up: async (pool) => {
      await pool.query(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS plan VARCHAR(40) DEFAULT 'internal'`);
      await pool.query(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS monthly_quota INTEGER`);
      await pool.query(`ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS api_token_usage_daily (
          token_id INTEGER NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
          day DATE NOT NULL,
          request_count INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (token_id, day)
        )
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_api_token_usage_daily_day ON api_token_usage_daily(day DESC)`);
      console.log('Migration 23: agent API quota schema reconciled');
    }
  },
  {
    version: 24,
    description: 'Cited story briefs with explicit review lifecycle',
    up: async (pool) => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS story_briefs (
          story_id INTEGER PRIMARY KEY REFERENCES stories(id) ON DELETE CASCADE,
          introduction TEXT NOT NULL,
          status VARCHAR(20) NOT NULL DEFAULT 'draft'
            CHECK (status IN ('draft', 'published')),
          revision INTEGER NOT NULL DEFAULT 1,
          reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          reviewed_at TIMESTAMP,
          created_at TIMESTAMP NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMP NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS story_brief_facts (
          id SERIAL PRIMARY KEY,
          story_id INTEGER NOT NULL REFERENCES story_briefs(story_id) ON DELETE CASCADE,
          position INTEGER NOT NULL CHECK (position >= 1),
          heading TEXT,
          text TEXT NOT NULL,
          UNIQUE (story_id, position)
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS story_brief_fact_sources (
          fact_id INTEGER NOT NULL REFERENCES story_brief_facts(id) ON DELETE CASCADE,
          article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE RESTRICT,
          PRIMARY KEY (fact_id, article_id)
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_story_brief_fact_sources_article
        ON story_brief_fact_sources(article_id)
      `);
      await pool.query(`ALTER TABLE stories DROP COLUMN IF EXISTS rd_brief_markdown`);
      await pool.query(`ALTER TABLE stories DROP COLUMN IF EXISTS rd_brief_generated_at`);
      await pool.query(`ALTER TABLE stories DROP COLUMN IF EXISTS rd_brief_model`);
      console.log('Migration 24: cited story briefs added; obsolete generated-brief columns removed');
    }
  },
  {
    version: 25,
    description: 'Reader requests for deeper story research',
    up: async (pool) => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS story_research_requests (
          story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
          reader_hash CHAR(64) NOT NULL,
          requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (story_id, reader_hash)
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_story_research_requests_requested_at
        ON story_research_requests(requested_at DESC)
      `);
    }
  },
  {
    version: 26,
    description: 'Brief review proposals and research submission state',
    up: async (pool) => {
      await pool.query(`
        ALTER TABLE story_briefs
          ADD COLUMN IF NOT EXISTS proposed_summary TEXT,
          ADD COLUMN IF NOT EXISTS summary_base TEXT,
          ADD COLUMN IF NOT EXISTS editor_note TEXT,
          ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ
      `);
    }
  },
  {
    version: 27,
    description: 'Daily "What changed" digests',
    up: async (pool) => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS daily_digests (
          id SERIAL PRIMARY KEY,
          digest_date DATE NOT NULL UNIQUE,
          status VARCHAR(16) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
          items JSONB NOT NULL DEFAULT '[]'::jsonb,
          coming_up JSONB NOT NULL DEFAULT '[]'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          published_at TIMESTAMPTZ
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_daily_digests_published
        ON daily_digests(digest_date DESC) WHERE status = 'published'
      `);
    }
  },
  {
    version: 28,
    description: 'Story cards (tappable at-a-glance card per story)',
    up: async (pool) => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS story_cards (
          story_id       INTEGER PRIMARY KEY REFERENCES stories(id) ON DELETE CASCADE,
          card           JSONB NOT NULL,
          brief_revision INTEGER,
          model          TEXT,
          created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
    }
  },
  // Future migrations go here
];

async function runMigrations(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      description TEXT NOT NULL,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const result = await pool.query('SELECT MAX(version) as version FROM schema_migrations');
  const currentVersion = result.rows[0]?.version || 0;
  const pending = migrations.filter(m => m.version > currentVersion);

  if (pending.length === 0) {
    console.log(`DB schema up to date (v${currentVersion})`);
    return;
  }

  console.log(`Running ${pending.length} migration(s)…`);
  for (const migration of pending) {
    console.log(`  → v${migration.version}: ${migration.description}`);
    try {
      await migration.up(pool);
      await pool.query(
        'INSERT INTO schema_migrations (version, description) VALUES ($1, $2)',
        [migration.version, migration.description]
      );
      console.log(`  ✅ v${migration.version} done`);
    } catch (err) {
      console.error(`  ❌ v${migration.version} failed:`, err.message);
      throw err;
    }
  }
  console.log('All migrations complete');
}

module.exports = { runMigrations, migrations };
