# New Mexico Bill Tracker

A free website that lists New Mexico Legislature bills, with search, filters,
a watchlist and each bill's history. It updates itself every 6 hours.

## Setup

1. **Upload everything** in this folder to the repository, including the hidden
   `.github` folder (on a Mac, press Command + Shift + period in Finder to see it).
2. **Add your key:** Settings → Secrets and variables → Actions → New repository secret.
   Name: `OPENSTATES_API_KEY`. Secret: your key from open.pluralpolicy.com.
3. **Turn on the website:** Settings → Pages → Branch: `main`, folder `/ (root)` → Save.
4. **Load the bills:** Actions → Update bills → Run workflow.

Your site will be at `https://YOUR-USERNAME.github.io/nm-bill-tracker/`.

## Optional

To pick a specific session, add a variable (Settings → Secrets and variables →
Actions → Variables tab) named `NM_SESSION`, for example `2027`. Otherwise the
newest session with bills is used.
