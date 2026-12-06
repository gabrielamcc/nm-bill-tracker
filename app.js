// New Mexico Bill Tracker | Alarid Consulting
// Reads: data/bills.json, data/dates.json, data/key-bills.txt, data/news.json, data/talking-points.json

let allBills = [];
let events = [];
let importantDates = [];
let keyBills = new Map();      // normalized id -> note
let talking = {};              // bill id -> talking points
let news = { summary: "", articles: [] };
let starred = loadStars();
let activeSubject = "";

const $ = (id) => document.getElementById(id);

/* ---------- helpers ---------- */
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
function niceDate(d, opts) {
  const t = toDate(d);
  return t ? t.toLocaleDateString(undefined, opts || { year: "numeric", month: "short", day: "numeric" }) : (d || "");
}
function niceDateTime(d) {
  const t = toDate(d);
  if (!t) return d || "";
  const hasTime = d.length > 10 && !/T00:00(:00)?/.test(d);
  return t.toLocaleString(undefined, hasTime
    ? { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }
    : { weekday: "short", month: "short", day: "numeric" });
}
function daysFromToday(d) {
  const t = toDate(d);
  if (!t) return null;
  const a = new Date(); a.setHours(12, 0, 0, 0);
  const b = new Date(t); b.setHours(12, 0, 0, 0);
  return Math.round((b - a) / 86400000);
}
function timeAgo(d) {
  const t = toDate(d);
  if (!t) return "";
  const h = Math.round((Date.now() - t) / 3600000);
  if (h < 1) return "just now";
  if (h < 24) return `${h}h ago`;
  const days = Math.round(h / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
function pillClass(status) {
  if (/Signed|Passed both|Governor/.test(status)) return "pill good";
  if (/Vetoed|Failed/.test(status)) return "pill bad";
  return "pill";
}
const normId = (id) => String(id || "").replace(/\s+/g, "").toUpperCase();
const has = (a, kind) => (a.kinds || []).some((k) => k === kind || k.startsWith(kind));
const isKey = (b) => keyBills.has(normId(b.id));
const keyNote = (b) => keyBills.get(normId(b.id)) || "";
const findBill = (id) => allBills.find((b) => normId(b.id) === normId(id));

/* ---------- where is the bill? ---------- */
function committeesFrom(text) {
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
  steps.push({ title: `Introduced in the ${origin}`, state: intro ? "done" : "pending", detail: intro ? niceDate(intro.date) : "" });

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
    steps.push({ title: "Goes to voters (constitutional amendment)", state: done ? "current" : "pending", detail: done ? "Passed the Legislature; goes on a future ballot" : "" });
  }
  const failIdx = steps.findIndex((s) => s.state === "failed");
  if (failIdx >= 0) steps.slice(failIdx + 1).forEach((s) => { s.state = "pending"; s.detail = ""; });
  return steps;
}

function nextStepText(b, steps) {
  const failed = steps.find((s) => s.state === "failed");
  if (failed) return `Stopped: ${failed.detail}`;
  const cur = steps.find((s) => s.state === "current");
  if (!cur) return steps.every((s) => s.state === "done") ? "Finished: completed every step." : "Waiting to be sent to a committee.";
  if (/committee/.test(cur.title)) return `Waiting for a hearing in: ${cur.committee || cur.chamber + " committee"}`;
  return cur.detail || cur.title;
}

function hearingsFor(b) {
  const id = normId(b.id);
  return events.filter((e) => (e.bills || []).some((x) => normId(x) === id) && (daysFromToday(e.date) ?? 0) >= 0);
}

/* ---------- HTML pieces ---------- */
const progressHtml = (steps) => `<div class="progress" title="${esc(steps.map((s) => s.title + ": " + s.state).join(" · "))}">${steps.map((s) => `<i class="${s.state}"></i>`).join("")}</div>`;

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
    return `<tr><td>${esc(niceDate(v.date))}</td>
      <td>${esc(v.where || v.chamber)}<div class="muted">${esc(v.motion)}</div>${who}</td>
      <td><span class="${/pass/i.test(v.result) ? "yes" : /fail/i.test(v.result) ? "no" : ""}">${esc(v.result)}</span></td>
      <td><span class="yes">${v.yes}</span>–<span class="no">${v.no}</span>${v.other ? `<span class="muted"> (${v.other} other)</span>` : ""}</td></tr>`;
  }).join("");
  return `<table class="votes"><thead><tr><th>Date</th><th>Vote</th><th>Result</th><th>Yes–No</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function hearingsHtml(b) {
  return hearingsFor(b).map((e) =>
    `<div class="hearing">📅 <strong>Upcoming:</strong> ${esc(e.name)} — ${esc(niceDateTime(e.date))}${e.where ? `, ${esc(e.where)}` : ""}</div>`).join("");
}

function tpFor(b) {
  return talking[b.id] || Object.entries(talking).find(([k]) => normId(k) === normId(b.id))?.[1];
}

function tpParts(tp) {
  return {
    facts: tp.key_facts || tp.talking_points || [],
    pro: tp.arguments_for || tp.supporters_say || [],
    con: tp.arguments_against || tp.concerns || [],
  };
}

function talkingHtml(b) {
  const tp = tpFor(b);
  if (!tp) return '<div class="tp"><p class="muted">Talking points for this bill will appear after the next update (twice a day).</p></div>';
  const { facts, pro, con } = tpParts(tp);
  const item = (x) => typeof x === "string" ? `<li>${esc(x)}</li>` : `<li><b>${esc(x.point)}</b>${x.detail ? `<span>${esc(x.detail)}</span>` : ""}</li>`;
  const list = (items) => items.length ? `<ul>${items.map(item).join("")}</ul>` : '<p class="muted">None listed.</p>';
  const questions = tp.questions_to_ask || [];
  return `<div class="tp">
    <h4>Summary</h4><p>${esc(tp.summary)}</p>
    ${facts.length ? `<h4>Key facts</h4>${list(facts)}` : ""}
    <div class="cols2">
      <div class="pro"><h4>Arguments for</h4>${list(pro)}</div>
      <div class="con"><h4>Arguments against</h4>${list(con)}</div>
    </div>
    ${tp.likely_supporters || tp.likely_opponents ? `<div class="cols2">
      <div><h4>Likely supporters</h4><p>${esc(tp.likely_supporters || "Not clear from the bill")}</p></div>
      <div><h4>Likely opponents</h4><p>${esc(tp.likely_opponents || "Not clear from the bill")}</p></div></div>` : ""}
    ${questions.length ? `<h4>Questions to ask</h4>${list(questions)}` : ""}
    ${tp.status_line ? `<h4>Where it stands</h4><p>${esc(tp.status_line)}</p>` : ""}
    <div class="btn-row" style="margin-top:10px">
      <button class="btn light" data-copy="${esc(b.id)}" data-side="all">Copy all</button>
      <button class="btn light" data-copy="${esc(b.id)}" data-side="for">Copy “for”</button>
      <button class="btn light" data-copy="${esc(b.id)}" data-side="against">Copy “against”</button>
    </div>
    <p class="fine">AI-generated from the ${esc(tp.based_on || "bill information")} on ${esc(niceDate(tp.written))}. Review before using.</p>
  </div>`;
}

function tpPlainText(b, side) {
  const tp = tpFor(b);
  if (!tp) return "";
  const { facts, pro, con } = tpParts(tp);
  const line = (x) => typeof x === "string" ? "• " + x : `• ${x.point}${x.detail ? " " + x.detail : ""}`;
  const sec = (title, items) => items.length ? `\n${title}\n${items.map(line).join("\n")}\n` : "";
  const head = `${b.id}: ${b.title}\n\n${tp.summary}\n`;
  if (side === "for") return head + sec("Arguments for", pro);
  if (side === "against") return head + sec("Arguments against", con);
  return head + sec("Key facts", facts) + sec("Arguments for", pro) + sec("Arguments against", con) +
    sec("Questions to ask", tp.questions_to_ask || []) +
    (tp.status_line ? "\nWhere it stands\n" + tp.status_line + "\n" : "");
}

function billCard(b) {
  const lead = b.sponsors.find((s) => s.primary) || b.sponsors[0];
  const steps = stagesFor(b);
  return `<article class="bill ${isKey(b) ? "is-key" : ""}" data-id="${esc(b.id)}">
    <div class="bill-top">${isKey(b) ? '<span class="keytag">Key Watch</span>' : ""}<span class="id">${esc(b.id)}</span><span class="${pillClass(b.status)}">${esc(b.status)}</span></div>
    <button class="star ${starred.has(b.id) ? "on" : ""}" data-star="${esc(b.id)}" title="${starred.has(b.id) ? "Stop tracking" : "Track this bill"}">★</button>
    <div class="title">${esc(b.title)}</div>
    ${progressHtml(steps)}
    <div class="sub">${lead ? esc(lead.name) + " · " : ""}${esc(niceDate(b.last_action_date))}: ${esc(b.last_action)}</div>
  </article>`;
}

function keyCard(b) {
  const steps = stagesFor(b);
  const note = keyNote(b);
  return `<article class="bill is-key" data-id="${esc(b.id)}">
    <div class="bill-top"><span class="id">${esc(b.id)}</span><span class="${pillClass(b.status)}">${esc(b.status)}</span></div>
    <button class="star ${starred.has(b.id) ? "on" : ""}" data-star="${esc(b.id)}" title="Track this bill">★</button>
    ${note ? `<div class="note">${esc(note)}</div>` : ""}
    <div class="title">${esc(b.title)}</div>
    ${progressHtml(steps)}
    <div class="where">${esc(nextStepText(b, steps))}</div>
    ${hearingsHtml(b)}
    <div class="btn-row"><button class="btn" data-open="${esc(b.id)}" data-focus="tp">Talking points</button><button class="btn light" data-open="${esc(b.id)}">Details</button></div>
  </article>`;
}

function listHtml(bills, emptyText) {
  if (!allBills.length) return '<p class="empty">No bills loaded yet. On GitHub, open the Actions tab and run “Update bills”.</p>';
  if (!bills.length) return `<p class="empty">${emptyText}</p>`;
  return bills.slice(0, 300).map(billCard).join("") +
    (bills.length > 300 ? '<p class="empty">Showing the first 300. Search or filter to narrow it down.</p>' : "");
}

/* ---------- dashboard ---------- */
function renderStats() {
  const count = (fn) => allBills.filter(fn).length;
  const stats = [
    ["Bills introduced", allBills.length, "", ""],
    ["Key Watch", allBills.filter(isKey).length, "key", "key"],
    ["In committee", count((b) => b.status === "In committee"), "", "In committee"],
    ["Passed one chamber", count((b) => b.status === "Passed one chamber"), "", "Passed one chamber"],
    ["Passed both", count((b) => b.status === "Passed both chambers" || b.status === "On the Governor's desk"), "good", "Passed both chambers"],
    ["Signed into law", count((b) => b.status === "Signed into law"), "good", "Signed into law"],
  ];
  $("stats").innerHTML = stats.map(([label, n, cls, filter]) =>
    `<div class="stat ${cls}" data-stat="${esc(filter)}"><b>${n}</b><span>${esc(label)}</span></div>`).join("");
}

function renderKey() {
  const bills = [...keyBills.keys()].map((k) => findBill(k)).filter(Boolean);
  const missing = [...keyBills.keys()].filter((k) => !findBill(k));
  $("keyBills").innerHTML = bills.length
    ? bills.map(keyCard).join("") + (missing.length ? `<p class="muted">Not found in this session yet: ${missing.map(esc).join(", ")}</p>` : "")
    : `<p class="empty">No Key Watch bills yet. Add bill numbers to the Key Watch list (use “Admin: edit list” above) and they'll show here for everyone.</p>`;
}

