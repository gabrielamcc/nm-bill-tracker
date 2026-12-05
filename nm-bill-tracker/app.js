// New Mexico Bill Tracker — reads data/bills.json and shows it as a searchable list.

const PAGE_SIZE = 50;
const STATUS_ORDER = [
  "Introduced", "In committee", "Passed one chamber",
  "Passed Legislature", "Signed into law", "Vetoed", "Failed / withdrawn",
];
const STATUS_CLASS = {
  "Signed into law": "law", "Passed Legislature": "passed",
  "Passed one chamber": "half", "Vetoed": "veto",
  "Failed / withdrawn": "failed", "In committee": "committee",
};

const $ = (id) => document.getElementById(id);
let allBills = [];
let shown = PAGE_SIZE;
let watchlist = loadWatchlist();

function loadWatchlist() {
  try { return new Set(JSON.parse(localStorage.getItem("nm-watchlist") || "[]")); }
  catch { return new Set(); }
}
function saveWatchlist() {
  try { localStorage.setItem("nm-watchlist", JSON.stringify([...watchlist])); } catch {}
}

function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function niceDate(iso) {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? iso + "T12:00:00" : iso);
  return isNaN(d) ? iso : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

// Sort "HB 2" before "HB 10".
function numberKey(bill) {
  const m = bill.number.match(/^([A-Z]+)\s*(\d+)/);
  return m ? [m[1], parseInt(m[2], 10)] : [bill.number, 0];
}

function fillSelect(select, values) {
  for (const v of values) {
    const opt = document.createElement("option");
    opt.value = opt.textContent = v;
    select.appendChild(opt);
  }
}

function readUrlState() {
  const p = new URLSearchParams(location.hash.slice(1));
  $("search").value = p.get("q") || "";
  $("chamber").value = p.get("chamber") || "";
  $("status").value = p.get("status") || "";
  $("type").value = p.get("type") || "";
  $("sort").value = p.get("sort") || "recent";
  $("watch-only").checked = p.get("watch") === "1";
}

function writeUrlState() {
  const p = new URLSearchParams();
  if ($("search").value) p.set("q", $("search").value);
  for (const k of ["chamber", "status", "type"]) if ($(k).value) p.set(k, $(k).value);
  if ($("sort").value !== "recent") p.set("sort", $("sort").value);
  if ($("watch-only").checked) p.set("watch", "1");
  history.replaceState(null, "", p.toString() ? "#" + p : location.pathname);
}

function filtered() {
  const words = $("search").value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const chamber = $("chamber").value, status = $("status").value, type = $("type").value;
  const watchOnly = $("watch-only").checked;

  const list = allBills.filter((b) => {
    if (chamber && b.chamber !== chamber) return false;
    if (status && b.status !== status) return false;
    if (type && b.type !== type) return false;
    if (watchOnly && !watchlist.has(b.id)) return false;
    if (words.length) {
      const hay = b._search;
      const compactNum = b.number.toLowerCase().replace(/\s/g, "");
      return words.every((w) => hay.includes(w) || compactNum === w);
    }
    return true;
  });

  const sort = $("sort").value;
  if (sort === "number") {
    list.sort((a, b) => {
      const [pa, na] = numberKey(a), [pb, nb] = numberKey(b);
      return pa.localeCompare(pb) || na - nb;
    });
  } else if (sort === "introduced") {
    list.sort((a, b) => (b.introduced || "").localeCompare(a.introduced || ""));
  } else {
    list.sort((a, b) => (b.lastActionDate || "").localeCompare(a.lastActionDate || ""));
  }
  return list;
}

