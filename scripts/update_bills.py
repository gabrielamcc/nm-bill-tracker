"""
Downloads New Mexico Legislature bills from the free Open States (Plural) API
and saves them to data/bills.json, which the website reads.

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
from datetime import datetime, timezone

API_ROOT = "https://v3.openstates.org"
JURISDICTION = "ocd-jurisdiction/country:us/state:nm/government"
OUTPUT_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "bills.json")
PAUSE_SECONDS = 6.5  # the free plan allows about 10 requests a minute
PER_PAGE = 20        # the most the API returns per page

API_KEY = os.environ.get("OPENSTATES_API_KEY", "").strip()


def get(path, params):
    """Call the API and return the JSON answer, retrying when rate-limited."""
    query = urllib.parse.urlencode(params, doseq=True)
    url = f"{API_ROOT}{path}?{query}"
    for attempt in range(6):
        req = urllib.request.Request(url, headers={"X-API-KEY": API_KEY, "User-Agent": "nm-bill-tracker"})
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            if err.code == 429 or err.code >= 500:
                wait = 60 if err.code == 429 else 15
                print(f"  Server said {err.code}; waiting {wait}s and trying again...")
                time.sleep(wait)
                continue
            body = err.read().decode("utf-8", "replace")[:500]
            sys.exit(f"API error {err.code} for {path}: {body}")
        except urllib.error.URLError as err:
            print(f"  Network problem ({err.reason}); waiting 15s and trying again...")
            time.sleep(15)
    sys.exit(f"Gave up on {path} after several tries.")


def list_sessions():
    data = get(f"/jurisdictions/{JURISDICTION}", {"include": "legislative_sessions"})
    sessions = data.get("legislative_sessions", [])
    sessions.sort(key=lambda s: s.get("start_date") or "", reverse=True)
    return sessions


def fetch_page(session, page):
    return get("/bills", {
        "jurisdiction": JURISDICTION,
        "session": session,
        "include": ["sponsorships", "actions", "sources"],
        "per_page": PER_PAGE,
        "page": page,
        "sort": "updated_desc",
    })


def work_out_status(actions, chamber):
    kinds = []
    for a in actions:
        for c in a.get("classification") or []:
            org = ((a.get("organization") or {}).get("classification")) or ""
            kinds.append((c, org))
    names = [k for k, _ in kinds]
    if "executive-veto" in names:
        return "Vetoed"
    if "executive-signature" in names or "became-law" in names:
        return "Signed into law"
    passed_in = {org for k, org in kinds if k == "passage"}
    if {"lower", "upper"} <= passed_in:
        return "Passed both chambers"
    if passed_in:
        return "Passed one chamber"
    if "failure" in names or "withdrawal" in names:
        return "Failed or withdrawn"
    if any(k.startswith("committee") or k == "referral-committee" for k in names):
        return "In committee"
    return "Introduced"


def simplify(bill):
    actions = sorted(bill.get("actions") or [], key=lambda a: (a.get("date") or "", a.get("order") or 0))
    chamber_class = ((bill.get("from_organization") or {}).get("classification")) or ""
    chamber = {"lower": "House", "upper": "Senate"}.get(chamber_class, "Other")
    sponsors = [
        {"name": s.get("name", ""), "primary": bool(s.get("primary"))}
        for s in bill.get("sponsorships") or []
    ]
    link = bill.get("openstates_url", "")
    for src in bill.get("sources") or []:
        if "nmlegis.gov" in (src.get("url") or ""):
            link = src["url"]
            break
    return {
        "id": bill.get("identifier", ""),
        "title": bill.get("title", ""),
        "chamber": chamber,
        "type": ", ".join(bill.get("classification") or []) or "bill",
        "subjects": bill.get("subject") or [],
        "sponsors": sponsors,
        "status": work_out_status(actions, chamber_class),
        "introduced": bill.get("first_action_date") or "",
        "last_action_date": bill.get("latest_action_date") or "",
        "last_action": bill.get("latest_action_description") or "",
        "link": link,
        "history": [
            {
                "date": (a.get("date") or "")[:10],
                "where": (a.get("organization") or {}).get("name", ""),
                "what": a.get("description", ""),
            }
            for a in actions
        ],
    }


def main():
    if not API_KEY:
        sys.exit("Missing OPENSTATES_API_KEY. Add it in Settings > Secrets and variables > Actions.")

    wanted = os.environ.get("NM_SESSION", "").strip()
    sessions = list_sessions()
    time.sleep(PAUSE_SECONDS)
    if wanted:
        candidates = [s for s in sessions if s.get("identifier") == wanted] or [{"identifier": wanted, "name": wanted}]
    else:
        candidates = sessions[:4]
    if not candidates:
        sys.exit("Could not find any New Mexico sessions.")

    for session in candidates:
        ident = session.get("identifier")
        print(f"Trying session {ident} ({session.get('name', '')})...")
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

        bills = [simplify(b) for b in results]
        bills.sort(key=lambda b: b["last_action_date"], reverse=True)
        output = {
            "session": ident,
            "session_name": session.get("name", ident),
            "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "bills": bills,
        }
        os.makedirs(os.path.dirname(OUTPUT_FILE), exist_ok=True)
        with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
            json.dump(output, f, ensure_ascii=False, indent=1)
        print(f"Saved {len(bills)} bills from {output['session_name']}.")
        return

    sys.exit("None of the recent sessions had any bills.")


if __name__ == "__main__":
    main()