function renderTrackedMini() {
  const bills = allBills.filter((b) => starred.has(b.id));
  $("trackedMini").innerHTML = bills.length
    ? `<table class="mini">${bills.slice(0, 8).map((b) => {
        const steps = stagesFor(b);
        return `<tr data-open="${esc(b.id)}"><td><span class="id">${esc(b.id)}</span></td><td>${esc(nextStepText(b, steps))}${progressHtml(steps)}</td><td class="when">${esc(niceDate(b.last_action_date, { month: "short", day: "numeric" }))}</td></tr>`;
      }).join("")}</table>${bills.length > 8 ? `<p class="muted"><a href="#tracked">See all ${bills.length} →</a></p>` : ""}`
    : '<p class="empty">Click the ★ on any bill to track it. Your tracked bills show here.</p>';
}

function renderActivity() {
  const recent = [...allBills].sort((a, b) => (b.last_action_date || "").localeCompare(a.last_action_date || "")).slice(0, 10);
  $("activity").innerHTML = recent.length
    ? `<table class="mini">${recent.map((b) => `<tr data-open="${esc(b.id)}">
        <td class="when">${esc(niceDate(b.last_action_date, { month: "short", day: "numeric" }))}</td>
        <td><span class="id">${esc(b.id)}</span> ${isKey(b) ? '<span class="keytag">Key</span>' : ""} ${esc(b.last_action)}<div class="muted">${esc(b.title.slice(0, 110))}${b.title.length > 110 ? "…" : ""}</div></td>
      </tr>`).join("")}</table>`
    : '<p class="empty">No activity yet.</p>';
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
  return "";
}

