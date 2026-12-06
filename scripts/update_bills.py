"""
Downloads New Mexico Legislature bills (with roll-call votes) and upcoming
hearings from the free Open States (Plural) API, and saves them to
data/bills.json, which the website reads.

GitHub runs this automatically (see .github/workflows/update-bills.yml).
It needs one secret: OPENSTATES_API_KEY.

Optional setting: NM_SESSION (for example "2027"). If it's left blank, the
script uses the newest New Mexico session that has bills.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

API_ROOT = "https://v3.openstates.org"
JURISDICTION = "ocd-jurisdiction/country:us/state:nm/government"
DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
PAUSE_SECONDS = 3   # stays under the free plan's limit of about 30 requests a minute
PER_PAGE = 20       # the most the API returns per page

API_KEY = os.environ.get("OPENSTATES_API_KEY", "").strip()


class ApiError(Exception):
    pass


def get(path, params):
    """Call the API and return the JSON answer, retrying when rate-limited."""
    query = urllib.parse.urlencode(params, doseq=True)
    url = f"{API_ROOT}{path}?{query}"
    for attempt in range(6):
        req = urllib.request.Request(url, headers={"X-API-KEY": API_KEY, "User-Agent": "nm-bill-tracker"})
        try:
            with urllib.request.urlopen(req, timeout=90) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            if err.code == 429 or err.code >= 500:
                wait = 60 if err.code == 429 else 15
                print(f"  Server said {err.code}; waiting {wait}s and trying again...")
                time.sleep(wait)
                continue
            body = err.read().decode("utf-8", "replace")[:500]
            raise ApiError(f"API error {err.code} for {path}: {body}")
        except urllib.error.URLError as err:
            print(f"  Network problem ({err.reason}); waiting 15s and trying again...")
            time.sleep(15)
    raise ApiError(f"Gave up on {path} after several tries.")


def list_sessions():
    data = get(f"/jurisdictions/{JURISDICTION}", {"include": "legislative_sessions"})
    sessions = data.get("legislative_sessions", [])
    sessions.sort(key=lambda s: s.get("start_date") or "", reverse=True)
    return sessions


def fetch_page(session, page):
    return get("/bills", {
        "jurisdiction": JURISDICTION,
        "session": session,
        "include": ["sponsorships", "actions", "sources", "votes"],
        "per_page": PER_PAGE,
        "page": page,
        "sort": "updated_desc",
    })


CHAMBERS = {"lower": "House", "upper": "Senate", "executive": "Governor"}


def work_out_status(actions):
    kinds = [(k, a["chamber"]) for a in actions for k in a["kinds"]]
    names = [k for k, _ in kinds]
    if "executive-veto" in names:
        return "Vetoed"
    if "executive-signature" in names or "became-law" in names:
        return "Signed into law"
    if "executive-receipt" in names:
        return "On the Governor's desk"
    passed_in = {ch for k, ch in kinds if k == "passage"}
    if {"House", "Senate"} <= passed_in:
        return "Passed both chambers"
    if passed_in:
        return "Passed one chamber"
    if "failure" in names or "withdrawal" in names:
        return "Failed or withdrawn"
    committee_acts = [a for a in actions if any(k.startswith("committee") for k in a["kinds"])]
    if committee_acts and "committee-failure" in committee_acts[-1]["kinds"] \
            and "substitute" not in committee_acts[-1]["what"].lower():
        return "Failed in committee"
    if any(k.startswith("committee") or k == "referral-committee" for k in names):
        return "In committee"
    return "Introduced"


def simplify_vote(v):
    counts = {c.get("option", ""): c.get("value", 0) for c in v.get("counts") or []}
    by_option = {}
    for person in v.get("votes") or []:
        by_option.setdefault(person.get("option", "other"), []).append(person.get("voter_name", ""))
    for names in by_option.values():
        names.sort()
    org = v.get("organization") or {}
    return {
        "date": (v.get("start_date") or "")[:10],
        "motion": v.get("motion_text", ""),
        "result": v.get("result", ""),
        "chamber": CHAMBERS.get(org.get("classification", ""), org.get("name", "")),
        "where": org.get("name", ""),
        "yes": counts.get("yes", len(by_option.get("yes", []))),
        "no": counts.get("no", len(by_option.get("no", []))),
        "other": sum(n for k, n in counts.items() if k not in ("yes", "no")),
        "members": by_option,
    }


def simplify(bill):
    raw_actions = sorted(bill.get("actions") or [], key=lambda a: (a.get("date") or "", a.get("order") or 0))
    history = []
    for a in raw_actions:
        org = a.get("organization") or {}
        history.append({
            "date": (a.get("date") or "")[:10],
            "where": org.get("name", ""),
            "chamber": CHAMBERS.get(org.get("classification", ""), org.get("name", "")),
            "kinds": a.get("classification") or [],
            "what": a.get("description", ""),
        })
    chamber_class = ((bill.get("from_organization") or {}).get("classification")) or ""
    sponsors = [
        {"name": s.get("name", ""), "primary": bool(s.get("primary"))}
        for s in bill.get("sponsorships") or []
    ]
    link = bill.get("openstates_url", "")
    for src in bill.get("sources") or []:
        if "nmlegis.gov" in (src.get("url") or ""):
            link = src["url"]
            break
    votes = sorted((simplify_vote(v) for v in bill.get("votes") or []), key=lambda v: v["date"])
    return {
        "id": bill.get("identifier", ""),
        "title": bill.get("title", ""),
        "chamber": CHAMBERS.get(chamber_class, "Other"),
        "type": ", ".join(bill.get("classification") or []) or "bill",
        "subjects": bill.get("subject") or [],
        "sponsors": sponsors,
        "status": work_out_status(history),
        "introduced": bill.get("first_action_date") or "",
        "last_action_date": bill.get("latest_action_date") or "",
        "last_action": bill.get("latest_action_description") or "",
        "link": link,
        "history": history,
        "votes": votes,
    }


def fetch_events():
    """Upcoming hearings and floor sessions, if Open States has them for New Mexico."""
    after = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%d")
    events, page = [], 1
    while page <= 10:
        data = get("/events", {
            "jurisdiction": JURISDICTION,
            "after": after,
            "include": ["agenda"],
            "per_page": PER_PAGE,
            "page": page,
        })
        for e in data.get("results") or []:
            bills = []
            for item in e.get("agenda") or []:
                for ent in item.get("related_entities") or []:
                    if ent.get("entity_type") == "bill" and ent.get("name"):
                        bills.append(ent["name"])
            events.append({
                "date": e.get("start_date", ""),
                "name": e.get("name", ""),
                "where": (e.get("location") or {}).get("name", ""),
                "description": e.get("description", ""),
                "bills": sorted(set(bills)),
            })
        if page >= (data.get("pagination") or {}).get("max_page", 1):
            break
        page += 1
        time.sleep(PAUSE_SECONDS)
    events.sort(key=lambda e: e["date"])
    return events


def save(name, obj):
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(os.path.join(DATA_DIR, name), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))


def main():
    if not API_KEY:
        sys.exit("Missing OPENSTATES_API_KEY. Add it in Settings > Secrets and variables > Actions.")
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    wanted = os.environ.get("NM_SESSION", "").strip()
    try:
        sessions = list_sessions()
    except ApiError as err:
        sys.exit(str(err))
    time.sleep(PAUSE_SECONDS)
    if wanted:
        candidates = [s for s in sessions if s.get("identifier") == wanted] or [{"identifier": wanted, "name": wanted}]
    else:
        candidates = sessions[:4]
    if not candidates:
        sys.exit("Could not find any New Mexico sessions.")

    saved = False
    output = None
    for session in candidates:
        ident = session.get("identifier")
        print(f"Trying session {ident} ({session.get('name', '')})...")
        try:
            first = fetch_page(ident, 1)
            time.sleep(PAUSE_SECONDS)
            total_pages = (first.get("pagination") or {}).get("max_page", 1)
            results = list(first.get("results") or [])
            if not results:
                print("  No bills yet in this session; trying the one before.")
                continue
            for page in range(2, total_pages + 1):
                print(f"  Page {page} of {total_pages}")
                results.extend(fetch_page(ident, page).get("results") or [])
                time.sleep(PAUSE_SECONDS)
        except ApiError as err:
            sys.exit(str(err))

        bills = [simplify(b) for b in results]
        bills.sort(key=lambda b: b["last_action_date"], reverse=True)
        output = {
            "session": ident,
            "session_name": session.get("name", ident),
            "updated": now,
            "bills": bills,
            "events": [],
        }
        print(f"Got {len(bills)} bills from {output['session_name']}.")
        saved = True
        break

    if not saved:
        sys.exit("None of the recent sessions had any bills.")

    # Hearings are a bonus: if this part fails, the bills are still saved.
    try:
        output["events"] = fetch_events()
        print(f"Got {len(output['events'])} upcoming hearings and meetings.")
    except ApiError as err:
        print(f"Could not get hearings this time ({err}). Saving bills anyway.")

    save("bills.json", output)
    print("Saved data/bills.json.")

if __name__ == "__main__":
    main()
