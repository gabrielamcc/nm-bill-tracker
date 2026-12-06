// New Mexico Bill Tracker
// Reads data/bills.json (bills, votes, hearings) and data/dates.json (important dates).

let allBills = [];
let events = [];
let importantDates = [];
let starred = loadStars();
let activeSubject = "";

const $ = (id) => document.getElementById(id);

/* ---------- small helpers ---------- */
function loadStars() {
  try { return new Set(JSON.parse(localStorage.getItem("nm-stars") || "[]")); }
  catch (e) { return new Set(); }
}
function saveStars() {
  try { localStorage.setItem("nm-stars", JSON.stringify([...starred])); } catch (e) {}
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function toDate(d) {
  if (!d) return null;
  const t = new Date(d.length === 10 ? d + "T12:00:00" : d);
  return isNaN(t) ? null : t;
}
function niceDate(d) {
  const t = toDate(d);
  return t ? t.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : (d || "");
}
function niceDateTime(d) {
  const t = toDate(d);
  if (!t) return d || "";
  const hasTime = d.length > 10 && !/T00:00(:00)?/.test(d);
  return t.toLocaleString(undefined, hasTime
    ? { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }
    : { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}
function daysFromToday(d) {
  const t = toDate(d);
  if (!t) return null;
  const today = new Date(); today.setHours(12, 0, 0, 0);
  const day = new Date(t); day.setHours(12, 0, 0, 0);
  return Math.round((day - today) / 86400000);
}
function pillClass(status) {
  if (/Signed|Passed both|Governor/.test(status)) return "pill good";
  if (/Vetoed|Failed/.test(status)) return "pill bad";
  return "pill";
}
const normId = (id) => String(id || "").replace(/\s+/g, "").toUpperCase();
const has = (a, kind) => (a.kinds || []).some((k) => k === kind || k.startsWith(kind));

/* ---------- where is the bill? ---------- */
function committeesFrom(text) {
  // "Sent to House Education Committee & House Appropriations & Finance Committee"
  const m = String(text).match(/sent to (.+)/i);
  return m ? m[1].replace(/\.$/, "") : text;
}

function stagesFor(b) {
  const origin = b.chamber === "Senate" ? "Senate" : "House";
  const other = origin === "House" ? "Senate" : "House";
  const h = b.history || [];
  const t = (b.type || "").toLowerCase();
  const twoChambers = !/memorial/.test(t) && !(/resolution/.test(t) && !/joint/.test(t));
  const toGovernor = twoChambers && !/joint resolution/.test(t);

  const inCh = (ch) => h.filter((a) => a.chamber === ch);
  const first = (list, kind) => list.find((a) => has(a, kind));
  const last = (list, kind) => [...list].reverse().find((a) => has(a, kind));

  const steps = [];
  const intro = h[0];
  steps.push({ title: `Introduced in the ${origin}`, state: intro ? "done" : "pending",
    detail: intro ? niceDate(intro.date) : "" });

  function chamberSteps(ch) {
    const acts = inCh(ch);
    const referral = last(acts, "referral-committee");
    const report = last(acts, "committee-passage") || last(acts, "committee-failure");
    const passed = first(acts, "passage");
    const failed = first(acts, "failure");
    let cState = "pending", cDetail = "";
    if (passed || report) {
      cState = report && has(report, "committee-failure") && !passed && !/substitute/i.test(report.what) ? "failed" : "done";
      cDetail = report ? `${niceDate(report.date)}: ${report.what}` : "Committee steps finished";
    } else if (referral) {
      cState = "current";
      cDetail = `${committeesFrom(referral.what)} (sent ${niceDate(referral.date)})`;
    }
    steps.push({ title: `${ch} committee hearings`, state: cState, detail: cDetail, chamber: ch, committee: referral ? committeesFrom(referral.what) : "" });

    let fState = "pending", fDetail = "";
    if (passed) { fState = "done"; fDetail = `Passed ${niceDate(passed.date)}`; }
    else if (failed) { fState = "failed"; fDetail = `${niceDate(failed.date)}: ${failed.what}`; }
    else if (cState === "done") { fState = "current"; fDetail = "Waiting for a vote of the full " + ch; }
    steps.push({ title: `${ch} floor vote`, state: fState, detail: fDetail, chamber: ch });
  }
  chamberSteps(origin);
  if (twoChambers) chamberSteps(other);

  if (toGovernor) {
    const sig = h.find((a) => has(a, "executive-signature") || has(a, "became-law"));
    const veto = h.find((a) => has(a, "executive-veto"));
    const recv = h.find((a) => has(a, "executive-receipt"));
    let st = "pending", d = "";
    if (sig) { st = "done"; d = `Signed ${niceDate(sig.date)}`; }
    else if (veto) { st = "failed"; d = `Vetoed ${niceDate(veto.date)}`; }
    else if (recv || b.status === "Passed both chambers") { st = "current"; d = recv ? `Sent to the Governor ${niceDate(recv.date)}` : "Waiting for the Governor"; }
    steps.push({ title: "Governor signs or vetoes", state: st, detail: d });
  } else if (/joint resolution/.test(t)) {
    const done = steps.every((s) => s.state === "done");
    steps.push({ title: "Goes to voters (constitutional amendment)", state: done ? "current" : "pending",
      detail: done ? "Passed the Legislature; goes on a future ballot" : "" });
  }

  // Once something failed, later steps can't happen.
  const failIdx = steps.findIndex((s) => s.state === "failed");
  if (failIdx >= 0) steps.slice(failIdx + 1).forEach((s) => { s.state = "pending"; s.detail = ""; });
  return steps;
}

function nextStepText(b, steps) {
  if (steps.some((s) => s.state === "failed")) return `Stopped: ${steps.find((s) => s.state === "failed").detail}`;
  const cur = steps.find((s) => s.state === "current");
  if (!cur) {
    if (steps.every((s) => s.state === "done")) return "Finished: this bill has completed every step.";
    return "Waiting to be sent to a committee.";
  }
  if (/committee/.test(cur.title)) return `Waiting for a hearing in: ${cur.committee || cur.chamber + " committee"}`;
  return cur.detail || cur.title;
}

function hearingsFor(b) {
  const id = normId(b.id);
  return events.filter((e) => (e.bills || []).some((x) => normId(x) === id) && (daysFromToday(e.date) ?? 0) >= 0);
}

/* ---------- pieces of HTML ---------- */
function stepsHtml(steps) {
  return `<ol class="steps">${steps.map((s, i) => `
    <li class="step ${s.state}">
      <span class="dot">${s.state === "done" ? "✓" : s.state === "failed" ? "✕" : i + 1}</span>
      <div><div class="step-title">${esc(s.title)}</div>${s.detail ? `<div class="step-detail">${esc(s.detail)}</div>` : ""}</div>
    </li>`).join("")}</ol>`;
}

function votesHtml(b) {
  const votes = b.votes || [];
  if (!votes.length) return '<p class="muted">No recorded roll-call votes yet. Committee and voice votes are often not recorded by name.</p>';
  const rows = [...votes].reverse().map((v) => {
    const groups = Object.entries(v.members || {}).filter(([, names]) => names.length);
    const who = groups.length ? `<details class="who"><summary>How each member voted</summary><div class="who-cols">${
      groups.map(([opt, names]) => `<div><h4 class="${opt === "yes" ? "yes" : opt === "no" ? "no" : ""}">${esc(opt)} (${names.length})</h4><p>${names.map(esc).join(", ")}</p></div>`).join("")
    }</div></details>` : "";
    return `<tr>
      <td>${esc(niceDate(v.date))}</td>
      <td>${esc(v.where || v.chamber)}<div class="muted">${esc(v.motion)}</div>${who}</td>
      <td><span class="${/pass/i.test(v.result) ? "yes" : /fail/i.test(v.result) ? "no" : ""}">${esc(v.result)}</span></td>
      <td><span class="yes">${v.yes}</span>–<span class="no">${v.no}</span>${v.other ? `<span class="muted hide-sm"> (${v.other} other)</span>` : ""}</td>
    </tr>`;
  }).join("");
  return `<table class="votes"><thead><tr><th>Date</th><th>Vote</th><th>Result</th><th>Yes–No</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function hearingsHtml(b) {
  return hearingsFor(b).map((e) =>
    `<div class="hearing">📅 <strong>Upcoming:</strong> ${esc(e.name)} — ${esc(niceDateTime(e.date))}${e.where ? `, ${esc(e.where)}` : ""}</div>`).join("");
}

function billCard(b) {
  const lead = b.sponsors.find((s) => s.primary) || b.sponsors[0];
  return `<article class="bill" data-id="${esc(b.id)}">
    <div><span class="id">${esc(b.id)}</span><span class="${pillClass(b.status)}">${esc(b.status)}</span></div>
    <button class="star ${starred.has(b.id) ? "on" : ""}" data-star="${esc(b.id)}" aria-label="${starred.has(b.id) ? "Stop tracking" : "Track this bill"}" title="${starred.has(b.id) ? "Stop tracking" : "Track this bill"}">★</button>
    <div class="title">${esc(b.title)}</div>
    <div class="sub">${lead ? "Sponsor: " + esc(lead.name) + " · " : ""}${esc(b.chamber)} · Last action ${esc(niceDate(b.last_action_date))}: ${esc(b.last_action)}</div>
  </article>`;
}

function listHtml(bills, emptyText) {
  if (!allBills.length) return '<p class="empty">No bills loaded yet. On GitHub, open the Actions tab and run “Update bills”.</p>';
  if (!bills.length) return `<p class="empty">${emptyText}</p>`;
  return bills.slice(0, 300).map(billCard).join("") +
    (bills.length > 300 ? '<p class="empty">Showing the first 300. Search or filter to narrow it down.</p>' : "");
}

/* ---------- tabs ---------- */
function matches(b, q) {
  if (!q) return true;
  const hay = [b.id, b.id.replace(/\s/g, ""), b.title, b.subjects.join(" "), b.sponsors.map((s) => s.name).join(" ")]
    .join(" ").toLowerCase();
  return q.split(/\s+/).every((word) => hay.includes(word));
}

function renderAll() {
  const q = $("search").value.trim().toLowerCase();
  const chamber = $("chamber").value, status = $("status").value, type = $("type").value, subject = $("subject").value;
  const shown = allBills.filter((b) =>
    matches(b, q) && (!chamber || b.chamber === chamber) && (!status || b.status === status) &&
    (!type || b.type === type) && (!subject || b.subjects.includes(subject)));
  $("count").textContent = allBills.length ? `Showing ${shown.length} of ${allBills.length} bills` : "";
  $("list").innerHTML = listHtml(shown, "No bills match. Try a different search or filter.");
}

function renderTracked() {
  const bills = allBills.filter((b) => starred.has(b.id));
  $("trackedCount").textContent = starred.size || "";
  if (!bills.length) {
    $("trackedList").innerHTML = '<p class="empty">You aren\'t tracking any bills yet. Go to <a href="#all">All Bills</a> or <a href="#subjects">By Subject</a> and click the ★ next to a bill.</p>';
    return;
  }
  $("trackedList").innerHTML = bills.map((b) => {
    const steps = stagesFor(b);
    return `<article class="track">
      <div class="track-head">
        <div><span class="id">${esc(b.id)}</span><span class="${pillClass(b.status)}">${esc(b.status)}</span>
          <p class="title">${esc(b.title)}</p></div>
        <button class="star on" data-star="${esc(b.id)}" aria-label="Stop tracking" title="Stop tracking">★</button>
      </div>
      <div class="next"><strong>Where it is now:</strong> ${esc(nextStepText(b, steps))}</div>
      ${hearingsHtml(b)}
      ${stepsHtml(steps)}
      <h3>How members voted</h3>
      ${votesHtml(b)}
      <p><button class="linkbtn" data-open="${esc(b.id)}">See full history and sponsors</button>${b.link ? ` · <a href="${esc(b.link)}" target="_blank" rel="noopener">Official page</a>` : ""}</p>
    </article>`;
  }).join("");
}

function subjectCounts() {
  const counts = new Map();
  allBills.forEach((b) => b.subjects.forEach((s) => counts.set(s, (counts.get(s) || 0) + 1)));
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function renderSubjects() {
  const q = $("subjectSearch").value.trim().toLowerCase();
  const counts = subjectCounts().filter(([s]) => !q || s.toLowerCase().includes(q));
  $("subjectGrid").innerHTML = counts.length
    ? counts.map(([s, n]) => `<button class="chip ${s === activeSubject ? "active" : ""}" data-subject="${esc(s)}">${esc(s)}<b>${n}</b></button>`).join("")
    : '<p class="muted">No subjects found.</p>';
  if (!activeSubject) { $("subjectBills").innerHTML = ""; return; }
  const bills = allBills.filter((b) => b.subjects.includes(activeSubject));
  const byStatus = {};
  bills.forEach((b) => { byStatus[b.status] = (byStatus[b.status] || 0) + 1; });
  $("subjectBills").innerHTML = `<h3>${esc(activeSubject)}: ${bills.length} bill${bills.length === 1 ? "" : "s"}</h3>
    <p class="muted">${Object.entries(byStatus).map(([s, n]) => `${n} ${esc(s.toLowerCase())}`).join(" · ")}</p>
    <div class="list">${listHtml(bills, "No bills.")}</div>`;
}

function calBox(d) {
  const t = toDate(d);
  return `<div class="cal"><div class="m">${t ? t.toLocaleDateString(undefined, { month: "short" }) : ""}</div><div class="d">${t ? t.getDate() : "?"}</div></div>`;
}
function whenText(d, end) {
  const n = daysFromToday(d), e = end ? daysFromToday(end) : n;
  if (n === null) return "";
  if (n <= 0 && e >= 0) return "Today";
  if (n === 1) return "Tomorrow";
  if (n > 1) return `In ${n} days`;
  return "Past";
}

function renderDates() {
  const sorted = [...importantDates].sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  $("dateList").innerHTML = sorted.length ? sorted.map((d) => {
    const n = daysFromToday(d.end || d.date);
    const cls = n !== null && n < 0 ? "past" : n !== null && n <= 14 ? "soon" : "";
    return `<div class="date ${cls}">${calBox(d.date)}<div>
      <span class="when">${esc(whenText(d.date, d.end))}</span>
      <h4>${esc(d.title)}</h4>
      <p>${esc(niceDate(d.date))}${d.end ? " – " + esc(niceDate(d.end)) : ""}${d.details ? " · " + esc(d.details) : ""}</p>
    </div></div>`;
  }).join("") : '<p class="empty">No dates listed yet.</p>';

  const upcoming = events.filter((e) => (daysFromToday(e.date) ?? -1) >= 0);
  $("eventList").innerHTML = upcoming.length ? upcoming.slice(0, 100).map((e) => {
    const bills = (e.bills || []).map((x) => {
      const match = allBills.find((b) => normId(b.id) === normId(x));
      return match ? `<button class="linkbtn" data-open="${esc(match.id)}">${esc(match.id)}</button>${starred.has(match.id) ? " ★" : ""}` : esc(x);
    }).join(", ");
    return `<div class="date">${calBox(e.date)}<div>
      <span class="when">${esc(whenText(e.date))} · ${esc(niceDateTime(e.date))}</span>
      <h4>${esc(e.name)}</h4>
      <p>${e.where ? esc(e.where) : ""}${bills ? `<br>Bills on the agenda: ${bills}` : ""}</p>
    </div></div>`;
  }).join("") : `<p class="empty">No upcoming hearings are listed right now. Hearing schedules usually appear once the session starts.
      You can also check the official <a href="https://www.nmlegis.gov/Calendar/Session" target="_blank" rel="noopener">session calendar</a>.</p>`;
}

function showDetail(id) {
  const b = allBills.find((x) => x.id === id);
  if (!b) return;
  const steps = stagesFor(b);
  const sponsors = b.sponsors.map((s) => esc(s.name) + (s.primary ? " (lead)" : "")).join(", ") || "Not listed";
  const rows = [...b.history].reverse().map((h) =>
    `<tr><td>${esc(niceDate(h.date))}</td><td>${esc(h.where)}</td><td>${esc(h.what)}</td></tr>`).join("");
  $("detailBody").innerHTML = `
    <h2>${esc(b.id)} <button class="star ${starred.has(b.id) ? "on" : ""}" data-star="${esc(b.id)}" title="Track this bill">★</button></h2>
    <p><strong>${esc(b.title)}</strong></p>
    <p><span class="${pillClass(b.status)}" style="margin:0">${esc(b.status)}</span></p>
    <div class="next"><strong>Where it is now:</strong> ${esc(nextStepText(b, steps))}</div>
    ${hearingsHtml(b)}
    <p><strong>Sponsors:</strong> ${sponsors}</p>
    ${b.subjects.length ? `<p><strong>Subjects:</strong> ${esc(b.subjects.join(", "))}</p>` : ""}
    ${b.link ? `<p><a href="${esc(b.link)}" target="_blank" rel="noopener">Full bill text and official page →</a></p>` : ""}
    <h3>Progress</h3>${stepsHtml(steps)}
    <h3>How members voted</h3>${votesHtml(b)}
    <h3>Full history</h3>
    <table class="hist">${rows || "<tr><td>No actions yet</td></tr>"}</table>`;
  if (!$("detail").open) $("detail").showModal();
}

function renderEverything() {
  renderAll(); renderTracked(); renderSubjects(); renderDates();
}

function showTab() {
  const tab = (location.hash || "#all").slice(1);
  const valid = ["all", "tracked", "subjects", "dates"].includes(tab) ? tab : "all";
  document.querySelectorAll(".tab").forEach((s) => { s.hidden = s.id !== "tab-" + valid; });
  document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === valid));
}

/* ---------- events ---------- */
document.addEventListener("click", (e) => {
  const star = e.target.closest("[data-star]");
  if (star) {
    e.stopPropagation();
    const id = star.dataset.star;
    starred.has(id) ? starred.delete(id) : starred.add(id);
    saveStars();
    renderEverything();
    if ($("detail").open) showDetail(id);
    return;
  }
  const opener = e.target.closest("[data-open]");
  if (opener) { showDetail(opener.dataset.open); return; }
  const chip = e.target.closest("[data-subject]");
  if (chip) {
    activeSubject = chip.dataset.subject === activeSubject ? "" : chip.dataset.subject;
    renderSubjects();
    if (activeSubject) $("subjectBills").scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const card = e.target.closest(".bill");
  if (card) showDetail(card.dataset.id);
});
$("close").addEventListener("click", () => $("detail").close());
$("detail").addEventListener("click", (e) => { if (e.target === $("detail")) $("detail").close(); });
["search", "chamber", "status", "type", "subject"].forEach((id) =>
  $(id).addEventListener(id === "search" ? "input" : "change", renderAll));
$("subjectSearch").addEventListener("input", renderSubjects);
window.addEventListener("hashchange", showTab);
showTab();

function fillSelect(id, values) {
  const sel = $(id);
  [...new Set(values)].filter(Boolean).sort().forEach((v) => {
    const o = document.createElement("option");
    o.textContent = v;
    sel.appendChild(o);
  });
}

/* ---------- load data ---------- */
Promise.all([
  fetch("data/bills.json", { cache: "no-store" }).then((r) => r.json()),
  fetch("data/dates.json", { cache: "no-store" }).then((r) => r.json()).catch(() => ({ dates: [] })),
]).then(([data, dates]) => {
  allBills = (data.bills || []).map((b) => ({ votes: [], subjects: [], sponsors: [], history: [], ...b }));
  events = data.events || [];
  importantDates = dates.dates || [];
  $("meta").textContent = data.session_name
    ? `${data.session_name} · ${allBills.length} bills · updated ${niceDate(data.updated)}`
    : "Bills haven't been loaded yet.";
  fillSelect("status", allBills.map((b) => b.status));
  fillSelect("type", allBills.map((b) => b.type));
  fillSelect("subject", allBills.flatMap((b) => b.subjects));
  renderEverything();
}).catch(() => {
  $("meta").textContent = "Couldn't load the bill list.";
  renderEverything();
});
