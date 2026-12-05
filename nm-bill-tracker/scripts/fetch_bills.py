"""
Downloads New Mexico Legislature bills from the free Open States (Plural) API
and saves them to data/bills.json, which the website reads.

GitHub runs this automatically (see .github/workflows/update-bills.yml).
It needs one secret: OPENSTATES_API_KEY.

Optional setting: NM_SESSION (for example "2027"). If it's left blank, the
script uses the newest New Mexico session it can find.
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
OUTPUT_FILE = os.path.join(os.path.dirname(__file__), "..", "data", "bills.json")
PAUSE_SECONDS = 7          # stay under the free plan's per-minute limit
MAX_ACTIONS_PER_BILL = 40  # keep the data file small


def api_get(path, params, api_key):
    """Call the API, waiting and retrying when it says to slow down."""
    url = f"{API_ROOT}{path}?{urllib.parse.urlencode(params, doseq=True)}"
    request = urllib.request.Request(url, headers={"X-API-KEY": api_key})
    for attempt in range(6):
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code == 429 or error.code >= 500:
                wait = 30 * (attempt + 1)
                print(f"  API busy (HTTP {error.code}), waiting {wait}s...")
                time.sleep(wait)
                continue
            body = error.read().decode("utf-8", "replace")[:300]
            sys.exit(f"API error {error.code}: {body}")
        except urllib.error.URLError as error:
            print(f"  Network problem ({error.reason}), retrying...")
            time.sleep(15)
    sys.exit("Gave up after several retries.")


def pick_session(api_key):
    """Use NM_SESSION if set, otherwise the newest session listed."""
    chosen = os.environ.get("NM_SESSION", "").strip()
    data = api_get(
        f"/jurisdictions/{urllib.parse.quote(JURISDICTION, safe='')}",
        {"include": "legislative_sessions"},
        api_key,
    )
    sessions = data.get("legislative_sessions", [])
    if chosen:
        for s in sessions:
            if s.get("identifier") == chosen:
                return s
        return {"identifier": chosen, "name": chosen}
    if not sessions:
        sys.exit("No New Mexico sessions found.")
    # Newest first: prefer the latest start date, then the identifier.
    sessions.sort(key=lambda s: (s.get("start_date") or "", s.get("identifier") or ""))
    return sessions[-1]


def status_of(bill):
    """Turn the list of actions into one easy-to-read status."""
    kinds = set()
    passed_in = set()
    for action in bill.get("actions", []):
        for c in action.get("classification", []):
            kinds.add(c)
            if c == "passage":
                org = (action.get("organization") or {}).get("classification")
                if org:
                    passed_in.add(org)
    if "became-law" in kinds or "executive-signature" in kinds:
        return "Signed into law"
    if "executive-veto" in kinds:
        return "Vetoed"
    if {"upper", "lower"} <= passed_in:
        return "Passed Legislature"
    if passed_in:
        return "Passed one chamber"
    if "failure" in kinds or "withdrawal" in kinds:
        return "Failed / withdrawn"
    if "committee-referral" in kinds or "referral-committee" in kinds:
        return "In committee"
    return "Introduced"


def nmlegis_link(identifier, session_id):
    """Link to the bill on nmlegis.gov (regular sessions only)."""
    if not session_id.isdigit():
        return None
    letters = "".join(ch for ch in identifier if ch.isalpha())
    number = "".join(ch for ch in identifier if ch.isdigit())
    if len(letters) < 2 or not number:
        return None
    query = urllib.parse.urlencode({
        "chamber": letters[0],
        "legType": letters[1:],
        "legNo": number,
        "year": session_id[-2:],
    })
    return f"https://www.nmlegis.gov/Legislation/Legislation?{query}"


def simplify(bill, session_id):
    actions = sorted(bill.get("actions", []), key=lambda a: (a.get("date") or "", a.get("order") or 0))
    chamber = (bill.get("from_organization") or {}).get("classification")
    abstracts = bill.get("abstracts") or []
    return {
        "id": bill["id"],
        "number": bill.get("identifier", ""),
        "title": bill.get("title", ""),
        "summary": abstracts[0].get("abstract", "") if abstracts else "",
        "type": (bill.get("classification") or ["bill"])[0],
        "chamber": {"upper": "Senate", "lower": "House"}.get(chamber, "Other"),
        "subjects": bill.get("subject") or [],
        "status": status_of(bill),
        "introduced": bill.get("first_action_date") or "",
        "lastActionDate": bill.get("latest_action_date") or "",
        "lastAction": bill.get("latest_action_description") or "",
        "sponsors": [
            {"name": s.get("name", ""), "primary": bool(s.get("primary"))}
            for s in bill.get("sponsorships", [])
        ],
        "actions": [
            {"date": (a.get("date") or "")[:10], "text": a.get("description", "")}
            for a in actions[-MAX_ACTIONS_PER_BILL:]
        ],
        "links": {
            "nmlegis": nmlegis_link(bill.get("identifier", ""), session_id),
            "openstates": bill.get("openstates_url"),
        },
        "updatedAt": bill.get("updated_at") or "",
    }


def load_existing():
    try:
        with open(OUTPUT_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def main():
    api_key = os.environ.get("OPENSTATES_API_KEY", "").strip()
    if not api_key:
        sys.exit("Missing OPENSTATES_API_KEY. Add it under Settings > Secrets and variables > Actions.")

    session = pick_session(api_key)
    session_id = session["identifier"]
    print(f"Session: {session.get('name', session_id)} ({session_id})")

    existing = load_existing()
    bills = {}
    params = {
        "jurisdiction": JURISDICTION,
        "session": session_id,
        "include": ["sponsorships", "actions", "abstracts"],
        "sort": "updated_desc",
        "per_page": 20,
    }

    # After the first full download, only ask for bills that changed.
    if existing.get("session", {}).get("id") == session_id and existing.get("fetchedAt"):
        bills = {b["id"]: b for b in existing.get("bills", [])}
        since = datetime.fromisoformat(existing["fetchedAt"]) - timedelta(days=1)
        params["updated_since"] = since.strftime("%Y-%m-%dT%H:%M:%S")
        print(f"Checking for changes since {params['updated_since']}")
    else:
        print("Downloading every bill in this session (first run takes a few minutes)...")

    page = 1
    while True:
        params["page"] = page
        data = api_get("/bills", params, api_key)
        for bill in data.get("results", []):
            bills[bill["id"]] = simplify(bill, session_id)
        info = data.get("pagination", {})
        print(f"  page {page} of {info.get('max_page', '?')}")
        if page >= info.get("max_page", 1):
            break
        page += 1
        time.sleep(PAUSE_SECONDS)

    output = {
        "session": {
            "id": session_id,
            "name": session.get("name", session_id),
            "startDate": session.get("start_date", ""),
            "endDate": session.get("end_date", ""),
        },
        "fetchedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "bills": sorted(bills.values(), key=lambda b: b["lastActionDate"], reverse=True),
    }
    os.makedirs(os.path.dirname(OUTPUT_FILE), exist_ok=True)
    with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, separators=(",", ":"))
    print(f"Saved {len(bills)} bills.")


if __name__ == "__main__":
    main()
