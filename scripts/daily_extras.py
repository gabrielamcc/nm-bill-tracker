"""
Daily extras for the bill tracker:
  1. New Mexico legislative news headlines  -> data/news.json
  2. Talking points for and against every bill -> data/talking-points.json
     (Key Watch bills use the most careful model and refresh on every new action;
      other bills use a fast, very cheap model and refresh when their status changes.)

GitHub runs this automatically (see .github/workflows/daily-extras.yml).

News works with no setup. Talking points and the news summary need one
secret: ANTHROPIC_API_KEY (from console.anthropic.com). Without it, the
script still saves the news headlines and skips the AI parts.

Cost is very low: about a tenth of a cent per bill with the fast model.
"""

import email.utils
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
DATA = os.path.join(ROOT, "data")
KEY_MODEL = os.environ.get("CLAUDE_KEY_MODEL", "claude-sonnet-5-5")   # Key Watch bills: most careful
ALL_MODEL = os.environ.get("CLAUDE_ALL_MODEL", "claude-haiku-5-5")    # every other bill: fast and very cheap
MAX_PER_RUN = int(os.environ.get("MAX_PER_RUN", "400"))
WORKERS = 4
API_KEY = os.environ.get("ANTHROPIC_API_KEY", "").strip()
UA = {"User-Agent": "Mozilla/5.0 (nm-bill-tracker)"}

