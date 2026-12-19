#!/usr/bin/env python3
"""Generate a CE2 "story card" (tappable status card) from a story's published Deep Dive.

Saves to Postgres via PUT /api/v1/stories/<id>/card (server re-validates).
Grounding rules (reject, don't repair):
  - every box cites >=1 article_id that the Deep Dive facts cite
  - every number in a box value must appear in the Deep Dive text
  - countdown date must appear in the Deep Dive text and be in the future

Usage: generate_story_card.py 1828 1720 [--dry-run] [--force]
       generate_story_card.py --recent-days 7      # all published Deep Dives without a card
"""
import argparse, json, re, sys
from datetime import date, datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import BASE, OR_BASE, QG_MODEL, OR_HTTP_REFERER, OR_CLIENT_TITLE, api_req, get_tokens, append_ledger, utc_now  # noqa: E402


SYSTEM = """You turn a news story's evidence facts into a compact, tappable status card.
Return STRICT JSON:
{"status_label": str (<=40 chars, present-tense state, e.g. "Countdown · regulator drafting rules"),
 "headline": str (<=60 chars, plain noun phrase),
 "countdown": {"date": "YYYY-MM-DD", "label": str (<=40, e.g. "until it takes effect")} | null,
 "why_now": str (<=200 chars, why this matters this week),
 "boxes": [ {"label": str (<=22, uppercase-able), "value": str (<=32, the key fact, terse),
             "question": str (<=40, a reader question ending in ?),
             "answer": str (<=320, plain English, 1-3 sentences),
             "article_ids": [int], "wide": bool} ]}
Rules:
- 4 or 5 boxes. At most one wide box (use it for the most surprising/contrasting fact).
- ONLY use information in the facts. Every number in a value must appear verbatim in the facts.
- article_ids must come from the sources given for the facts you used.
- countdown only for a single upcoming dated milestone stated in the facts; else null.
- No graphic wording (no deaths, injuries detail). Neutral, factual tone. No emojis."""


def fetch(tsq, sid):
    s, story = api_req("GET", f"{BASE}/api/v1/stories/{sid}", token=tsq, timeout=30)
    b, brief = api_req("GET", f"{BASE}/api/v1/stories/{sid}/brief", token=tsq, timeout=30)
    if s != 200 or b != 200:
        raise RuntimeError(f"fetch failed story={s} brief={b}")
    story = story.get("story", story)
    brief = brief.get("brief") or {}
    if brief.get("status") != "published" or not brief.get("facts"):
        raise RuntimeError("no published Deep Dive")
    return story, brief


def nums(text):
    return re.findall(r"\d[\d,.]*\d|\d", text or "")


def validate(card, story, brief):
    errs = []
    facts_text = " ".join([brief.get("introduction") or ""] + [f.get("text") or "" for f in brief["facts"]])
    fact_nums = {n.replace(",", "") for n in nums(facts_text)}
    words = "zero one two three four five six seven eight nine ten eleven twelve".split()
    fact_nums |= {str(i) for i, w in enumerate(words) if re.search(rf"\b{w}\b", facts_text, re.I)}
    allowed = {src["article_id"] for f in brief["facts"] for src in (f.get("sources") or [])}
    boxes = card.get("boxes") or []
    if not 4 <= len(boxes) <= 5:
        errs.append(f"box count {len(boxes)}")
    if sum(1 for b in boxes if b.get("wide")) > 1:
        errs.append("more than one wide box")
    for i, b in enumerate(boxes):
        for k, lim in (("label", 22), ("value", 32), ("question", 40), ("answer", 320)):
            v = str(b.get(k) or "")
            if not v:
                errs.append(f"box{i} missing {k}")
            elif len(v) > lim + 8:  # small slack, model counts loosely
                errs.append(f"box{i} {k} too long ({len(v)})")
        ids = [int(x) for x in (b.get("article_ids") or []) if str(x).isdigit()]
        if not ids or not set(ids) <= allowed:
            errs.append(f"box{i} bad article_ids {b.get('article_ids')}")
        b["article_ids"] = ids
        for n in nums(b.get("value")):
            if n.replace(",", "") not in fact_nums:
                errs.append(f"box{i} ungrounded number {n!r} in value")
    cd = card.get("countdown")
    if cd:
        try:
            d = date.fromisoformat(cd["date"])
            if d <= date.today():
                errs.append("countdown in the past")
            # grounding: the day+year (or month name) must appear in facts
            month = d.strftime("%B")
            if str(d.year) not in facts_text or (month not in facts_text and month[:3] not in facts_text):
                errs.append(f"countdown date {cd['date']} not in facts")
        except Exception:
            errs.append(f"bad countdown {cd}")
    return errs


def build_sources(brief):
    seen = {}
    for f in brief["facts"]:
        for s in f.get("sources") or []:
            seen.setdefault(s["article_id"], {"article_id": s["article_id"], "name": s.get("source_name") or "", "url": s.get("url") or ""})
    return list(seen.values())