function renderDates() {
  const sorted = [...importantDates].sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  $("dateList").innerHTML = sorted.length ? sorted.map((d) => {
    const n = daysFromToday(d.end || d.date);
    return `<div class="mdate ${n !== null && n < 0 ? "past" : ""}" title="${esc(d.details || "")}">${calBox(d.date)}<div>
      <span class="soon-tag">${esc(whenText(d.date, d.end))}</span>
      <h4>${esc(d.title)}</h4>
      <p>${esc(niceDate(d.date))}${d.end ? " – " + esc(niceDate(d.end)) : ""}</p>
    </div></div>`;
  }).join("") : '<p class="muted">No dates listed yet.</p>';

  const upcoming = events.filter((e) => (daysFromToday(e.date) ?? -1) >= 0).slice(0, 8);
  $("eventList").innerHTML = upcoming.length ? upcoming.map((e) => {
    const bills = (e.bills || []).map((x) => {
      const m = findBill(x);
      return m ? `<button class="linkbtn" data-open="${esc(m.id)}">${esc(m.id)}</button>` : esc(x);
    }).join(", ");
    return `<div class="mdate">${calBox(e.date)}<div>
      <span class="soon-tag">${esc(whenText(e.date))}</span>
      <h4>${esc(e.name)}</h4>
      <p>${esc(niceDateTime(e.date))}${e.where ? " · " + esc(e.where) : ""}${bills ? `<br>Bills: ${bills}` : ""}</p>
    </div></div>`;
  }).join("") : `<p class="muted">No hearings listed right now. Schedules usually appear once the session starts. See the official <a href="https://www.nmlegis.gov/Calendar/Session" target="_blank" rel="noopener">session calendar</a>.</p>`;
}

