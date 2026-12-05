// New Mexico Bill Tracker: reads data/bills.json and shows it.
let allBills = [];
let starred = loadStars();

const $ = (id) => document.getElementById(id);

function loadStars() {
  try { return new Set(JSON.parse(localStorage.getItem("nm-stars") || "[]")); }
  catch (e) { return new Set(); }
}
function saveStars() {
  try { localStorage.setItem("nm-stars", JSON.stringify([...starred])); } catch (e) {}
}
function esc(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function niceDate(d) {
  if (!d) return "";
  const t = new Date(d.length === 10 ? d + "T12:00:00" : d);
  return isNaN(t) ? d : t.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
function pillClass(status) {
  if (/Signed|Passed both/.test(status)) return "pill good";
  if (/Vetoed|Failed/.test(status)) return "pill bad";
  return "pill";
}

function fillSelect(id, values) {
  const sel = $(id);
  [...new Set(values)].filter(Boolean).sort().forEach((v) => {
    const o = document.createElement("option");
    o.textContent = v;
    sel.appendChild(o);
  });
}

function matches(b, q) {
  if (!q) return true;
  const hay = [b.id, b.id.replace(/\s/g, ""), b.title, b.subjects.join(" "), b.sponsors.map((s) => s.name).join(" ")]
    .join(" ").toLowerCase();
  return q.split(/\s+/).every((word) => hay.includes(word));
}

function render() {
  const q = $("search").value.trim().toLowerCase();
  const chamber = $("chamber").value;
  const status = $("status").value;
  const type = $("type").value;
  const onlyStars = $("starredOnly").checked;

  const shown = allBills.filter((b) =>
    matches(b, q) &&
    (!chamber || b.chamber === chamber) &&
    (!status || b.status === status) &&
    (!type || b.type === type) &&
    (!onlyStars || starred.has(b.id))
  );

  $("count").textContent = `Showing ${shown.length} of ${allBills.length} bills`;
  const list = $("list");
  if (!allBills.length) {
    list.innerHTML = '<p class="empty">No bills loaded yet. On GitHub, open the Actions tab and run “Update bills”.</p>';
    return;
  }
  if (!shown.length) {
    list.innerHTML = '<p class="empty">No bills match. Try a different search or filter.</p>';
    return;
  }
  list.innerHTML = shown.slice(0, 300).map((b) => {
    const lead = b.sponsors.find((s) => s.primary) || b.sponsors[0];
    return `<article class="bill" data-id="${esc(b.id)}">
      <div><span class="id">${esc(b.id)}</span><span class="${pillClass(b.status)}">${esc(b.status)}</span></div>
      <button class="star ${starred.has(b.id) ? "on" : ""}" data-star="${esc(b.id)}" aria-label="Add to watchlist">★</button>
      <div class="title">${esc(b.title)}</div>
      <div class="sub">${lead ? "Sponsor: " + esc(lead.name) + " · " : ""}${esc(b.chamber)} · Last action ${esc(niceDate(b.last_action_date))}: ${esc(b.last_action)}</div>
    </article>`;
  }).join("") + (shown.length > 300 ? '<p class="empty">Showing the first 300. Search to narrow it down.</p>' : "");
}

function showDetail(id) {
  const b = allBills.find((x) => x.id === id);
  if (!b) return;
  const sponsors = b.sponsors.map((s) => esc(s.name) + (s.primary ? " (lead)" : "")).join(", ") || "Not listed";
  const rows = [...b.history].reverse().map((h) =>
    `<tr><td>${esc(niceDate(h.date))}</td><td>${esc(h.where)}</td><td>${esc(h.what)}</td></tr>`).join("");
  $("detailBody").innerHTML = `
    <h2>${esc(b.id)}</h2>
    <p><strong>${esc(b.title)}</strong></p>
    <p><span class="${pillClass(b.status)}" style="margin:0">${esc(b.status)}</span></p>
    <p><strong>Sponsors:</strong> ${sponsors}</p>
    ${b.subjects.length ? `<p><strong>Topics:</strong> ${esc(b.subjects.join(", "))}</p>` : ""}
    <p><strong>Introduced:</strong> ${esc(niceDate(b.introduced))}</p>
    ${b.link ? `<p><a href="${esc(b.link)}" target="_blank" rel="noopener">Full bill text and official page →</a></p>` : ""}
    <h3>History</h3>
    <table>${rows || "<tr><td>No actions yet</td></tr>"}</table>`;
  $("detail").showModal();
}

document.addEventListener("click", (e) => {
  const star = e.target.closest("[data-star]");
  if (star) {
    const id = star.dataset.star;
    starred.has(id) ? starred.delete(id) : starred.add(id);
    saveStars();
    render();
    return;
  }
  const card = e.target.closest(".bill");
  if (card) showDetail(card.dataset.id);
});
$("close").addEventListener("click", () => $("detail").close());
["search", "chamber", "status", "type", "starredOnly"].forEach((id) =>
  $(id).addEventListener(id === "search" ? "input" : "change", render));

fetch("data/bills.json", { cache: "no-store" })
  .then((r) => r.json())
  .then((data) => {
    allBills = data.bills || [];
    $("meta").textContent = data.session_name
      ? `${data.session_name} · ${allBills.length} bills · updated ${niceDate(data.updated)}`
      : "Bills haven't been loaded yet.";
    fillSelect("status", allBills.map((b) => b.status));
    fillSelect("type", allBills.map((b) => b.type));
    render();
  })
  .catch(() => {
    $("meta").textContent = "Couldn't load the bill list.";
    render();
  });