function billCard(b) {
  const primary = b.sponsors.filter((s) => s.primary).map((s) => s.name);
  const sponsors = (primary.length ? primary : b.sponsors.map((s) => s.name)).slice(0, 3);
  const more = b.sponsors.length - sponsors.length;
  const watched = watchlist.has(b.id);

  const timeline = b.actions.slice().reverse()
    .map((a) => `<li><time>${escapeHtml(niceDate(a.date))}</time>${escapeHtml(a.text)}</li>`).join("");
  const links = [
    b.links.nmlegis && `<a href="${escapeHtml(b.links.nmlegis)}" target="_blank" rel="noopener">nmlegis.gov page</a>`,
    b.links.openstates && `<a href="${escapeHtml(b.links.openstates)}" target="_blank" rel="noopener">Full details</a>`,
  ].filter(Boolean).join("");

  return `
    <article class="bill">
      <div class="bill-top">
        <span class="bill-num">${escapeHtml(b.number)}</span>
        <h2 class="bill-title">${escapeHtml(b.title)}</h2>
        <button class="star ${watched ? "on" : ""}" data-id="${escapeHtml(b.id)}"
          aria-pressed="${watched}" title="${watched ? "Remove from" : "Add to"} watchlist">${watched ? "★" : "☆"}</button>
      </div>
      <div class="meta">
        <span class="pill ${STATUS_CLASS[b.status] || ""}">${escapeHtml(b.status)}</span>
        <span>${escapeHtml(b.chamber)}</span>
        ${sponsors.length ? `<span>Sponsor: ${escapeHtml(sponsors.join(", "))}${more > 0 ? ` +${more}` : ""}</span>` : ""}
        ${b.lastActionDate ? `<span>Last action ${escapeHtml(niceDate(b.lastActionDate))}</span>` : ""}
      </div>
      ${b.lastAction ? `<div class="meta">Latest: ${escapeHtml(b.lastAction)}</div>` : ""}
      <details>
        <summary>History, sponsors &amp; links</summary>
        <div class="detail-body">
          ${b.summary ? `<p>${escapeHtml(b.summary)}</p>` : ""}
          ${b.subjects.length ? `<p><strong>Topics:</strong> ${escapeHtml(b.subjects.join(", "))}</p>` : ""}
          ${b.sponsors.length ? `<p><strong>All sponsors:</strong> ${escapeHtml(b.sponsors.map((s) => s.name).join(", "))}</p>` : ""}
          ${timeline ? `<ul class="timeline">${timeline}</ul>` : ""}
          ${links ? `<p class="links">${links}</p>` : ""}
        </div>
      </details>
    </article>`;
}

function renderStats() {
  const count = (s) => allBills.filter((b) => b.status === s).length;
  const tiles = [
    ["", "All bills", allBills.length],
    ["In committee", "In committee", count("In committee")],
    ["Passed Legislature", "Passed Legislature", count("Passed Legislature")],
    ["Signed into law", "Signed into law", count("Signed into law")],
  ];
  const current = $("status").value;
  $("stats").innerHTML = tiles.map(([value, label, n]) =>
    `<button class="stat ${current === value ? "active" : ""}" data-status="${escapeHtml(value)}">
       <b>${n.toLocaleString()}</b><span>${escapeHtml(label)}</span></button>`).join("");
}

function render() {
  writeUrlState();
  renderStats();
  const list = filtered();
  $("result-count").textContent = `${list.length.toLocaleString()} bill${list.length === 1 ? "" : "s"}`;

  if (!allBills.length) {
    $("bills").innerHTML = `<div class="empty">No bills yet. Once the automatic update runs, they'll show up here.</div>`;
  } else if (!list.length) {
    $("bills").innerHTML = `<div class="empty">${$("watch-only").checked && !watchlist.size
      ? "Your watchlist is empty. Tap ☆ on any bill to follow it."
      : "No bills match. Try fewer words or clear a filter."}</div>`;
  } else {
    $("bills").innerHTML = list.slice(0, shown).map(billCard).join("");
  }
  $("more").hidden = list.length <= shown;
}

function resetAndRender() { shown = PAGE_SIZE; render(); }

async function start() {
  try {
    const res = await fetch("data/bills.json", { cache: "no-store" });
    const data = await res.json();
    allBills = data.bills || [];
    for (const b of allBills) {
      b._search = [b.number, b.title, b.summary, b.lastAction, ...b.subjects,
        ...b.sponsors.map((s) => s.name)].join(" ").toLowerCase();
    }
    const updated = data.fetchedAt ? ` · Updated ${new Date(data.fetchedAt).toLocaleString()}` : "";
    $("session-line").textContent = (data.session?.name || "") + updated;
  } catch (err) {
    $("session-line").textContent = "Couldn't load bill data.";
    console.error(err);
  }

  fillSelect($("status"), STATUS_ORDER);
  fillSelect($("type"), [...new Set(allBills.map((b) => b.type))].sort());
  readUrlState();

  let timer;
  $("search").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(resetAndRender, 150); });
  for (const id of ["chamber", "status", "type", "sort", "watch-only"]) $(id).addEventListener("change", resetAndRender);
  $("more").addEventListener("click", () => { shown += PAGE_SIZE; render(); });

  $("stats").addEventListener("click", (e) => {
    const tile = e.target.closest(".stat");
    if (!tile) return;
    $("status").value = tile.dataset.status;
    resetAndRender();
  });

  $("bills").addEventListener("click", (e) => {
    const star = e.target.closest(".star");
    if (!star) return;
    const id = star.dataset.id;
    watchlist.has(id) ? watchlist.delete(id) : watchlist.add(id);
    saveWatchlist();
    render();
  });

  render();
}

start();