function renderNews() {
  const arts = news.articles || [];
  $("news").innerHTML = (news.summary ? `<div class="news-sum"><b>Today at the Roundhouse</b>${esc(news.summary)}</div>` : "") +
    (arts.length ? arts.slice(0, 10).map((a) => `<div class="news-item">
        <a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.title)}</a>
        <p>${esc(a.source)}${a.date ? " · " + esc(timeAgo(a.date)) : ""}</p></div>`).join("")
      : '<p class="muted">News headlines will appear after the next daily update.</p>');
}

/* ---------- other tabs ---------- */
function matches(b, q) {
  if (!q) return true;
  const hay = [b.id, b.id.replace(/\s/g, ""), b.title, b.subjects.join(" "), b.sponsors.map((s) => s.name).join(" ")].join(" ").toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

function renderAll() {
  const q = $("search").value.trim().toLowerCase();
  const chamber = $("chamber").value, status = $("status").value, type = $("type").value, subject = $("subject").value;
  const keyOnly = $("keyOnly").checked;
  const shown = allBills.filter((b) =>
    matches(b, q) && (!chamber || b.chamber === chamber) && (!status || b.status === status) &&
    (!type || b.type === type) && (!subject || b.subjects.includes(subject)) && (!keyOnly || isKey(b)));
  shown.sort((a, b) => (isKey(b) - isKey(a)));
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
  bills.sort((a, b) => (isKey(b) - isKey(a)));
  $("trackedList").innerHTML = bills.map((b) => {
    const steps = stagesFor(b);
    return `<article class="track ${isKey(b) ? "is-key" : ""}">
      <div class="track-head">
        <div>${isKey(b) ? '<span class="keytag">Key Watch</span> ' : ""}<span class="id">${esc(b.id)}</span> <span class="${pillClass(b.status)}">${esc(b.status)}</span>
          ${keyNote(b) ? `<div class="note">${esc(keyNote(b))}</div>` : ""}
          <p class="title">${esc(b.title)}</p></div>
        <button class="star on" data-star="${esc(b.id)}" title="Stop tracking">★</button>
      </div>
      <div class="track-body">
        <div class="track-left">
          <div class="where"><strong>Where it is now:</strong> ${esc(nextStepText(b, steps))}</div>
          ${hearingsHtml(b)}
          <h3>Progress</h3>${stepsHtml(steps)}
          <h3>How members voted</h3>${votesHtml(b)}
          <p><button class="linkbtn" data-open="${esc(b.id)}">Full history and sponsors</button>${b.link ? ` · <a href="${esc(b.link)}" target="_blank" rel="noopener">Official page</a>` : ""}</p>
        </div>
        <div class="track-right">
          <h3>Talking points: for and against</h3>${talkingHtml(b)}
        </div>
      </div>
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
  if (!activeSubject && counts.length && !q) activeSubject = counts[0][0];
  $("subjectGrid").innerHTML = counts.length
    ? counts.map(([s, n]) => `<button class="subj ${s === activeSubject ? "active" : ""}" data-subject="${esc(s)}"><span>${esc(s)}</span><b>${n}</b></button>`).join("")
    : '<p class="muted">No subjects found.</p>';
  if (!activeSubject) { $("subjectBills").innerHTML = '<p class="empty">Pick a subject.</p>'; return; }
  const bills = allBills.filter((b) => b.subjects.includes(activeSubject)).sort((a, b) => (isKey(b) - isKey(a)));
  const byStatus = {};
  bills.forEach((b) => { byStatus[b.status] = (byStatus[b.status] || 0) + 1; });
  $("subjectBills").innerHTML = `<h2>${esc(activeSubject)}</h2>
    <p class="muted">${bills.length} bill${bills.length === 1 ? "" : "s"} · ${Object.entries(byStatus).map(([s, n]) => `${n} ${esc(s.toLowerCase())}`).join(" · ")}</p>
    <div class="card-grid">${listHtml(bills, "No bills.")}</div>`;
}

function showDetail(id, focus) {
  const b = findBill(id);
  if (!b) return;
  const steps = stagesFor(b);
  const sponsors = b.sponsors.map((s) => esc(s.name) + (s.primary ? " (lead)" : "")).join(", ") || "Not listed";
  const rows = [...b.history].reverse().map((h) => `<tr><td>${esc(niceDate(h.date))}</td><td>${esc(h.where)}</td><td>${esc(h.what)}</td></tr>`).join("");
  $("detailBody").innerHTML = `
    <h2>${isKey(b) ? '<span class="keytag">Key Watch</span> ' : ""}${esc(b.id)} <button class="star ${starred.has(b.id) ? "on" : ""}" data-star="${esc(b.id)}" title="Track this bill">★</button></h2>
    ${keyNote(b) ? `<div class="note">${esc(keyNote(b))}</div>` : ""}
    <p><strong>${esc(b.title)}</strong></p>
    <p><span class="${pillClass(b.status)}">${esc(b.status)}</span></p>
    <div class="detail-body">
      <div class="left">
        <div class="where"><strong>Where it is now:</strong> ${esc(nextStepText(b, steps))}</div>
        ${hearingsHtml(b)}
        <h3>Progress</h3>${stepsHtml(steps)}
        <h3>Sponsors</h3><p>${sponsors}</p>
        ${b.subjects.length ? `<h3>Subjects</h3><p>${esc(b.subjects.join(", "))}</p>` : ""}
        ${b.link ? `<p><a href="${esc(b.link)}" target="_blank" rel="noopener">Full bill text and official page →</a></p>` : ""}
        <h3>How members voted</h3>${votesHtml(b)}
      </div>
      <div class="right" id="tpAnchor">
        <h3>Talking points: for and against</h3>${talkingHtml(b)}
      </div>
    </div>
    <h3>Full history</h3>
    <table class="hist">${rows || "<tr><td>No actions yet</td></tr>"}</table>`;
  if (!$("detail").open) $("detail").showModal();
  if (focus === "tp" && $("tpAnchor").innerHTML) $("tpAnchor").scrollIntoView({ block: "start" });
}

function renderHero(sessionName) {
  if (sessionName) $("heroTitle").textContent = sessionName;
  const next = [...importantDates].filter((d) => (daysFromToday(d.end || d.date) ?? -1) >= 0)
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  const keyCount = allBills.filter(isKey).length;
  $("heroText").textContent = allBills.length
    ? `Tracking ${allBills.length} bills${keyCount ? `, including ${keyCount} Key Watch bill${keyCount === 1 ? "" : "s"}` : ""}. Updated ${niceDate(lastUpdated)}.`
    : "Bills will appear here once the first update runs.";
  if (next) {
    const n = daysFromToday(next.date);
    $("heroCountdown").innerHTML = n > 0
      ? `<b>${n}</b><span>day${n === 1 ? "" : "s"} until</span><div>${esc(next.title)}</div>`
      : `<b>Today</b><div>${esc(next.title)}</div>`;
  } else $("heroCountdown").innerHTML = "";
}

let lastUpdated = "";
let sessionTitle = "";

function renderEverything() {
  renderHero(sessionTitle);
  renderStats(); renderKey(); renderTrackedMini(); renderActivity(); renderDates(); renderNews();
  renderAll(); renderTracked(); renderSubjects();
}

function showTab() {
  let tab = (location.hash || "#home").slice(1);
  if (tab === "keyWatch") tab = "home";
  const valid = ["home", "all", "tracked", "subjects"].includes(tab) ? tab : "home";
  document.querySelectorAll(".tab").forEach((s) => { s.hidden = s.id !== "tab-" + valid; });
  document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === valid));
}

/* ---------- clicks ---------- */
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
  const copy = e.target.closest("[data-copy]");
  if (copy) {
    const b = findBill(copy.dataset.copy);
    const text = b ? tpPlainText(b, copy.dataset.side) : "";
    const label = copy.textContent;
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject())
      .then(() => { copy.textContent = "Copied ✓"; setTimeout(() => (copy.textContent = label), 2000); })
      .catch(() => { copy.textContent = "Couldn't copy"; });
    return;
  }
  const opener = e.target.closest("[data-open]");
  if (opener) { showDetail(opener.dataset.open, opener.dataset.focus); return; }
  const stat = e.target.closest("[data-stat]");
  if (stat) {
    $("search").value = ""; $("status").value = ""; $("keyOnly").checked = false;
    if (stat.dataset.stat === "key") $("keyOnly").checked = true;
    else if (stat.dataset.stat) $("status").value = stat.dataset.stat;
    renderAll(); location.hash = "#all";
    return;
  }
  const subj = e.target.closest("[data-subject]");
  if (subj) { activeSubject = subj.dataset.subject; renderSubjects(); if (innerWidth < 900) $("subjectBills").scrollIntoView({ behavior: "smooth" }); return; }
  const card = e.target.closest(".bill");
  if (card) showDetail(card.dataset.id);
});
$("close").addEventListener("click", () => $("detail").close());
$("detail").addEventListener("click", (e) => { if (e.target === $("detail")) $("detail").close(); });
["search", "chamber", "status", "type", "subject", "keyOnly"].forEach((id) =>
  $(id).addEventListener(id === "search" ? "input" : "change", renderAll));
$("subjectSearch").addEventListener("input", renderSubjects);
window.addEventListener("hashchange", () => {
  showTab();
  if (location.hash === "#keyWatch") $("keyWatch").scrollIntoView({ behavior: "smooth" });
  else scrollTo(0, 0);
});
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
const getJson = (url, fallback) => fetch(url, { cache: "no-store" }).then((r) => (r.ok ? r.json() : fallback)).catch(() => fallback);
const getText = (url) => fetch(url, { cache: "no-store" }).then((r) => (r.ok ? r.text() : "")).catch(() => "");

Promise.all([
  getJson("data/bills.json", null),
  getJson("data/dates.json", { dates: [] }),
  getText("data/key-bills.txt"),
  getJson("data/news.json", { summary: "", articles: [] }),
  getJson("data/talking-points.json", { bills: {} }),
]).then(([data, dates, keys, newsData, tp]) => {
  data = data || {};
  allBills = (data.bills || []).map((b) => ({ votes: [], subjects: [], sponsors: [], history: [], ...b }));
  events = data.events || [];
  importantDates = dates.dates || [];
  news = newsData || news;
  talking = (tp && tp.bills) || {};
  keys.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).forEach((l) => {
    const [id, ...note] = l.split("|");
    keyBills.set(normId(id), note.join("|").trim());
  });
  lastUpdated = data.updated || "";
  sessionTitle = data.session_name || "";
  $("meta").textContent = data.session_name
    ? `${data.session_name} · ${allBills.length} bills · updated ${niceDate(data.updated)}`
    : "Bills haven't been loaded yet.";
  fillSelect("status", allBills.map((b) => b.status));
  fillSelect("type", allBills.map((b) => b.type));
  fillSelect("subject", allBills.flatMap((b) => b.subjects));
  renderEverything();
});