def call_model(ork, story, brief, feedback=None):
    user = {"title": story.get("title"), "summary": story.get("summary"), "why_it_matters": story.get("why_it_matters"),
            "introduction": brief.get("introduction"), "today": date.today().isoformat(),
            "facts": [{"heading": f.get("heading"), "text": f.get("text"),
                       "sources": [s["article_id"] for s in (f.get("sources") or [])]} for f in brief["facts"]]}
    if feedback:
        user["previous_attempt_errors"] = feedback
    status, out = api_req("POST", f"{OR_BASE}/chat/completions", token=ork, timeout=90,
                          data={"model": QG_MODEL, "temperature": 0.2, "max_tokens": 1800, "reasoning": {"enabled": False},
                                "response_format": {"type": "json_object"},
                                "messages": [{"role": "system", "content": SYSTEM},
                                             {"role": "user", "content": json.dumps(user, ensure_ascii=False)}]},
                          headers={"HTTP-Referer": OR_HTTP_REFERER, "X-Title": OR_CLIENT_TITLE})
    if status != 200:
        raise RuntimeError(f"model http {status}")
    cost = float((out.get("usage") or {}).get("cost") or 0.0)
    txt = out["choices"][0]["message"]["content"]
    return json.loads(txt[txt.find("{"): txt.rfind("}") + 1]), cost


def has_card(tsq, sid):
    status, _ = api_req("GET", f"{BASE}/api/v1/stories/{sid}/card", token=tsq, timeout=30)
    return status == 200


def recent_brief_story_ids(tsq, days):
    """Published stories in the window that have a published Deep Dive."""
    cutoff = datetime.now(timezone.utc).timestamp() - days * 86400
    recent = []
    for page in range(1, 20):
        status, out = api_req("GET", f"{BASE}/api/v1/stories?status=published&sort=published_at&order=desc&per_page=100&page={page}", token=tsq, timeout=60)
        if status != 200:
            raise RuntimeError(f"list failed {status}")
        rows = out.get("stories") or []
        fresh = [s for s in rows if s.get("published_at") and datetime.fromisoformat(s["published_at"].replace("Z", "+00:00")).timestamp() >= cutoff]
        recent += fresh
        if len(fresh) < len(rows) or not rows:
            break
    ids = []
    for s in recent:
        b, brief = api_req("GET", f"{BASE}/api/v1/stories/{s['id']}/brief", token=tsq, timeout=30)
        if b == 200 and (brief.get("brief") or {}).get("status") == "published":
            ids.append(int(s["id"]))
    return ids


def save(tsq, sid, card, brief_revision):
    body = {"card": {k: card.get(k) for k in ("status_label", "why_now", "countdown", "boxes")},
            "brief_revision": brief_revision, "model": QG_MODEL}
    status, out = api_req("PUT", f"{BASE}/api/v1/stories/{sid}/card", token=tsq, data=body, timeout=30)
    if status != 200:
        raise RuntimeError(f"save failed {status}: {out}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("story_ids", nargs="*", type=int)
    ap.add_argument("--recent-days", type=int, default=0)
    ap.add_argument("--force", action="store_true", help="regenerate even if a card exists")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    tsq, ork = get_tokens()
    ids = list(a.story_ids)
    if a.recent_days:
        ids += [i for i in recent_brief_story_ids(tsq, a.recent_days) if i not in ids]
    if not a.force:
        ids = [i for i in ids if not has_card(tsq, i)]
    a.story_ids = ids
    print(f"{len(ids)} stories to process")
    total, ok = 0.0, 0
    for sid in a.story_ids:
        try:
            story, brief = fetch(tsq, sid)
            card, errs, cost = None, ["not run"], 0.0
            for _attempt in range(2):
                card, c = call_model(ork, story, brief, feedback=errs if _attempt else None)
                cost += c
                errs = validate(card, story, brief)
                if not errs:
                    break
            total += cost
            if errs:
                print(f"#{sid} REJECTED ${cost:.5f}: {errs}")
                continue
            if a.dry_run:
                print(json.dumps(card, ensure_ascii=False, indent=2))
            else:
                save(tsq, sid, card, brief.get("revision"))
            ok += 1
            print(f"#{sid} OK ${cost:.5f} boxes={len(card['boxes'])} countdown={(card.get('countdown') or {}).get('date')} :: {story.get('title')[:60]}")
        except Exception as e:
            print(f"#{sid} ERROR {e}")
    try:
        append_ledger({"ts": utc_now(), "job": "generate_story_card", "model": QG_MODEL, "stories": a.story_ids, "ok": ok, "cost_usd": round(total, 6)})
    except Exception:
        pass
    print(f"done ok={ok}/{len(a.story_ids)} cost=${total:.5f}")


if __name__ == "__main__":
    main()
