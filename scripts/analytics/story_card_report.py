#!/usr/bin/env python3
"""Story card (CE2) engagement from GA4: do readers actually explore the card?

Uses event names only (no custom dimensions needed):
  story_card_view        card ≥50% on screen (once per page view)
  story_card_explore     reader opened ≥1 box (once per page view)
  story_card_explore_all reader opened every box
  story_card_open        every box open

Usage: python3 scripts/analytics/story_card_report.py --days 7 [--property-id 352935045]
"""
import argparse, json, os, sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ga4_report import fetch_access_token, run_report  # noqa: E402

KEY = os.environ.get("GA4_KEY_PATH", str(Path.home() / ".config/ga4/tsquirrel-service-account.json"))
EVENTS = ["story_card_view", "story_card_explore", "story_card_explore_all", "story_card_open"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--property-id", default=os.getenv("GA4_PROPERTY_ID", "352935045"))
    ap.add_argument("--days", type=int, default=7)
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    token = fetch_access_token(json.load(open(KEY)))
    rep = run_report(token, a.property_id, {
        "dateRanges": [{"startDate": f"{a.days}daysAgo", "endDate": "today"}],
        "dimensions": [{"name": "pagePath"}, {"name": "eventName"}],
        "metrics": [{"name": "eventCount"}],
        "dimensionFilter": {"filter": {"fieldName": "eventName", "inListFilter": {"values": EVENTS}}},
        "limit": 1000,
    })
    per = defaultdict(lambda: dict.fromkeys(EVENTS, 0))
    for r in rep.get("rows") or []:
        path, ev = (d["value"] for d in r["dimensionValues"])
        per[path.split("?")[0]][ev] += int(r["metricValues"][0]["value"])
    tot = dict.fromkeys(EVENTS, 0)
    for v in per.values():
        for k in EVENTS:
            tot[k] += v[k]

    def pct(n, d):
        return f"{(100 * n / d):.0f}%" if d else "—"

    if a.json:
        print(json.dumps({"days": a.days, "totals": tot, "pages": per}, indent=2))
        return
    print(f"Story card engagement, last {a.days} days")
    v = tot["story_card_view"]
    print(f"- Card views: {v}")
    print(f"- Explored (opened ≥1 box): {tot['story_card_explore']} ({pct(tot['story_card_explore'], v)})")
    print(f"- Opened every box: {tot['story_card_explore_all']} ({pct(tot['story_card_explore_all'], v)})")
    print(f"- Box opens per view: {tot['story_card_open'] / v:.2f}" if v else "- Box opens per view: —")
    if not per:
        print("- No story card events yet.")
    for path, c in sorted(per.items(), key=lambda kv: -kv[1]["story_card_view"]):
        print(f"  • https://tsquirrel.com{path} — views {c['story_card_view']}, explored {pct(c['story_card_explore'], c['story_card_view'])}, opens {c['story_card_open']}")


if __name__ == "__main__":
    main()
