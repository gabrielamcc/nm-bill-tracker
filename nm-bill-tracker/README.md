# New Mexico Bill Tracker

A free website that lists every bill in the New Mexico Legislature. You can search bills, filter them, and star the ones you want to follow. It updates itself every 6 hours. No server is needed: GitHub hosts it for free.

## Setup (about 15 minutes, no coding)

### 1. Get a free API key
1. Go to **https://open.pluralpolicy.com/** and create an account. This is a separate account from pluralpolicy.com.
2. Request an API key and copy it.

### 2. Put the files on GitHub
1. Sign in at **github.com**, click **+** (top right), then **New repository**.
2. Name it something like `nm-bill-tracker`, choose **Public**, then click **Create repository**.
3. On the next page, click **uploading an existing file**.
4. Unzip the download on your computer. Open the `nm-bill-tracker` folder and drag **everything inside it** into the browser window, **including the `.github` folder**. (On a Mac, press Cmd+Shift+. in Finder to see hidden folders. On Windows, turn on View > Hidden items.)
5. Click **Commit changes**.

Check: your repository should show the `.github`, `data`, and `scripts` folders, plus `index.html`, `app.js`, and `style.css`.

### 3. Add your API key
1. In your repository, open **Settings > Secrets and variables > Actions**.
2. Click **New repository secret**.
3. For Name, enter `OPENSTATES_API_KEY`. For Secret, paste your key. Click **Add secret**.

### 4. Turn on the website
1. Open **Settings > Pages**.
2. Under "Branch," choose **main** and **/ (root)**, then click **Save**.
3. After a minute or two, the page shows your site's address. It looks like `https://YOUR-NAME.github.io/nm-bill-tracker/`.

### 5. Load the bills
1. Open the **Actions** tab. If GitHub asks, click the button to enable workflows.
2. Click **Update bills** on the left, then **Run workflow**, then the green **Run workflow** button.
3. The first run downloads every bill and takes a few minutes. Later runs happen every 6 hours on their own and only fetch changes.

## Choosing a session
The site picks the newest session automatically, so it will switch to the 2027 session once that session's data is available. To lock it to one session instead:

1. Open **Settings > Secrets and variables > Actions > Variables**.
2. Add a variable named `NM_SESSION` with a value like `2026`.

## Changing the look
- Colors are at the top of `style.css`.
- The title text is in `index.html`.

## Files
| File | What it does |
|---|---|
| `index.html`, `style.css`, `app.js` | The website |
| `data/bills.json` | Bill data, updated automatically |
| `scripts/fetch_bills.py` | Downloads the bills |
| `.github/workflows/update-bills.yml` | Runs the download every 6 hours |

Bill data comes from Plural Open (Open States), not from the state. For official records, check nmlegis.gov.