NEWS_FEEDS = [
    "https://news.google.com/rss/search?q=%22New+Mexico+Legislature%22+when:3d&hl=en-US&gl=US&ceid=US:en",
    "https://news.google.com/rss/search?q=%22New+Mexico%22+(legislator+OR+lawmakers+OR+Roundhouse+OR+%22legislative+session%22)+when:3d&hl=en-US&gl=US&ceid=US:en",
    "https://news.google.com/rss/search?q=%22Lujan+Grisham%22+bill+when:3d&hl=en-US&gl=US&ceid=US:en",
    "https://sourcenm.com/feed/",
]


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def read_json(name, default):
    try:
        with open(os.path.join(DATA, name), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(name, obj):
    with open(os.path.join(DATA, name), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)


def fetch(url, timeout=40):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


# ---------------- news ----------------

def parse_feed(raw, default_source):
    items = []
    root = ET.fromstring(raw)
    for it in root.iter("item"):
        title = (it.findtext("title") or "").strip()
        link = (it.findtext("link") or "").strip()
        pub = it.findtext("pubDate") or ""
        src_el = it.find("source")
        source = (src_el.text if src_el is not None and src_el.text else default_source).strip()
        # Google News titles end with " - Source"
        if source and title.endswith(" - " + source):
            title = title[: -len(" - " + source)]
        try:
            when = email.utils.parsedate_to_datetime(pub).astimezone(timezone.utc)
        except (TypeError, ValueError):
            when = None
        if title and link:
            items.append({
                "title": html.unescape(title),
                "source": html.unescape(source),
                "url": link,
                "date": when.strftime("%Y-%m-%dT%H:%M:%SZ") if when else "",
            })
    return items


RELEVANT = re.compile(r"legislat|lawmaker|roundhouse|senate|house|bill|governor|lujan grisham|session|committee|santa fe|new mexico", re.I)


def get_news():
    seen, articles = set(), []
    cutoff = datetime.now(timezone.utc) - timedelta(days=4)
    for url in NEWS_FEEDS:
        try:
            source = "Source NM" if "sourcenm" in url else "News"
            for a in parse_feed(fetch(url), source):
                key = re.sub(r"[^a-z0-9]", "", a["title"].lower())[:70]
                if key in seen or not RELEVANT.search(a["title"]):
                    continue
                if a["date"] and datetime.strptime(a["date"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc) < cutoff:
                    continue
                seen.add(key)
                articles.append(a)
        except Exception as err:  # one bad feed shouldn't stop the rest
            print(f"  Couldn't read a news feed ({err}).")
        time.sleep(1)
    articles.sort(key=lambda a: a["date"], reverse=True)
    return articles[:30]


# ---------------- Claude ----------------

def ask_claude(prompt, max_tokens=1500, model=None):
    body = json.dumps({
        "model": model or KEY_MODEL,
        "max_tokens": max_tokens,
        "messages": [{"role": "user", "content": prompt}],
    }).encode("utf-8")
    req = urllib.request.Request("https://api.anthropic.com/v1/messages", data=body, headers={
        "x-api-key": API_KEY,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
    })
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            return "".join(part.get("text", "") for part in data.get("content", []))
        except urllib.error.HTTPError as err:
            msg = err.read().decode("utf-8", "replace")[:300]
            if err.code in (429, 500, 502, 503, 529):
                print(f"  Claude busy ({err.code}); retrying...")
                time.sleep(20 * (attempt + 1))
                continue
            raise RuntimeError(f"Claude API error {err.code}: {msg}")
    raise RuntimeError("Claude API kept failing.")


def json_from(text):
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        raise ValueError("No JSON in answer")
    return json.loads(m.group(0))


def news_summary(articles):
    if not articles:
        return ""
    lines = "\n".join(f"- {a['title']} ({a['source']}, {a['date'][:10]})" for a in articles[:20])
    prompt = (
        "These are today's news headlines about New Mexico state government and the Legislature.\n"
        f"{lines}\n\n"
        "Write a short 'Today at the Roundhouse' briefing: 3 to 4 plain sentences in your own words "
        "on the most important themes. Stay neutral and factual; no opinions. Only use what the "
        "headlines say; do not add facts. Reply with just the briefing text."
    )
    return ask_claude(prompt, 400).strip()


# ---------------- talking points ----------------

def key_bills():
    path = os.path.join(DATA, "key-bills.txt")
    out = []
    try:
        for line in open(path, encoding="utf-8"):
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            bill, _, note = line.partition("|")
            out.append((re.sub(r"\s+", " ", bill.strip().upper()), note.strip()))
    except OSError:
        pass
    return out


def norm(bill_id):
    return re.sub(r"\s+", "", bill_id or "").upper()


def bill_text(bill, session):
    """Try to get the bill's text from nmlegis.gov (HTML version)."""
    m = re.match(r"^([HS])([A-Z]*)\s*(\d+)$", bill["id"].upper())
    if not m or not session:
        return ""
    chamber = "house" if m.group(1) == "H" else "senate"
    code = f"{m.group(1)}{m.group(2)}{int(m.group(3)):04d}"
    year = str(session)[2:4]
    kind = "Regular" if re.fullmatch(r"\d{4}", str(session)) else "Special"
    url = f"https://www.nmlegis.gov/Sessions/{year}%20{kind}/bills/{chamber}/{code}.html"
    try:
        raw = fetch(url).decode("utf-8", "replace")
    except Exception:
        return ""
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", raw, flags=re.S | re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(re.sub(r"\s+", " ", text)).strip()
    return text[:14000]


def talking_points_for(bill, session, note, model=None):
    text = bill_text(bill, session)
    history = "\n".join(f"- {h['date']}: {h['what']}" for h in bill.get("history", [])[-15:])
    votes = "\n".join(f"- {v['date']} {v['where']}: {v['motion']} -> {v['result']} ({v['yes']}-{v['no']})"
                      for v in bill.get("votes", []))
    sponsors = ", ".join(s["name"] for s in bill.get("sponsors", []))
    prompt = f"""You are helping a New Mexico government-affairs consulting firm brief its clients on a bill.

Bill: {bill['id']} ({session} session)
Title: {bill['title']}
Sponsors: {sponsors or 'not listed'}
Subjects: {', '.join(bill.get('subjects', [])) or 'not listed'}
Current status: {bill.get('status')}
Firm's note on this bill: {note or 'none'}
Recent history:
{history or '- none'}
Recorded votes:
{votes or '- none'}

Bill text (may be cut off or missing):
{text or '[Bill text was not available. Work only from the title and history, and say so in the summary.]'}

Write a detailed, plain-language briefing with talking points FOR and AGAINST the bill, so the
firm can argue either side. Use only the information above. Do not invent numbers, dollar
amounts, groups' positions or facts that are not supported by the text. Professional tone.

Each argument has a short, quotable headline ("point") and 1-2 sentences explaining it
("detail"), tied to what the bill actually does.

Reply with ONLY a JSON object in this exact shape:
{{
 "summary": "3-4 sentences: what the bill does and who it affects, in plain words",
 "key_facts": ["4-6 short facts about what the bill actually does (changes to law, who is covered, effective dates, penalties, funding) if stated"],
 "arguments_for": [{{"point": "short headline", "detail": "1-2 sentences"}}, "... 5-6 items"],
 "arguments_against": [{{"point": "short headline", "detail": "1-2 sentences"}}, "... 5-6 items"],
 "likely_supporters": "one sentence on the kinds of groups or people likely to support it, based on what it does",
 "likely_opponents": "one sentence on the kinds of groups or people likely to oppose it, based on what it does",
 "questions_to_ask": ["3-4 sharp questions a legislator or client might ask about this bill"],
 "status_line": "one sentence on where it stands and what happens next"
}}"""
    data = json_from(ask_claude(prompt, 2500, model))
    data["based_on"] = "bill text" if text else "title and history only"
    return data


def main():
    os.makedirs(DATA, exist_ok=True)
    stamp = now_iso()

    # 1. News
    print("Getting New Mexico legislative news...")
    articles = get_news()
    news = {"updated": stamp, "summary": "", "articles": articles}
    print(f"  {len(articles)} articles.")
    if API_KEY and articles:
        try:
            news["summary"] = news_summary(articles)
        except Exception as err:
            print(f"  Couldn't write the news summary ({err}).")
    elif not API_KEY:
        print("  No ANTHROPIC_API_KEY, so skipping the AI news summary.")
    write_json("news.json", news)

    # 2. Talking points (for and against) for every bill
    if not API_KEY:
        print("No ANTHROPIC_API_KEY, so skipping talking points.")
        return
    bills_data = read_json("bills.json", {})
    session = bills_data.get("session", "")
    bills = bills_data.get("bills", [])
    keys = dict((norm(b), n) for b, n in key_bills())
    old = read_json("talking-points.json", {"updated": "", "bills": {}}).get("bills", {})

    def basis_for(b):
        if norm(b["id"]) in keys:   # Key Watch: refresh on any new activity
            return f"v2|key|{session}|{b.get('last_action_date')}|{len(b.get('votes', []))}|{keys[norm(b['id'])]}"
        return f"v2|all|{session}|{b.get('status')}|{len(b.get('votes', []))}"   # others: refresh when status or votes change

    keep, todo = {}, []
    for b in bills:
        basis = basis_for(b)
        prev = old.get(b["id"])
        if prev and prev.get("basis") == basis and prev.get("arguments_for") is not None:
            keep[b["id"]] = prev
        else:
            if prev:
                keep[b["id"]] = prev        # keep the old version until the new one is written
            todo.append((b, basis))

    # Key Watch bills first, then the most recently active bills
    todo.sort(key=lambda t: t[0].get("last_action_date") or "", reverse=True)
    todo.sort(key=lambda t: norm(t[0]["id"]) not in keys)
    todo = todo[:MAX_PER_RUN]
    print(f"Writing talking points for {len(todo)} bills ({len(keep)} already up to date or waiting)...")

    from concurrent.futures import ThreadPoolExecutor, as_completed

    def work(item):
        b, basis = item
        is_key = norm(b["id"]) in keys
        pts = talking_points_for(b, session, keys.get(norm(b["id"]), ""), KEY_MODEL if is_key else ALL_MODEL)
        pts.update({"basis": basis, "written": stamp})
        return b["id"], pts

    done = errors = 0
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = [pool.submit(work, item) for item in todo]
        for f in as_completed(futures):
            try:
                bill_id, pts = f.result()
                keep[bill_id] = pts
                done += 1
                if done % 25 == 0:
                    print(f"  {done} written...")
                    write_json("talking-points.json", {"updated": stamp, "bills": keep})
            except Exception as err:
                errors += 1
                if errors <= 5:
                    print(f"  One bill failed ({err}).")
    current = {b["id"] for b in bills}
    keep = {k: v for k, v in keep.items() if k in current}
    write_json("talking-points.json", {"updated": stamp, "bills": keep})
    print(f"Wrote {done} new, {errors} failed. Talking points saved for {len(keep)} bills.")

if __name__ == "__main__":
    main()
