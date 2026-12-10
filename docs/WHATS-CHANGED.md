# What changed — daily digest

A daily page listing ~5 published stories that actually moved in the last 24 hours.

- Public: `/whats-changed` (302 to latest published day), `/whats-changed/YYYY-MM-DD` (published only, else 404), `/whats-changed/rss.xml` (last 14 published days).
- Published digest days are listed in `/sitemap.xml`. The homepage shows a "Today: What changed →" link when a digest is published.
- Storage: `daily_digests` table (migration 27): `digest_date` (unique), `status` (`draft`|`published`), `items` JSONB, `coming_up` JSONB, timestamps.

## Item shape

```json
{
  "story_slug": "fed-hikes-rates-91e379",
  "headline": "Fed Hikes Rates, Signals More Increases in 2027",
  "category": "Business",
  "source_count": 3,
  "changed": "On Dec 9, the Federal Reserve raised rates by a quarter point ...",
  "changed_date": "2026-12-09",
  "why_it_matters": "One plain sentence.",
  "disagreement": null,
  "has_deep_dive": true
}
```

`disagreement` is `null` or `{ "point": str, "views": [{ "source", "view" }, { "source", "view" }] }`. It needs exactly 2 views with different named sources.
`coming_up` items are `{ "date": "YYYY-MM-DD", "text": str, "story_slug": str|null }`.
The server checks: 1-7 items, required fields, real ISO dates, no repeated slugs, and at most 10 `coming_up` entries.

## API (Bearer API token, same as `/api/v1/stories`)

| Method | Path | Effect |
|---|---|---|
| GET  | `/api/v1/digests/:date` | Return the digest (draft or published) |
| PUT  | `/api/v1/digests/:date` | Create or replace `items` and `coming_up`. A new digest is a draft. Editing a published digest keeps it published. |
| POST | `/api/v1/digests/:date/publish` | Publish the digest. Returns 404 if no digest exists for that date. |

## Generator

`scripts/quality_gate/run_whats_changed_daily.py` uses only the REST API and OpenRouter.

1. **Select stories.** Takes published stories with `updated_at` in the last 24h, excluding Weather and Horoscope. A story qualifies only if it has at least 2 sources and at least 1 source article fetched in the window. Qualifying stories are ranked by heat. The script keeps the top 5 and holds extra stories in reserve to replace rejected ones.
2. **Call the model.** Makes one OpenRouter call per story (`deepseek/deepseek-v4-flash`, reasoning disabled, JSON output, temperature 0.2). The prompt includes today's date, the story's `published_at`, and the source text (`fetch_context` and `fetch_fulltext`).
3. **Check each item.** These guards run after the model call:
   - **Dates.** An item is dropped if its "changed" text has a date more than 60 days before the story's `published_at`, a date in the future, or a year more than 5 years ahead. A "coming up" entry is removed if its date is in the past.
   - **Numbers.** Every number in "changed" must appear in the source text. Plain years and dates are not checked.
   - **Disagreement.** Kept only if it has 2 distinct named sources, and never for generic sources such as "critics".

```bash
cd scripts/quality_gate
python3 run_whats_changed_daily.py --self-test            # validator checks, no network
TSQ_ENV_PATH=/path/.env python3 run_whats_changed_daily.py --dry-run   # print JSON only
TSQ_ENV_PATH=/path/.env python3 run_whats_changed_daily.py --publish   # PUT + publish today (UTC)
python3 run_whats_changed_daily.py --date 2026-12-10 --publish
```

The script exits with code 2 if no items pass the guards.

## Cron (suggested)

The script runs once a day after the morning ingest. A dry-run costs about $0.001 in OpenRouter usage.

```
30 11 * * *  cd /opt/tsquirrel/scripts/quality_gate && TSQ_ENV_PATH=/opt/tsquirrel/.env python3 run_whats_changed_daily.py --publish >> /var/log/tsq-whats-changed.log 2>&1
```

## Deploy notes

Migration 27 creates `daily_digests` automatically when the server starts. Until a digest is published, `/whats-changed` returns 404 and the homepage link stays hidden.
