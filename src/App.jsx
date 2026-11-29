import { useState, useEffect, useRef, useMemo } from "react";
import Budget from "./Budget.jsx";
import Dashboard, { BestCardWidget, GoLink } from "./Dashboard.jsx";
import Split from "./Split.jsx";
import Accounts from "./Accounts.jsx";
import { isHidden, setHidden, MASK } from "./privacy.js";
import { DEBTORS, personOf, debtOf, debtTotalOf, pendingFor, totalFor, freeSpendingOwner } from "./shares.js";
import { CATEGORIES, CAT_EMOJI, canonCategory, splitByCategory } from "./categories.js";

const SCRIPT_URL = "/api/sheet";
// Expenses saved before "who registered it" existed have no name; they were all entered by the owner.
const LEGACY_OWNER = "Omar";
const CLOSE_DAY = 20;
const DUE_DAY = 17;

// Local calendar date as YYYY-MM-DD. Using toISOString() here would shift to
// tomorrow's date in the evening for any timezone behind UTC (e.g. Puerto Rico).
function localDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth()+1).padStart(2,"0");
  const day = String(d.getDate()).padStart(2,"0");
  return `${y}-${m}-${day}`;
}
function today() { return localDateStr(new Date()); }
// Real amount; messages that get shared always use this one.
function fmtReal(n) {
  const num = parseFloat(n) || 0;
  return new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(num);
}
// What is drawn on screen: the same, or $xxx while "Ocultar números" is on.
function fmt(n) { return isHidden() ? MASK : fmtReal(n); }
function parseAmt(s) {
  if (s === null || s === undefined || s === "") return 0;
  const cleaned = String(s).replace(/[$,\s]/g,"");
  const num = parseFloat(cleaned);
  return isNaN(num) ? 0 : Math.abs(num);
}
function getMonth(dateStr) {
  if (!dateStr) return "";
  return String(dateStr).slice(0, 7);
}
function calcOwedAmt(p, total) {
  if (!p || !p.value) return 0;
  if (p.type === "pct") return (total * (parseFloat(p.value) || 0)) / 100;
  return parseFloat(p.value) || 0;
}
function parseOwedStr(s) {
  if (!s || String(s).trim() === "") return [];
  try {
    const results = [];
    // Matches "Name: $amount" pairs even when several are run together
    // without a separating comma (e.g. "Shel: 8.00 Devin: 3.00").
    const pairRe = /([^:,]+):\s*\$?\s*(-?\d+(?:\.\d+)?)/g;
    String(s).split(",").forEach(part => {
      part = part.trim();
      if (!part) return;
      const matches = [...part.matchAll(pairRe)];
      if (matches.length) {
        matches.forEach(m => {
          const num = parseFloat(m[2]);
          if (!isNaN(num)) results.push({ name: m[1].trim(), type: "fixed", value: String(num) });
        });
        return;
      }
      const num = parseFloat(part.replace(/[$\s]/g, ""));
      if (!isNaN(num)) results.push({ name: "", type: "fixed", value: String(num) });
    });
    return results;
  } catch { return []; }
}
// Filas Por pagar / Pagado (último pago) / Restante. `dark` para el recuadro oscuro de "Todas".
function PayLines({ sum, fmt, dark, total, totalLabel }) {
  const c = dark
    ? { label:"rgba(255,255,255,.78)", sub:"rgba(255,255,255,.6)", value:"#fff", line:"rgba(255,255,255,.18)" }
    : { label:"#64748b", sub:"#94a3b8", value:"#0f172a", line:"#e2e8f0" };
  const row = (label, value, sub, strong) => (
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:10,padding:"5px 0"}}>
      <span style={{fontSize:11,letterSpacing:1,fontWeight:700,color:c.label}}>{label}{sub && <span style={{display:"block",fontSize:10,letterSpacing:0,fontWeight:500,color:c.sub,marginTop:1}}>{sub}</span>}</span>
      <span style={{fontSize:strong?20:15,fontWeight:strong?700:600,color:c.value,fontVariantNumeric:"tabular-nums"}}>{value}</span>
    </div>
  );
  const last = sum.last;
  return (
    <div>
      {totalLabel && row(totalLabel, fmt(total), null, false)}
      {row("POR PAGAR", owedText(sum.porPagar, fmt))}
      {row("PAGADO", last ? fmt(last.amount) : "—", last ? `último pago · ${last.date.slice(5)}${last.by ? ` · ${last.by}` : ""}` : "sin pagos todavía")}
      <div style={{borderTop:`1px solid ${c.line}`,marginTop:2,paddingTop:2}}>{row("RESTANTE", owedText(sum.restante, fmt), null, true)}</div>
    </div>
  );
}

// Lo que falta por pagar; si se pagó de más no se muestra en negativo sino "a favor".
function owedText(n, fmtFn) {
  return n < -0.005 ? `a favor ${fmtFn(-n)}` : fmtFn(Math.max(0, n));
}
// "2026-11-20" -> "20 nov"
function dueLabel(dateStr) {
  if (!dateStr) return "";
  const [, m, d] = dateStr.split("-").map(Number);
  return `${d} ${MONTHS_SHORT[m-1].toLowerCase()}`;
}
function owedForExp(ex) {
  if (!ex.owed || !Array.isArray(ex.owed)) return 0;
  return ex.owed.reduce((s,p) => s + (parseFloat(p.value)||0), 0);
}
const MONTH_NAMES = ["Enero","Febrero","Marzo","Abril","Mayo","Junio","Julio","Agosto","Septiembre","Octubre","Noviembre","Diciembre"];
function monthLabel(monthStr) {
  if (!monthStr) return "";
  const [y,m] = monthStr.split("-");
  const idx = parseInt(m,10) - 1;
  return `${MONTH_NAMES[idx]||m} ${y}`;
}
const WEEKDAYS = ["Dom","Lun","Mar","Mie","Jue","Vie","Sab"];
const MONTHS_SHORT = ["Ene","Feb","Mar","Abr","May","Jun","Jul","Ago","Sep","Oct","Nov","Dic"];
function dayHeaderLabel(dateStr, opts={}) {
  const { relative = true } = opts;
  const [y,m,d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m-1, d);
  if (relative) {
    if (dateStr === today()) return "Hoy";
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    if (dateStr === localDateStr(yesterday)) return "Ayer";
  }
  const label = `${WEEKDAYS[dt.getDay()]} ${d} ${MONTHS_SHORT[m-1]}`;
  return y === new Date().getFullYear() ? label : `${label} ${y}`;
}
function groupByDate(list) {
  const map = new Map();
  for (const ex of list) {
    if (!map.has(ex.date)) map.set(ex.date, []);
    map.get(ex.date).push(ex);
  }
  return [...map.entries()]
    .sort((a,b)=>b[0].localeCompare(a[0]))
    .map(([date,items])=>({ date, items, total: items.reduce((s,e)=>s+e.amount,0) }));
}
// Mensaje con lo que debe cada quien a la cuenta en conjunto. `sections` = [{ who, items }].
function buildShareText(sections) {
  const lines = ["*Lo que debemos a la cuenta*", ""];
  sections.filter(sec => sec.items.length).forEach(sec => {
    lines.push(`*${sec.who} debe ${fmtReal(totalFor(sec.items, sec.who))}*`, "");
    groupByDate(sec.items).forEach(g => {
      g.items.forEach(ex => lines.push(`${dayHeaderLabel(g.date,{relative:false})} · ${ex.desc} - ${fmtReal(ex.amount)} · ${sec.who} debe ${fmtReal(debtOf(ex, sec.who))}`));
    });
    lines.push("");
  });
  return lines.join("\n").trim();
}
function getCycleInfo(closeDay = CLOSE_DAY, dueDay = DUE_DAY) {
  const now = new Date();
  const day = now.getDate();
  const year = now.getFullYear();
  const month = now.getMonth();
  let cycleStart, cycleEnd, dueDate;
  if (day <= closeDay) {
    cycleStart = new Date(year, month - 1, closeDay + 1);
    cycleEnd = new Date(year, month, closeDay);
  } else {
    cycleStart = new Date(year, month, closeDay + 1);
    cycleEnd = new Date(year, month + 1, closeDay);
  }
  // Se paga la primera vez que cae el día de pago después de cerrar el ciclo: el mismo mes si es más tarde
  // que el cierre (cierra el 17, paga el 20), el siguiente si es antes (cierra el 20, paga el 17).
  dueDate = new Date(cycleEnd.getFullYear(), cycleEnd.getMonth() + (dueDay > closeDay ? 0 : 1), dueDay);
  const msPerDay = 1000 * 60 * 60 * 24;
  const daysUntilDue = Math.ceil((dueDate - now) / msPerDay);
  return {
    start: localDateStr(cycleStart),
    end: localDateStr(cycleEnd),
    due: localDateStr(dueDate),
    daysUntilDue,
    isUrgent: daysUntilDue <= 5,
  };
}

async function parseJsonSafe(res) {
  try { return await res.json(); } catch { return null; }
}

// Session token for /api/sheet, held here (not in component state) since
// fetchWithTimeout is a plain module-level function shared by every API call.
let sessionToken = (() => { try { return localStorage.getItem("bolsillo_session"); } catch { return null; } })();
let unauthorizedCb = null;
function getSessionToken() { return sessionToken; }
function setSessionToken(token) {
  sessionToken = token;
  try {
    if (token) localStorage.setItem("bolsillo_session", token);
    else localStorage.removeItem("bolsillo_session");
  } catch {}
}
function onUnauthorized(cb) { unauthorizedCb = cb; }

// Idle tracking lives here (not inside a component) so other code can keep
// the session alive. While Plaid Link is open the user can spend minutes on a
// bank's own page, outside this one, where no activity is seen — without this
// the idle timer signs them out mid-connection and the result is lost.
// A held session is a timestamp, not a timer: timers freeze when the page is
// in the background (iOS), which is exactly when the user is at the bank.
let lastActivity = Date.now();
let sessionHeldUntil = 0;
function noteActivity() { lastActivity = Date.now(); }
function holdSession(maxMs = 15 * 60 * 1000) {
  noteActivity();
  sessionHeldUntil = Date.now() + maxMs;
  return () => { sessionHeldUntil = 0; noteActivity(); };
}
const PLAID_PENDING_KEY = "bolsillo_plaid_pending";
function logout() {
  setSessionToken(null);
  if (unauthorizedCb) unauthorizedCb();
}

// Apps Script can hang far longer than any user should have to wait on a
// loading spinner. Every request to it goes through here so a stuck call
// fails clearly after TIMEOUT_MS instead of spinning indefinitely.
const TIMEOUT_MS = 20000;
async function fetchWithTimeout(url, opts={}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const headers = { ...(opts.headers||{}) };
    if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
    const res = await fetch(url, { ...opts, headers, signal: controller.signal });
    if (res.status === 401) {
      setSessionToken(null);
      if (unauthorizedCb) unauthorizedCb();
    }
    return res;
  } catch (err) {
    if (err.name === "AbortError") throw new Error(`Tiempo de espera agotado (${TIMEOUT_MS/1000}s)`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
function buildOwedStr(expense) {
  return (expense.owed||[]).map(p => {
    const amt = calcOwedAmt(p, expense.amount).toFixed(2);
    return p.name ? `${p.name}: $${amt}` : `$${amt}`;
  }).join(", ");
}
// Builds {read, append, edit, updateStatus, delete} for one "expenses"-shaped
// sheet tab, selected by the action prefix ("" = Discover, "debito-" = Debito).
// Both tabs share the same column layout, so the same requests work for either.
function makeExpenseApi(actionPrefix) {
  async function read() {
    const res = await fetchWithTimeout(`${SCRIPT_URL}?action=${actionPrefix}read`);
    const data = await res.json();
    return data.expenses || [];
  }
  async function append(expense) {
    const res = await fetchWithTimeout(SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action:`${actionPrefix}append`, desc:expense.desc, amount:expense.amount, date:expense.date, category:expense.category||"", owed:buildOwedStr(expense), registradoPor:expense.by||"" }),
    });
    if (!res.ok) throw new Error(`${actionPrefix}append failed: ${res.status}`);
    return parseJsonSafe(res);
  }
  async function edit(expense) {
    const res = await fetchWithTimeout(SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action:`${actionPrefix}edit`, id:String(expense.sheetId), prev:expense.prev, desc:expense.desc, amount:expense.amount, date:expense.date, category:expense.category||"", owed:buildOwedStr(expense) }),
    });
    if (!res.ok) throw new Error(`${actionPrefix}edit failed: ${res.status}`);
    return parseJsonSafe(res);
  }
  async function updateStatus(expense) {
    const res = await fetchWithTimeout(SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action:`${actionPrefix}update`, id:String(expense.sheetId), desc:expense.desc, date:expense.date, amount:String(expense.amount), added:String(expense.added), paid:String(expense.paid), owed:buildOwedStr(expense) }),
    });
    if (!res.ok) throw new Error(`${actionPrefix}update failed: ${res.status}`);
    return parseJsonSafe(res);
  }
  async function del(expense) {
    const res = await fetchWithTimeout(SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action:`${actionPrefix}delete`, id:String(expense.sheetId), desc:expense.desc, date:expense.date, amount:String(expense.amount) }),
    });
    if (!res.ok) throw new Error(`${actionPrefix}delete failed: ${res.status}`);
    return parseJsonSafe(res);
  }
  return { read, append, edit, updateStatus, delete: del };
}
const debitApi = makeExpenseApi("debito-");
// Mover un gasto a otra tarjeta (o a Débito) con los datos ya editados.
async function expenseMove(from, to, expense) {
  const res = await fetchWithTimeout(SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action:"expense-move", from, to, id:String(expense.sheetId), prev:expense.prev, desc:expense.desc, amount:expense.amount, date:expense.date, category:expense.category||"", owed:buildOwedStr(expense) }),
  });
  if (!res.ok) throw new Error(`expense-move failed: ${res.status}`);
  return parseJsonSafe(res);
}

// Same shape as makeExpenseApi, but for a specific credit card (identified
// by its id from the "Tarjetas" sheet) instead of a fixed action prefix.
function makeCardExpenseApi(cardId) {
  async function read() {
    const res = await fetchWithTimeout(`${SCRIPT_URL}?action=card-read&cardId=${encodeURIComponent(cardId)}`);
    const data = await res.json();
    return data.expenses || [];
  }
  async function append(expense) {
    const res = await fetchWithTimeout(SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action:"card-append", cardId, desc:expense.desc, amount:expense.amount, date:expense.date, category:expense.category||"", owed:buildOwedStr(expense), registradoPor:expense.by||"" }),
    });
    if (!res.ok) throw new Error(`card-append failed: ${res.status}`);
    return parseJsonSafe(res);
  }
  async function edit(expense) {
    const res = await fetchWithTimeout(SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action:"card-edit", cardId, id:String(expense.sheetId), prev:expense.prev, desc:expense.desc, amount:expense.amount, date:expense.date, category:expense.category||"", owed:buildOwedStr(expense) }),
    });
    if (!res.ok) throw new Error(`card-edit failed: ${res.status}`);
    return parseJsonSafe(res);
  }
  async function updateStatus(expense) {
    const res = await fetchWithTimeout(SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action:"card-update", cardId, id:String(expense.sheetId), desc:expense.desc, date:expense.date, amount:String(expense.amount), added:String(expense.added), paid:String(expense.paid), owed:buildOwedStr(expense) }),
    });
    if (!res.ok) throw new Error(`card-update failed: ${res.status}`);
    return parseJsonSafe(res);
  }
  async function del(expense) {
    const res = await fetchWithTimeout(SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action:"card-delete", cardId, id:String(expense.sheetId), desc:expense.desc, date:expense.date, amount:String(expense.amount) }),
    });
    if (!res.ok) throw new Error(`card-delete failed: ${res.status}`);
    return parseJsonSafe(res);
  }
  return { read, append, edit, updateStatus, delete: del };
}
const cardApiCache = {};
function apiFor(account) {
  if (account === "debit") return debitApi;
  if (!cardApiCache[account]) cardApiCache[account] = makeCardExpenseApi(account);
  return cardApiCache[account];
}

async function cardsList() {
  const res = await fetchWithTimeout(`${SCRIPT_URL}?action=cards-list`);
  const data = await res.json();
  return data.cards || [];
}
async function cardsAdd(card) {
  const res = await fetchWithTimeout(SCRIPT_URL, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ action:"cards-add", ...card }) });
  if (!res.ok) throw new Error(`cards-add failed: ${res.status}`);
  return parseJsonSafe(res);
}
async function cardsEdit(id, fields) {
  const res = await fetchWithTimeout(SCRIPT_URL, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ action:"cards-edit", id, ...fields }) });
  if (!res.ok) throw new Error(`cards-edit failed: ${res.status}`);
  return parseJsonSafe(res);
}
async function cardsDelete(id) {
  const res = await fetchWithTimeout(SCRIPT_URL, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ action:"cards-delete", id }) });
  if (!res.ok) throw new Error(`cards-delete failed: ${res.status}`);
  return parseJsonSafe(res);
}

async function rulesList() {
  const res = await fetchWithTimeout(`${SCRIPT_URL}?action=rules-list`);
  const data = await res.json();
  return data.rules || [];
}
async function rulesAdd(rule) {
  const res = await fetchWithTimeout(SCRIPT_URL, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ action:"rules-add", ...rule }) });
  if (!res.ok) throw new Error(`rules-add failed: ${res.status}`);
  return parseJsonSafe(res);
}
async function rulesEdit(id, fields) {
  const res = await fetchWithTimeout(SCRIPT_URL, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ action:"rules-edit", id, ...fields }) });
  if (!res.ok) throw new Error(`rules-edit failed: ${res.status}`);
  return parseJsonSafe(res);
}
async function rulesDelete(id) {
  const res = await fetchWithTimeout(SCRIPT_URL, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ action:"rules-delete", id }) });
  if (!res.ok) throw new Error(`rules-delete failed: ${res.status}`);
  return parseJsonSafe(res);
}

// ---- Plaid (bank connections) ----
const EMPTY_PLAID = { configured:false, items:[], accounts:[], inbox:[] };
async function plaidState() {
  const res = await fetchWithTimeout("/api/plaid?action=state");
  if (!res.ok) throw new Error(`plaid state failed: ${res.status}`);
  return res.json();
}
async function plaidCall(action, body={}) {
  const res = await fetchWithTimeout("/api/plaid", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ action, ...body }) });
  const data = await parseJsonSafe(res);
  if (!res.ok) throw new Error(data?.error || `plaid ${action} failed: ${res.status}`);
  return data;
}
// Link must come straight from Plaid's CDN (they don't allow bundling it).
function loadPlaidLink() {
  if (window.Plaid) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";
    s.onload = resolve;
    s.onerror = () => reject(new Error("No se pudo cargar Plaid"));
    document.head.appendChild(s);
  });
}

// Given every rule active today, for each category picks the card with the
// best effective rate — 0 if that card/category/window has already hit its
// spend cap, computed from the expenses already loaded for that card. A
// rule with no fechaInicio/fechaFin is a permanent (non-rotating) bonus,
// tracked against the current calendar month; one with both set is a
// rotating window (e.g. a quarter) tracked against that exact window.
// The calendar quarter / month containing `nowStr` (YYYY-MM-DD), for rules
// whose cap resets on a schedule instead of between fixed dates.
function periodWindow(periodo, nowStr) {
  const [y, m] = nowStr.split("-").map(Number);
  const pad = n => String(n).padStart(2, "0");
  if (periodo === "trimestre") {
    const startMonth = Math.floor((m - 1) / 3) * 3 + 1;
    return { start: `${y}-${pad(startMonth)}-01`, end: localDateStr(new Date(y, startMonth + 2, 0)) };
  }
  if (periodo === "mes") return { start: `${y}-${pad(m)}-01`, end: localDateStr(new Date(y, m, 0)) };
  return null;
}

function computeRecommendations(cards, rules, expenses) {
  const now = today();
  const activeRules = rules.filter(r => {
    if (r.periodo) return true;
    if (r.fechaInicio && now < r.fechaInicio) return false;
    if (r.fechaFin && now > r.fechaFin) return false;
    return true;
  });
  // Rules sharing a cap: same card + same grupo. Spend counts across all of
  // that group's categories together, not per category.
  const groupCats = {};
  rules.forEach(r => { if (r.grupo) (groupCats[`${r.cardId}|${r.grupo}`] = groupCats[`${r.cardId}|${r.grupo}`] || new Set()).add(r.categoria); });
  const byCategory = {};
  activeRules.forEach(r => { (byCategory[r.categoria] = byCategory[r.categoria] || []).push(r); });
  const results = Object.entries(byCategory).map(([categoria, catRules]) => {
    const scored = catRules.map(r => {
      const win = periodWindow(r.periodo, now);
      const windowStart = win ? win.start : (r.fechaInicio || `${now.slice(0,7)}-01`);
      const windowEnd = win ? win.end : r.fechaFin;
      const cats = r.grupo ? groupCats[`${r.cardId}|${r.grupo}`] : new Set([categoria]);
      const spent = expenses
        .filter(e => e.account === r.cardId && cats.has(e.category) && e.date >= windowStart && (!windowEnd || e.date <= windowEnd))
        .reduce((s,e) => s + e.amount, 0);
      const tasa = parseFloat(r.tasa) || 0;
      const tope = parseFloat(r.tope) || 0;
      const overCap = tope > 0 && spent >= tope;
      return { ...r, spent, tasa, tope, overCap, shared: cats.size > 1, effectiveRate: overCap ? 0 : tasa };
    }).sort((a,b) => b.effectiveRate - a.effectiveRate || b.tasa - a.tasa);
    return { categoria, best: scored[0], alternatives: scored.slice(1) };
  });
  return results.sort((a,b) => b.best.effectiveRate - a.best.effectiveRate || b.best.tasa - a.best.tasa);
}

async function recurringRead() {
  const res = await fetchWithTimeout(`${SCRIPT_URL}?action=recurring-read`);
  const data = await res.json();
  return data.items || [];
}
async function recurringAppend(item) {
  const res = await fetchWithTimeout(SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action:"recurring-append", name:item.name, amount:item.amount, day:item.day }),
  });
  if (!res.ok) throw new Error(`recurringAppend failed: ${res.status}`);
  return parseJsonSafe(res);
}
async function recurringEdit(item) {
  const res = await fetchWithTimeout(SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action:"recurring-edit", id:String(item.sheetId), name:item.name, amount:item.amount, day:item.day }),
  });
  if (!res.ok) throw new Error(`recurringEdit failed: ${res.status}`);
  return parseJsonSafe(res);
}
async function recurringDelete(item) {
  const res = await fetchWithTimeout(SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action:"recurring-delete", id:String(item.sheetId) }),
  });
  if (!res.ok) throw new Error(`recurringDelete failed: ${res.status}`);
  return parseJsonSafe(res);
}

function catDisplay(c) {
  if (!c) return "";
  const trimmed = c.trim();
  if (CAT_EMOJI[trimmed]) return `${CAT_EMOJI[trimmed]} ${trimmed}`;
  const key = Object.keys(CAT_EMOJI).find(k => k.toLowerCase() === trimmed.toLowerCase());
  return key ? `${CAT_EMOJI[key]} ${key}` : trimmed;
}

// Normalizes raw sheet rows into app-shaped expenses, tagging each with its
// account (a credit card's id, or "debit"). The local id is prefixed with
// the account so rows from different tabs (which each number their own rows
// starting at 1) can never collide; sheetId stays the raw row number for API calls.
function normalizeExpenseRows(rows, account) {
  const normalized = [];
  for (let i = 0; i < rows.length; i++) {
    try {
      const e = rows[i];
      const dateVal = e.date ? String(e.date).trim() : "";
      if (!dateVal) continue;
      const amt = parseAmt(e.amount);
      if (amt === 0 && !e.desc) continue;
      normalized.push({
        id: `${account}-${e.id || String(Date.now()+i)}`,
        sheetId: e.id,
        account,
        desc: String(e.desc||""),
        amount: amt,
        date: dateVal,
        category: String(e.category||""),
        note: String(e.note||""),
        owed: parseOwedStr(e.owed),
        added: account === "debit" ? true : (e.added === true || String(e.added).toUpperCase().trim() === "SI"),
        paid: e.paid === true || String(e.paid).toUpperCase().trim() === "SI",
        by: String(e.registradoPor||"").trim(),
      });
    } catch(err) { console.warn("Skipping row", i, err); }
  }
  return normalized;
}

const EMPTY_FORM = { desc:"", amount:"", date:today(), category:"", note:"", owed:[], by:"" };
const EMPTY_REC = { name:"", amount:"", day:"" };

function App() {
  const [expenses, setExpenses] = useState([]);
  const [recurring, setRecurring] = useState([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [recForm, setRecForm] = useState(EMPTY_REC);
  const [editId, setEditId] = useState(null);
  const [editRecId, setEditRecId] = useState(null);
  const [showRecForm, setShowRecForm] = useState(false);
  const [showOwed, setShowOwed] = useState(false);
  const [filter, setFilter] = useState("pending");
  const [monthFilter, setMonthFilter] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [nameFilter, setNameFilter] = useState("");
  const [showNameSuggestions, setShowNameSuggestions] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [shareText, setShareText] = useState(null);
  const [dismissedPeople, setDismissedPeople] = useState(() => {
    try { return JSON.parse(localStorage.getItem("bolsillo_dismissed_people") || "[]"); }
    catch { return []; }
  });
  const [loading, setLoading] = useState(false);
  const [pendingSyncs, setPendingSyncs] = useState(0);
  const syncing = pendingSyncs > 0;
  const [status, setStatus] = useState("idle");
  const [toast, setToast] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [confirmRecDelete, setConfirmRecDelete] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [formAccount, setFormAccount] = useState("");
  const [tab, setTab] = useState("dashboard");
  const [menuOpen, setMenuOpen] = useState(false);
  const [me, setMe] = useState(null); // { userLabel, rol } from the server
  const [hideNums, setHideNums] = useState(isHidden());
  const [defaultCardId, setDefaultCardId] = useState(() => { try { return localStorage.getItem("bolsillo_default_card") || ""; } catch { return ""; } });
  const [cards, setCards] = useState([]);
  const [rules, setRules] = useState([]);
  const [plaid, setPlaid] = useState(EMPTY_PLAID);
  const [plaidBusy, setPlaidBusy] = useState(false);
  const [importTxId, setImportTxId] = useState(null);
  const [confirmConnect, setConfirmConnect] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(null);
  const [plaidNotice, setPlaidNotice] = useState(null);
  const [bankView, setBankView] = useState(null);
  const [adjustNote, setAdjustNote] = useState(null);
  const [plaidSyncing, setPlaidSyncing] = useState(false);
  const [plaidLastSync, setPlaidLastSync] = useState(null);
  const [bankTx, setBankTx] = useState({ loading:false, rows:[], error:false });
  const [bankStatus, setBankStatus] = useState(null);
  const [activeCard, setActiveCard] = useState("");
  const [showCardsModal, setShowCardsModal] = useState(false);
  const [cardsModalTab, setCardsModalTab] = useState("tarjetas");
  const [editingCardId, setEditingCardId] = useState(null);
  const [cardForm, setCardForm] = useState({ nombre:"", color:"#0f4c81", cierreDay:"", dueDay:"" });
  const [confirmDeleteCard, setConfirmDeleteCard] = useState(null);
  const [editingRuleId, setEditingRuleId] = useState(null);
  const [ruleForm, setRuleForm] = useState({ cardId:"", categoria:"", tasa:"", fechaInicio:"", fechaFin:"", tope:"", requiereActivacion:false, periodo:"", grupo:"" });
  const [confirmDeleteRule, setConfirmDeleteRule] = useState(null);
  const [confirmBulkPaid, setConfirmBulkPaid] = useState(null);   // { who, items } a la espera de confirmar
  const [payments, setPayments] = useState([]);   // pagos hechos a las tarjetas: { id, cardId, date, amount, note, by }
  const [showPay, setShowPay] = useState(false);
  const [showPayList, setShowPayList] = useState(false);
  const [showPayDetail, setShowPayDetail] = useState(false);
  const [fijosView, setFijosView] = useState("pendientes");   // pantalla de Gastos fijos: "pendientes" | "todos"
  const [confirmFijosAdded, setConfirmFijosAdded] = useState(false);
  const [catView, setCatView] = useState({ cat:"Misceláneo", range:"mes", period:null });   // pantalla "gastos de una categoría"
  const [confirmPay, setConfirmPay] = useState(null);   // pago por borrar, a la espera de confirmación
  const [payForm, setPayForm] = useState({ cardId:"", amount:"", date:today(), note:"" });
  const descRef = useRef();
  const syncQueueRef = useRef({});
  const lastCreditCardRef = useRef("");
  const plaidSyncRef = useRef({ inflight:false, last:0 });
  const plaidExchangingRef = useRef(false);

  useEffect(() => { loadAll(); }, []);


  // Once cards load, default both the hero and the "Nuevo gasto" toggle to
  // the first one — but only if nothing more specific has been picked yet.
  useEffect(() => {
    if (!cards.length) return;
    // The card marked as main (kept on this device) goes first; otherwise the first one.
    const main = cards.find(c => c.id === defaultCardId)?.id || cards[0].id;
    if (!activeCard) setActiveCard("all");
    if (!formAccount) setFormAccount(main);
  }, [cards]);
  function makeMainCard(id) {
    try { localStorage.setItem("bolsillo_default_card", id); } catch { /* storage unavailable */ }
    setDefaultCardId(id);
    setFormAccount(id);
    fetchWithTimeout(SCRIPT_URL, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ action:"settings-set", tarjetaPrincipal: id }) })
      .catch(() => showToast("No se pudo guardar la tarjeta principal para todos", "warn"));
    showToast("Tarjeta principal: " + (cards.find(c => c.id === id)?.nombre || ""));
  }

  useEffect(() => {
    if (activeCard && activeCard !== "debit") lastCreditCardRef.current = activeCard;
  }, [activeCard]);

  // Each card keeps its own colour everywhere it shows up, so two cards can't be mistaken for each other.
  const accountColor = id => id === "debit" ? "#475569" : (cards.find(c => c.id === id)?.color || "#0f4c81");

  function cardName(accountId) {
    if (accountId === "debit") return "Débito";
    if (accountId === "all") return "Todas";
    if (accountId === "?") return "¿Tarjeta?";   // an Apple Pay payment whose card Bolsillo couldn't tell
    return cards.find(c => c.id === accountId)?.nombre || "Tarjeta";
  }

  // Runs `task` in the background, tracked by the `syncing` indicator.
  // Tasks sharing the same `key` (e.g. the same expense id) are chained
  // in order so, for example, a freshly-created expense finishes its
  // "append" call (and picks up its real sheetId) before an edit/delete
  // for that same expense is sent.
  function runSync(key, task) {
    setPendingSyncs(n => n + 1);
    const prevTail = syncQueueRef.current[key] || Promise.resolve();
    const run = prevTail.then(task, task);
    syncQueueRef.current[key] = run.catch(() => {});
    run.finally(() => setPendingSyncs(n => Math.max(0, n - 1)));
    return run;
  }

  async function loadAll() {
    setLoading(true); setStatus("idle");
    // Who am I and what can I do (the server also logs out anyone who's been blocked: a 401 here does it).
    fetchWithTimeout("/api/auth?action=me").then(r => r.ok ? r.json() : null).then(d => { if (d?.userLabel) setMe(d); }).catch(() => {});
    // The main card is a household setting (the server uses it for Apple Pay payments too). A device that
    // already had one picked passes it on the first time, when the server has none.
    fetchWithTimeout(`${SCRIPT_URL}?action=settings-get`).then(r => r.ok ? r.json() : null).then(d => {
      if (!d) return;
      const id = d.settings?.tarjetaPrincipal;
      if (id) { try { localStorage.setItem("bolsillo_default_card", id); } catch { /* storage unavailable */ } setDefaultCardId(id); }
      else {
        let local = ""; try { local = localStorage.getItem("bolsillo_default_card") || ""; } catch { /* storage unavailable */ }
        if (local) fetchWithTimeout(SCRIPT_URL, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ action:"settings-set", tarjetaPrincipal: local }) }).catch(() => {});
      }
    }).catch(() => {});
    try {
      // Cards need to be known before we can fire one read per card, so this
      // one goes first; everything else (debito, recurring, and each card's
      // own expenses) then fires in parallel. Debito and each card's read
      // are wrapped in their own catch so one failing (e.g. a tab not
      // existing yet) resolves to an empty list instead of taking down
      // the rest of the load.
      const cardsRows = await cardsList();
      setCards(cardsRows);
      const debitPromise = debitApi.read().catch(err => {
        console.warn("Debito tab not available yet", err);
        return [];
      });
      const cardPromises = cardsRows.map(c =>
        apiFor(c.id).read().catch(err => {
          console.warn(`Card ${c.id} not available yet`, err);
          return [];
        })
      );
      const pagosPromise = fetchWithTimeout(`${SCRIPT_URL}?action=pagos-list`).then(r => r.ok ? r.json() : {}).then(d => d.pagos || []).catch(() => []);
      const rulesPromise = rulesList().catch(err => {
        console.warn("Reglas tab not available yet", err);
        return [];
      });
      const plaidPromise = plaidState().catch(err => {
        console.warn("Plaid state not available", err);
        return EMPTY_PLAID;
      });
      const [debitRows, rulesRows, plaidData, pagosRows, ...cardRowsList] = await Promise.all([
        debitPromise, rulesPromise, plaidPromise, pagosPromise, ...cardPromises,
      ]);
      setRules(rulesRows);
      setPayments(pagosRows);
      setPlaid(plaidData);
      retryPendingBankConnection();
      if (plaidData.items.length) syncPlaidIfDue(15 * 1000);
      const normalized = [
        ...cardsRows.flatMap((c,i) => normalizeExpenseRows(cardRowsList[i], c.id)),
        ...normalizeExpenseRows(debitRows, "debit"),
      ];
      setExpenses(normalized);
      setStatus("ok");
      showToast(`${normalized.length} gastos cargados`);
    } catch(err) {
      console.error(err);
      setStatus("error");
      showToast("No se pudo conectar al Sheet","warn");
    }
    setLoading(false);
  }

  function openPay() {
    setPayForm({ cardId: (activeCard && activeCard !== "all") ? activeCard : "", amount:"", date:today(), note:"" });
    setShowPay(true);
  }
  function addPayment(e) {
    e.preventDefault();
    const amount = parseFloat(payForm.amount);
    if (!payForm.cardId || !(amount > 0)) return;
    const pay = { id: `pay-${Date.now()}`, cardId: payForm.cardId, date: payForm.date, amount, note: payForm.note.trim(), by: me?.userLabel || "" };
    setPayments(list => [pay, ...list]);
    setShowPay(false);
    showToast("Pago registrado");
    fetchWithTimeout(SCRIPT_URL, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ action:"pagos-add", ...pay }) })
      .then(r => { if (!r.ok) throw new Error(String(r.status)); })
      .catch(() => { setPayments(list => list.filter(x => x.id !== pay.id)); showToast("No se pudo guardar el pago","warn"); });
  }
  function removePayment(pay) {
    setPayments(list => list.filter(x => x.id !== pay.id));
    fetchWithTimeout(SCRIPT_URL, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ action:"pagos-delete", id: pay.id }) })
      .then(r => { if (!r.ok) throw new Error(String(r.status)); })
      .catch(() => { setPayments(list => [pay, ...list]); showToast("No se pudo borrar el pago","warn"); });
  }

  function showToast(msg, type="ok") {
    setToast({msg,type});
    setTimeout(()=>setToast(null), 2500);
  }

  function owedTotalFromForm() {
    const base = parseFloat(form.amount)||0;
    return form.owed.reduce((s,p)=>s+calcOwedAmt(p,base),0);
  }
  function addPerson() { setForm(f=>({...f,owed:[...f.owed,{name:"",type:"fixed",value:""}]})); }
  function removePerson(i) { setForm(f=>({...f,owed:f.owed.filter((_,j)=>j!==i)})); }
  function updatePerson(i,k,v) { setForm(f=>({...f,owed:f.owed.map((p,j)=>j===i?{...p,[k]:v}:p)})); }
  function lastSplitForPerson(name) {
    const matches = expenses
      .filter(e => e.amount > 0 && (e.owed||[]).some(p=>personOf(p.name)===name))
      .sort((a,b) => b.date.localeCompare(a.date));
    if (!matches.length) return null;
    const p = matches[0].owed.find(p=>personOf(p.name)===name);
    const pct = (parseFloat(p.value) / matches[0].amount) * 100;
    return isFinite(pct) && pct > 0 ? Math.round(pct * 10) / 10 : null;
  }
  function pickKnownPerson(name) {
    const pct = lastSplitForPerson(name);
    const newPerson = { name, type: pct!=null?"pct":"fixed", value: pct!=null?String(pct):"" };
    setForm(f => {
      const emptyIdx = f.owed.findIndex(p=>!p.name.trim());
      if (emptyIdx > -1) return {...f, owed: f.owed.map((p,i)=>i===emptyIdx?newPerson:p)};
      return {...f, owed:[...f.owed, newPerson]};
    });
  }
  function dismissKnownPerson(name) {
    setDismissedPeople(prev => {
      const next = [...new Set([...prev, name])];
      try { localStorage.setItem("bolsillo_dismissed_people", JSON.stringify(next)); } catch {}
      return next;
    });
  }

  function submitForm(e) {
    e.preventDefault();
    if (!form.desc.trim()||!form.amount) return;
    if (!editId && !formAccount) { showToast("Elige con qué tarjeta fue", "warn"); return; }
    const base = parseFloat(form.amount);
    const convertedOwed = form.owed.filter(p=>p.value).map(p=>({
      name: p.name||"", type:"fixed", value:String(calcOwedAmt(p,base).toFixed(2)),
    }));
    const isEdit = !!editId;
    const prevExpense = isEdit ? expenses.find(x=>x.id===editId) : null;
    const account = isEdit ? (formAccount || prevExpense?.account || cards[0]?.id) : formAccount;
    const movedFrom = isEdit && prevExpense && prevExpense.account !== account ? prevExpense.account : null;
    const expense = {
      id: editId ?? `${account}-${Date.now()}`,
      sheetId: isEdit ? prevExpense?.sheetId : null,
      account,
      desc:form.desc, amount:base, date:form.date, category:form.category, note:form.note,
      owed:convertedOwed,
      // en Débito todo cuenta como ingresado; al salir de Débito queda por ingresar
      added: account === "debit" ? true : (movedFrom === "debit" ? false : (isEdit ? (prevExpense?.added??false) : false)),
      paid: isEdit ? (prevExpense?.paid??false) : false,
      prev: isEdit && prevExpense ? { desc: prevExpense.desc, amount: prevExpense.amount, date: prevExpense.date } : undefined,
      by: isEdit ? (prevExpense?.by||"") : (form.by || me?.userLabel || ""),
    };
    const snapshot = expenses;
    const importId = importTxId;

    // Optimistic update: reflect the change and close the form immediately.
    if (isEdit) setExpenses(ex=>ex.map(x=>x.id===editId?expense:x));
    else setExpenses(ex=>[expense,...ex]);
    setForm(EMPTY_FORM);
    setShowOwed(false);
    setShowForm(false);
    setEditId(null);
    setImportTxId(null);
    setAdjustNote(null);

    // Sync with Google Sheets in the background.
    const api = apiFor(account);
    runSync(expense.id, () => movedFrom ? expenseMove(movedFrom, account, expense) : isEdit ? api.edit(expense) : api.append(expense))
      .then(result => {
        if (!isEdit && result && result.id != null) {
          setExpenses(ex=>ex.map(x=>x.id===expense.id?{...x,sheetId:result.id}:x));
        }
        if (importId) resolveInbox(importId, "imported");
        showToast(movedFrom ? `Movido a ${cardName(account)}` : isEdit?"Gasto actualizado":"Guardado en Sheet");
        // Al mover cambian los números de fila: se vuelve a leer para no apuntar a otro gasto.
        if (movedFrom) loadAll().then(() => showToast(`Movido a ${cardName(account)}`));   // la recarga trae su propio aviso
      })
      .catch(err => {
        console.error(err);
        setExpenses(snapshot);
        showToast(isEdit?"Error al actualizar":"Error al guardar","warn");
      });
  }
  function addRecurringToList(rec) {
    const cardId = (activeCard && activeCard !== "debit" && activeCard !== "all") ? activeCard : mainCardId;
    const expense = {
      id: `${cardId}-${Date.now()}`,
      sheetId: null,
      account: cardId,
      desc: rec.name,
      amount: rec.amount,
      date: today(),
      category: "Gastos fijos",
      note: "",
      owed: [],
      added: false,
      paid: false,
    };
    const snapshot = expenses;
    setExpenses(ex=>[expense,...ex]);
    runSync(expense.id, () => apiFor(cardId).append(expense))
      .then(result => {
        if (result && result.id != null) {
          setExpenses(ex=>ex.map(x=>x.id===expense.id?{...x,sheetId:result.id}:x));
        }
        showToast(`${rec.name} agregado`);
      })
      .catch(err => {
        console.error(err);
        setExpenses(snapshot);
        showToast("Error al guardar","warn");
      });
  }

  function submitRecForm(e) {
    e.preventDefault();
    if (!recForm.name.trim()||!recForm.amount||!recForm.day) return;
    const isEdit = !!editRecId;
    const prevItem = isEdit ? recurring.find(x=>x.id===editRecId) : null;
    const item = {
      id: editRecId??Date.now(),
      sheetId: isEdit ? prevItem?.sheetId : null,
      name:recForm.name, amount:parseFloat(recForm.amount), day:recForm.day,
    };
    const snapshot = recurring;

    // Optimistic update: reflect the change and close the form immediately.
    if (isEdit) setRecurring(r=>r.map(x=>x.id===editRecId?item:x));
    else setRecurring(r=>[...r,item]);
    setRecForm(EMPTY_REC);
    setShowRecForm(false);
    setEditRecId(null);

    // Sync with Google Sheets in the background.
    runSync(`rec-${item.id}`, () => isEdit ? recurringEdit(item) : recurringAppend(item))
      .then(result => {
        if (!isEdit && result && result.id != null) {
          setRecurring(r=>r.map(x=>x.id===item.id?{...x,sheetId:result.id}:x));
        }
        showToast(isEdit?"Gasto fijo actualizado":"Gasto fijo guardado");
      })
      .catch(err => {
        console.error(err);
        setRecurring(snapshot);
        showToast(isEdit?"Error al actualizar":"Error al guardar","warn");
      });
  }

  function doDeleteRec() {
    const item = confirmRecDelete;
    setConfirmRecDelete(null);
    const snapshot = recurring;
    setRecurring(r=>r.filter(x=>x.id!==item.id));
    runSync(`rec-${item.id}`, () => recurringDelete(item))
      .then(() => showToast("Eliminado"))
      .catch(err => {
        console.error(err);
        setRecurring(snapshot);
        showToast("Error al eliminar","warn");
      });
  }

  function toggleField(id, field) {
    const snapshot = expenses;
    const updated = expenses.map(x=>x.id===id?{...x,[field]:!x[field]}:x);
    setExpenses(updated);
    const exp = updated.find(x=>x.id===id);
    runSync(id, () => apiFor(exp.account).updateStatus(exp))
      .catch(err => {
        console.error(err);
        setExpenses(snapshot);
        showToast("Error al sincronizar","warn");
      });
  }

  // Runs a bulk field update optimistically; if some items fail to sync,
  // only those items are rolled back instead of the whole batch.
  function bulkToggle(items, field, successMsg) {
    setExpenses(ex => ex.map(x => items.some(i=>i.id===x.id) ? {...x,[field]:true} : x));
    Promise.all(items.map(exp =>
      runSync(exp.id, () => apiFor(exp.account).updateStatus({...exp,[field]:true}))
        .then(() => ({id:exp.id, ok:true}), () => ({id:exp.id, ok:false}))
    )).then(results => {
      const failedIds = new Set(results.filter(r=>!r.ok).map(r=>r.id));
      if (failedIds.size) {
        setExpenses(ex => ex.map(x => failedIds.has(x.id) ? {...x,[field]:false} : x));
        showToast(`${items.length-failedIds.size} actualizados, ${failedIds.size} fallaron`,"warn");
      } else {
        showToast(successMsg);
      }
    });
  }

  function markAllPaid() {
    const unpaid = confirmBulkPaid?.items || [];
    setConfirmBulkPaid(null);
    if (!unpaid.length) return;
    bulkToggle(unpaid, "paid", `${unpaid.length} gastos marcados como repuestos`);
  }

  function markFijosAdded() {
    setConfirmFijosAdded(false);
    if (!fijosPend.length) return;
    bulkToggle(fijosPend, "added", `${fijosPend.length} ${fijosPend.length === 1 ? "gasto fijo marcado" : "gastos fijos marcados"} como ingresado${fijosPend.length === 1 ? "" : "s"}`);
  }

  function markAllAdded() {
    const pending = expenses.filter(e => (activeCard === "all" ? e.account !== "debit" : e.account === activeCard) && !e.added);
    if (!pending.length) return;
    bulkToggle(pending, "added", `${pending.length} gastos marcados como ingresados`);
  }

  function doDelete() {
    const ex = confirmDelete;
    setConfirmDelete(null);
    const snapshot = expenses;
    setExpenses(prev=>prev.filter(x=>x.id!==ex.id));
    runSync(ex.id, () => apiFor(ex.account).delete(ex))
      .then(() => {
        const gone = Number(ex.sheetId);
        if (gone > 0) setExpenses(prev => prev.map(x => x.account === ex.account && Number(x.sheetId) > gone ? { ...x, sheetId: Number(x.sheetId) - 1 } : x));
        showToast("Eliminado");
      })
      .catch(err => {
        console.error(err);
        setExpenses(snapshot);
        showToast("Error al eliminar","warn");
      });
  }

  function startEdit(ex) {
    setEditId(ex.id);
    setFormAccount(ex.account || cards[0]?.id || "discover");
    setForm({desc:ex.desc, amount:String(ex.amount), date:ex.date, category:ex.category||"", note:ex.note||"", owed:ex.owed||[]});
    setShowOwed((ex.owed||[]).length > 0);
    setShowForm(true);
    setTimeout(()=>descRef.current?.focus(),100);
  }
  function cancelEdit() { setEditId(null); setImportTxId(null); setAdjustNote(null); setForm(EMPTY_FORM); setShowOwed(false); setShowForm(false); }
  function startAdd(account) {
    setEditId(null);
    setFormAccount(account);
    setForm(EMPTY_FORM);
    setShowOwed(false);
    setShowForm(true);
    setTimeout(()=>descRef.current?.focus(),200);
  }

  function startEditRec(item) {
    setEditRecId(item.id);
    setRecForm({name:item.name, amount:String(item.amount), day:String(item.day)});
    setShowRecForm(true);
  }

  // With banks already connected, warn first: each connection uses one of the
  // 10 free Production slots, and removing one doesn't give the slot back.
  function askConnect() {
    if (plaid.items.length) setConfirmConnect(true);
    else connectBank();
  }
  // Turns Link's one-time public_token into a stored connection. The token is
  // kept in localStorage until this succeeds (it is valid ~30 minutes), so a
  // failure or a lost session doesn't strand a bank that Plaid already linked.
  async function finishBankConnection(pending) {
    plaidExchangingRef.current = true;
    try {
      const result = await plaidCall("exchange", { public_token: pending.public_token, institution: pending.institution, institutionId: pending.institutionId });
      try { localStorage.removeItem(PLAID_PENDING_KEY); } catch {}
      if (result.duplicate) {
        setPlaidNotice(`Ya tenias ${result.institution} conectado. Esta conexion repetida se desconecto y no se guardo. En el plan gratis de Plaid, el cupo que uso ya no se devuelve.`);
      } else {
        await plaidCall("sync");
        setPlaid(await plaidState());
        showToast("Banco conectado");
      }
    } finally {
      plaidExchangingRef.current = false;
    }
  }
  async function retryPendingBankConnection() {
    if (plaidExchangingRef.current) return;
    let pending = null;
    try { pending = JSON.parse(localStorage.getItem(PLAID_PENDING_KEY) || "null"); } catch {}
    if (!pending) return;
    if (Date.now() - pending.at > 25 * 60 * 1000) { try { localStorage.removeItem(PLAID_PENDING_KEY); } catch {} return; }
    try {
      await finishBankConnection(pending);
    } catch (err) {
      console.warn("Retry of pending bank connection failed", err);
      // A token Plaid already used or no longer accepts can't be retried.
      if (/INVALID_PUBLIC_TOKEN|INVALID_LINK_TOKEN/.test(err.message)) { try { localStorage.removeItem(PLAID_PENDING_KEY); } catch {} }
    }
  }
  async function connectBank() {
    setConfirmConnect(false);
    setPlaidBusy(true);
    let stopHold = () => {};
    try {
      await loadPlaidLink();
      const { link_token } = await plaidCall("link-token");
      stopHold = holdSession();
      const handler = window.Plaid.create({
        token: link_token,
        onSuccess: async (public_token, metadata) => {
          const pending = { public_token, institution: metadata?.institution?.name || "", institutionId: metadata?.institution?.institution_id || "", at: Date.now() };
          try { localStorage.setItem(PLAID_PENDING_KEY, JSON.stringify(pending)); } catch {}
          try {
            await finishBankConnection(pending);
          } catch (err) {
            console.error(err);
            showToast(`No se pudo guardar el banco (${String(err.message).slice(0, 70)}). Se reintenta al abrir la app.`, "warn");
          }
          stopHold();
          setPlaidBusy(false);
        },
        onExit: () => { stopHold(); setPlaidBusy(false); },
      });
      handler.open();
    } catch (err) {
      console.error(err);
      stopHold();
      showToast(err.message === "plaid_not_configured" ? "Plaid no esta configurado" : "No se pudo abrir Plaid","warn");
      setPlaidBusy(false);
    }
  }
  // Pulls new bank activity in the background. Only one sync runs at a time
  // (two at once could store the same transaction twice) and none starts
  // before `minGapMs` has passed since the last one.
  async function syncPlaidIfDue(minGapMs) {
    const r = plaidSyncRef.current;
    if (r.inflight || Date.now() - r.last < minGapMs) return;
    r.inflight = true;
    setPlaidSyncing(true);
    try {
      const { added } = await plaidCall("sync");
      setPlaid(await plaidState());
      setPlaidLastSync(new Date());
      if (added > 0) showToast(`${added} movimiento${added!==1?"s":""} nuevo${added!==1?"s":""} del banco`);
    } catch (err) {
      console.warn("Plaid auto-sync failed", err);
    }
    r.last = Date.now();   // also after a failure, so a broken connection isn't hammered
    r.inflight = false;
    setPlaidSyncing(false);
  }
  // While the app is open and visible: refresh every 3 minutes (and sync banks), and when coming back to it.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      plaidState().then(setPlaid).catch(() => {});   // cheap read: shows an Apple Pay payment right away
      if (plaid.configured && plaid.items.length) syncPlaidIfDue(2 * 60 * 1000);
    };
    const timer = setInterval(tick, 3 * 60 * 1000);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [plaid.configured, plaid.items.length]);

  async function syncBank() {
    const r = plaidSyncRef.current;
    if (r.inflight) { showToast("Ya se esta sincronizando"); return; }
    r.inflight = true;
    setPlaidSyncing(true);
    try {
      const { added, failed } = await plaidCall("sync");
      setPlaid(await plaidState());
      setPlaidLastSync(new Date());
      if (failed?.length) showToast(`No se pudo sincronizar ${failed.map(f => f.institution || "un banco").join(", ")}`, "warn");
      else showToast(added ? `${added} movimientos nuevos` : "Sin movimientos nuevos");
    } catch (err) {
      console.error(err);
      showToast("No se pudo sincronizar el banco","warn");
    }
    r.last = Date.now();
    r.inflight = false;
    setPlaidSyncing(false);
  }
  async function reconnectBank(item) {
    setPlaidBusy(true);
    try {
      await loadPlaidLink();
      const { link_token } = await plaidCall("link-token", { itemId: item.itemId });
      const stopHold = holdSession();
      const handler = window.Plaid.create({
        token: link_token,
        onSuccess: async () => {
          stopHold();
          try {
            await plaidCall("sync");
            setPlaid(await plaidState());
            showToast("Banco reconectado");
          } catch (err) {
            console.error(err);
            showToast("No se pudo sincronizar despues de reconectar","warn");
          }
          setPlaidBusy(false);
        },
        onExit: () => { stopHold(); setPlaidBusy(false); },
      });
      handler.open();
    } catch (err) {
      console.error(err);
      showToast("No se pudo abrir Plaid","warn");
      setPlaidBusy(false);
    }
  }
  function openBankSettings(item) {
    setShowCardsModal(true);
    setCardsModalTab("bancos");
    openBank(item);
  }
  const bankErrorText = code => code === "ITEM_LOGIN_REQUIRED"
    ? "Este banco necesita que vuelvas a iniciar sesion."
    : `No se pudo sincronizar este banco (${code}).`;
  // Two connections to the same bank are listed separately, told apart by when they were made.
  const sameBankCount = item => plaid.items.filter(x => x.institution === item.institution).length;
  function bankLabel(item) {
    const base = item.institution || "Banco";
    if (sameBankCount(item) < 2) return base;
    const d = new Date(item.createdAt);
    if (isNaN(d)) return base;
    return `${base} · conectado ${d.toLocaleDateString("es",{day:"numeric",month:"short"})} ${d.toLocaleTimeString("es",{hour:"2-digit",minute:"2-digit"})}`;
  }
  async function openBank(item) {
    setBankView(item.itemId);
    setBankTx({ loading:true, rows:[], error:false });
    setBankStatus(null);
    plaidCall("bank-status", { itemId: item.itemId }).then(setBankStatus).catch(() => setBankStatus({ unavailable:true }));
    try {
      const { transactions } = await plaidCall("bank-transactions", { itemId: item.itemId });
      setBankTx({ loading:false, rows:transactions, error:false });
    } catch (err) {
      console.error(err);
      setBankTx({ loading:false, rows:[], error:true });
    }
  }
  async function disconnectBank() {
    const item = confirmDisconnect;
    setConfirmDisconnect(null);
    setPlaidBusy(true);
    try {
      await plaidCall("disconnect", { itemId: item.itemId });
      setBankView(null);
      setPlaid(await plaidState());
      showToast(`${item.institution || "Banco"} desconectado`);
    } catch (err) {
      console.error(err);
      showToast("No se pudo desconectar","warn");
    }
    setPlaidBusy(false);
  }
  async function mapPlaidAccount(accountId, cardId) {
    const snapshot = plaid;
    setPlaid(p => ({ ...p, accounts: p.accounts.map(a => a.accountId===accountId ? { ...a, cardId } : a) }));
    try { await plaidCall("map-account", { accountId, cardId }); }
    catch (err) { console.error(err); setPlaid(snapshot); showToast("No se pudo guardar","warn"); }
  }
  async function resolveInbox(txId, status) {
    const snapshot = plaid;
    setPlaid(p => ({ ...p, inbox: p.inbox.filter(r => r.txId !== txId) }));
    try { await plaidCall("resolve", { txId, status }); }
    catch (err) { console.error(err); setPlaid(snapshot); showToast("No se pudo actualizar","warn"); }
  }
  // Opens the normal "Nuevo gasto" form prefilled, so owed splits and notes
  // can still be added before the bank transaction is marked as imported.
  // The expense the user entered for an imported pending transaction: same
  // card, the amount it was imported at, within a few days.
  function findImportedExpense(row) {
    const cardId = inboxCardOf(row);
    const t = new Date(row.date).getTime();
    return expenses
      .filter(e => e.account === cardId && Math.abs(e.amount - row.prevAmount) < 0.005 && Math.abs(new Date(e.date).getTime() - t) <= 7*86400000)
      .sort((a,b) => Math.abs(new Date(a.date)-t) - Math.abs(new Date(b.date)-t))[0] || null;
  }
  function startAdjust(row, expense) {
    startEdit(expense);
    setImportTxId(row.txId);
    if (row.ajuste === "monto") {
      setForm(f => ({ ...f, amount: String(row.amount) }));
      setAdjustNote(`El monto final es ${fmt(row.amount)} (lo agregaste como ${fmt(row.prevAmount)}). Revisa lo que te deben.`);
    } else {
      setAdjustNote("Este movimiento en proceso desaparecio del banco (cancelado). Si el gasto ya no existe, cierra esto y eliminalo.");
    }
  }
  function startImport(row) {
    const cardId = inboxShownCard(row);
    setEditId(null);
    setImportTxId(row.txId);
    // A payment with an unrecognised card starts on the main card; it can be changed in the form.
    // Starts on the card the payment really came from (Wallet's own card name, or a mapped bank account);
    // an Apple Pay payment whose card was only a guess in the Shortcut starts on the main card instead.
    setFormAccount(cardId === "debit" || cards.some(c => c.id === cardId) ? cardId : mainCardId);
    // Apple Pay payments arrive without a category; reuse the one last used for the same name.
    const rawCategory = row.category || categoryByName[row.name.trim().toLowerCase()] || "";
    const category = rawCategory ? canonCategory(rawCategory) : "";
    setForm({ ...EMPTY_FORM, desc: row.name, amount: String(row.amount), date: row.date, category, by: row.usuario || "" });
    setShowOwed(false);
    setShowForm(true);
  }

  function startAddCard() {
    setEditingCardId(null);
    setCardForm({ nombre:"", color:"#0f4c81", cierreDay:"", dueDay:"" });
  }
  function startEditCard(card) {
    setEditingCardId(card.id);
    setCardForm({ nombre:card.nombre, color:card.color||"#0f4c81", cierreDay:String(card.cierreDay||""), dueDay:String(card.dueDay||"") });
  }
  async function submitCardForm(e) {
    e.preventDefault();
    if (!cardForm.nombre.trim()) return;
    try {
      if (editingCardId) {
        await cardsEdit(editingCardId, cardForm);
        showToast("Tarjeta actualizada");
      } else {
        await cardsAdd(cardForm);
        showToast("Tarjeta agregada");
      }
      setEditingCardId(null);
      setCardForm({ nombre:"", color:"#0f4c81", cierreDay:"", dueDay:"" });
      await loadAll();
    } catch (err) {
      console.error(err);
      showToast("No se pudo guardar la tarjeta","warn");
    }
  }
  async function doDeleteCard() {
    const card = confirmDeleteCard;
    setConfirmDeleteCard(null);
    try {
      await cardsDelete(card.id);
      showToast("Tarjeta eliminada (sus gastos no se borraron)");
      if (activeCard === card.id) setActiveCard("");
      await loadAll();
    } catch (err) {
      console.error(err);
      showToast("No se pudo eliminar la tarjeta","warn");
    }
  }

  const EMPTY_RULE = { cardId:"", categoria:"", tasa:"", fechaInicio:"", fechaFin:"", tope:"", requiereActivacion:false, periodo:"trimestre", grupo:"" };
  function startAddRule() {
    setEditingRuleId(null);
    setRuleForm({ ...EMPTY_RULE, cardId: cards[0]?.id || "" });
  }
  function startEditRule(rule) {
    setEditingRuleId(rule.id);
    setRuleForm({
      cardId: rule.cardId, categoria: rule.categoria, tasa: String(rule.tasa||""),
      fechaInicio: rule.fechaInicio||"", fechaFin: rule.fechaFin||"",
      tope: String(rule.tope||""), requiereActivacion: !!rule.requiereActivacion, periodo: rule.periodo||"", grupo: rule.grupo||"",
    });
  }
  async function submitRuleForm(e) {
    e.preventDefault();
    if (!ruleForm.cardId || !ruleForm.categoria || !ruleForm.tasa) return;
    const payload = ruleForm.periodo ? { ...ruleForm, fechaInicio:"", fechaFin:"" } : ruleForm;
    try {
      if (editingRuleId) {
        await rulesEdit(editingRuleId, payload);
        showToast("Regla actualizada");
      } else {
        await rulesAdd(payload);
        showToast("Regla agregada");
      }
      setEditingRuleId(null);
      setRuleForm({ ...EMPTY_RULE, cardId: cards[0]?.id || "" });
      await loadAll();
    } catch (err) {
      console.error(err);
      showToast("No se pudo guardar la regla","warn");
    }
  }
  async function doDeleteRule() {
    const rule = confirmDeleteRule;
    setConfirmDeleteRule(null);
    try {
      await rulesDelete(rule.id);
      showToast("Regla eliminada");
      await loadAll();
    } catch (err) {
      console.error(err);
      showToast("No se pudo eliminar la regla","warn");
    }
  }

  function toggleSelect(id) {
    setSelectedIds(s => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function shareSelected(sections) {
    if (!sections.some(sec => sec.items.length)) return;
    const text = buildShareText(sections);
    if (navigator.share) navigator.share({ text }).catch(()=>{});
    else setShareText(text);
  }

  // "Gastos"/ciclo/Resumen son exclusivos de la tarjeta Discover (credit);
  // los gastos de debito viven aparte y solo se unen de nuevo en "Me deben".
  const isAll = activeCard === "all";
  const mainCardId = cards.find(c => c.id === defaultCardId)?.id || cards[0]?.id || "discover";
  const addTo = (!activeCard || isAll) ? mainCardId : activeCard;   // where the "+" button files a new expense
  const activeCardObj = cards.find(c => c.id === activeCard);
  const isDebit = activeCard === "debit";   // la cuenta conjunta: sin ciclo, sin pagos y sin "ingresado"
  const cardExpenses = isAll ? expenses : (activeCard ? expenses.filter(e => e.account === activeCard) : []);
  const debitMonthTotal = expenses.filter(e => e.account === "debit" && getMonth(e.date) === getMonth(today())).reduce((sum, e) => sum + e.amount, 0);
  const recommendations = useMemo(() => computeRecommendations(cards, rules, expenses), [cards, rules, expenses]);

  // Bank transactions only show up for accounts mapped to a card.
  const mappedCard = Object.fromEntries(plaid.accounts.filter(a => a.cardId).map(a => [a.accountId, a.cardId]));
  // Apple Pay payments belong straight to a Bolsillo card ("card:<id>"); bank
  // transactions belong to a Plaid account that has to be mapped to one.
  const inboxCardOf = r => String(r.accountId).startsWith("card:") ? String(r.accountId).slice(5) : mappedCard[r.accountId];
  // An Apple Pay row's card is trusted only when Wallet reported it; otherwise it shows (and imports) as the main card.
  const inboxGuessed = r => !!r.applepay && r.cardSource !== "wallet";
  const inboxShownCard = r => inboxGuessed(r) ? mainCardId : inboxCardOf(r);
  const inboxRows = plaid.inbox.filter(r => inboxCardOf(r));
  // Finds an expense already entered by hand that this bank transaction might
  // duplicate: same amount within 3 days, or a similar name with an amount
  // within 10% (e.g. the bank amount includes a tip).
  const normName = n => String(n||"").toLowerCase().replace(/[^a-z0-9 ]/g," ").replace(/\s+/g," ").trim();
  function findSimilar(row) {
    const t = new Date(row.date).getTime();
    const rn = normName(row.name);
    let close = null;
    // A bank transaction can also repeat an Apple Pay payment still waiting in the list.
    const waiting = row.applepay ? [] : inboxRows
      .filter(o => o.applepay && o.txId !== row.txId && inboxCardOf(o) === inboxCardOf(row))
      .map(o => ({ desc: `${o.name} (Apple Pay, por revisar)`, amount: o.amount, date: o.date, account: inboxCardOf(o) }));
    for (const e of [...expenses, ...waiting]) {
      if (Math.abs(new Date(e.date).getTime() - t) > 3*86400000) continue;
      if (Math.abs(e.amount - row.amount) < 0.005) return { expense: e, kind: "same" };
      const en = normName(e.desc);
      if (!close && rn.length >= 4 && en.length >= 4 && (rn.includes(en) || en.includes(rn)) && Math.abs(e.amount - row.amount) <= row.amount * 0.1) {
        close = { expense: e, kind: "close" };
      }
    }
    return close;
  }
  // Changes to things already imported first (they may affect what someone
  // owes), then possible duplicates, then the rest by date.
  const inboxView = inboxRows
    .map(r => ({ ...r, sim: r.status === "ajuste" ? null : findSimilar(r), match: r.status === "ajuste" ? findImportedExpense(r) : null }))
    .sort((a,b) => (b.status==="ajuste"?1:0) - (a.status==="ajuste"?1:0) || (b.sim?1:0) - (a.sim?1:0) || b.date.localeCompare(a.date));
  const inboxDupCount = inboxView.filter(r => r.sim).length;
  const inboxAdjustCount = inboxView.filter(r => r.status === "ajuste").length;
  const inboxPendingCount = inboxView.filter(r => r.pending && r.status === "review").length;

  const cycle = getCycleInfo(
    activeCardObj?.cierreDay ? parseInt(activeCardObj.cierreDay, 10) : CLOSE_DAY,
    activeCardObj?.dueDay ? parseInt(activeCardObj.dueDay, 10) : DUE_DAY,
  );
  // Every card has its own billing cycle; "Todas" adds up each card's current cycle.
  const cycles = Object.fromEntries(cards.map(c => [c.id, getCycleInfo(c.cierreDay ? parseInt(c.cierreDay, 10) : CLOSE_DAY, c.dueDay ? parseInt(c.dueDay, 10) : DUE_DAY)]));
  const inOwnCycle = e => { const cy = cycles[e.account]; return !!cy && e.date >= cy.start && e.date <= cy.end; };
  const cycleExpenses = isAll ? expenses.filter(inOwnCycle) : cardExpenses.filter(e => e.date >= cycle.start && e.date <= cycle.end);
  const cycleTotalOf = id => expenses.filter(e => e.account === id && inOwnCycle(e)).reduce((sum, e) => sum + e.amount, 0);
  const allCyclesTotal = cards.reduce((sum, c) => sum + cycleTotalOf(c.id), 0);
  // Pagos hechos dentro del ciclo de su tarjeta; se restan de lo que se debe.
  const payInCycle = p => { const cy = cycles[p.cardId]; return !!cy && p.date >= cy.start && p.date <= cy.end; };
  const paidIn = id => payments.filter(p => p.cardId === id && payInCycle(p)).reduce((sum, p) => sum + p.amount, 0);
  const allPaid = cards.reduce((sum, c) => sum + paidIn(c.id), 0);
  // Lo que se muestra de los pagos de un grupo de tarjetas: por pagar (lo que se debía justo antes del último pago),
  // el último pago y lo que queda. Con un solo pago o ninguno, "por pagar" es el total del ciclo.
  const paySummary = (ids, total) => {
    const list = payments.filter(p => ids.includes(p.cardId) && payInCycle(p))
      .sort((a, b) => b.date.localeCompare(a.date) || String(b.id).localeCompare(String(a.id)));
    const last = list[0] || null;
    const paidAll = list.reduce((sum, p) => sum + p.amount, 0);
    return { list, last, porPagar: total - (paidAll - (last?.amount || 0)), restante: total - paidAll };
  };
  const cycleTotal = cycleExpenses.reduce((s,e)=>s+e.amount,0);
  const paySum = isAll ? paySummary(cards.map(c => c.id), allCyclesTotal) : paySummary([activeCard], cycleTotal);
  const cyclePending = cycleExpenses.filter(e=>!e.added).reduce((s,e)=>s+e.amount,0);
  const totalOwed = expenses.filter(e=>!e.paid).reduce((s,e)=>s+debtTotalOf(e),0);
  const netCost = cycleExpenses.reduce((s,e)=>s+(e.amount-owedForExp(e)),0);
  const months = [...new Set(cardExpenses.map(e=>getMonth(e.date)))].sort().reverse();
  const availableMonths = [...new Set(cardExpenses.map(e=>getMonth(e.date)))].sort().reverse();
  // "Debemos": lo que Omar y Shelsy le deben a la cuenta en conjunto y aún no han repuesto. Lo de terceros no se muestra.
  const debemos = DEBTORS.map(who => { const items = pendingFor(expenses, who); return { who, items, total: totalFor(items, who), groups: groupByDate(items) }; });
  const debemosTotal = debemos.reduce((s, d) => s + d.total, 0);
  // Gastos fijos: lo que está en la lista de Crédito con esa categoría (por ingresar = aún sin marcar como ingresado).
  const fijosAll = expenses.filter(e => canonCategory(e.category) === "Gastos fijos");
  const fijosPend = fijosAll.filter(e => !e.added);
  const fijosShown = fijosView === "todos" ? fijosAll : fijosPend;
  const fijosGroups = groupByDate(fijosShown);
  const debemosCount = new Set(debemos.flatMap(d => d.items.map(e => e.id))).size;

  let filtered = cardExpenses;
  if (isDebit) { /* en la cuenta conjunta se ve todo */ }
  else if (filter === "pending") filtered = filtered.filter(e=>!e.added);
  else if (filter === "added") filtered = filtered.filter(e=>e.added);
  if (dateFrom) filtered = filtered.filter(e=>e.date >= dateFrom);
  if (dateTo) filtered = filtered.filter(e=>e.date <= dateTo);
  if (!dateFrom && !dateTo && monthFilter !== "all") filtered = filtered.filter(e=>getMonth(e.date)===monthFilter);
  if (nameFilter.trim()) {
    const q = nameFilter.trim().toLowerCase();
    filtered = filtered.filter(e=>e.desc.toLowerCase().includes(q));
  }
  const filteredGroups = groupByDate(filtered);
  const filteredTotal = filtered.reduce((s,e)=>s+e.amount,0);

  const expenseNames = [...new Set(expenses.map(e=>e.desc.trim()).filter(Boolean))];
  const qName = nameFilter.trim().toLowerCase();
  const nameSuggestions = qName
    ? expenseNames.filter(n=>n.toLowerCase().includes(qName) && n.toLowerCase()!==qName).slice(0,6)
    : [];
  const knownPeople = [...new Set(expenses.flatMap(e=>(e.owed||[]).map(p=>p.name.trim())).filter(Boolean))]
    .filter(n=>!dismissedPeople.includes(n))
    .sort();
  const categoryByName = {};
  [...expenses].sort((a,b)=>a.date.localeCompare(b.date)).forEach(e => {
    const key = e.desc.trim().toLowerCase();
    if (key && e.category) categoryByName[key] = e.category;
  });
  const hasActiveFilters = !!(nameFilter || dateFrom || dateTo);

  // Ultimos 6 meses con datos, para la grafica de Resumen.
  const chartMonths = [...months].slice(0,6).reverse();
  const chartData = chartMonths.map(m => {
    const exps = cardExpenses.filter(e=>getMonth(e.date)===m);
    return { month:m, total: exps.reduce((s,e)=>s+e.amount,0), owed: exps.reduce((s,e)=>s+debtTotalOf(e),0) };
  });
  const chartMax = Math.max(1, ...chartData.map(d=>Math.max(d.total,d.owed))) * 1.15;

  const statusDot = status==="ok"?"#059669":status==="error"?"#dc2626":"#94a3b8";

  // Fila compartida para gastos de Discover/Debito y para el detalle de "Me deben".
  function ExpenseRow(ex, opts={}) {
    const { selectable=false, showSource=false, person=null, counted=null } = opts;
    const showAdded = (opts.showAdded ?? true) && ex.account !== "debit";
    const owedAmt = person ? debtOf(ex, person) : debtTotalOf(ex);
    const hasOwed = owedAmt > 0;
    const fullyDone = showAdded ? (ex.added && (!hasOwed || ex.paid)) : (hasOwed && ex.paid);
    const inCycle = inOwnCycle(ex);
    return (
      <div key={ex.id} className={`tx ${fullyDone?"tx-dim":""}`}
        style={{borderLeft:`5px solid ${accountColor(ex.account)}`,paddingLeft:10,paddingRight:10,borderRadius:12,borderBottom:"none",marginBottom:8,
                background:`color-mix(in srgb, ${accountColor(ex.account)} 10%, #fff)`}}>
        <div className="tx-checks">
          {selectable && selectMode ? (
            <div className={`chk amber ${selectedIds.has(ex.id)?"on":""}`} style={{width:26,height:26}} onClick={()=>toggleSelect(ex.id)}>
              {selectedIds.has(ex.id) && <span style={{fontSize:12,color:"#fff",fontWeight:800}}>v</span>}
            </div>
          ) : (
            <>
              {showAdded && (
                <div className={`chk blue ${ex.added?"on":""}`} onClick={()=>toggleField(ex.id,"added")}>
                  {ex.added && <span style={{fontSize:11,color:"#fff",fontWeight:800}}>v</span>}
                </div>
              )}
              {hasOwed && (
                <div className={`chk green ${ex.paid?"on":""}`} onClick={()=>toggleField(ex.id,"paid")}>
                  {ex.paid && <span style={{fontSize:11,color:"#fff",fontWeight:800}}>v</span>}
                </div>
              )}
            </>
          )}
        </div>
        <div className="tx-ico">{ex.category ? (CAT_EMOJI[ex.category]||"📦") : "💳"}</div>
        <div className="tx-mid">
          <div className="tx-title">{ex.desc}</div>
          <div className="tx-sub">
            <span>{ex.date}</span>
            <span className="who-badge">{ex.by || LEGACY_OWNER}</span>
            {showSource && <span className="src-badge">{cardName(ex.account)}</span>}
            {inCycle && !showSource && <span className="badge badge-blue" style={{fontSize:9}}>ciclo actual</span>}
            {hasOwed && !ex.paid && <span className="badge badge-amber">{person ? person : DEBTORS.filter(w => debtOf(ex, w) > 0).join(" y ")} debe {fmt(owedAmt)}</span>}
            {hasOwed && ex.paid && <span className="badge badge-green">Repuesto {fmt(owedAmt)}</span>}
          </div>
          {ex.note && <div className="tx-note">{ex.note}</div>}
          {counted != null && Math.abs(counted - ex.amount) > 0.005 && <div className="tx-note" style={{color:"#0f4c81",fontWeight:600}}>Aquí cuentan {fmt(counted)} de {fmt(ex.amount)}</div>}
        </div>
        <div className="tx-amt">
          <div className="n">{fmt(ex.amount)}</div>
          {hasOwed && !ex.paid && <div className="owe">se debe {fmt(owedAmt)}</div>}
          {showAdded && !showSource && (
            <div style={{marginTop:4}}>
              <span className={`badge ${ex.added?"badge-blue":"badge-gray"}`}>{ex.added?"ingresado":"pendiente"}</span>
            </div>
          )}
        </div>
        <div className="tx-actions">
          <button className="btn btn-g btn-sm" style={{padding:"6px 8px"}} onClick={()=>startEdit(ex)}>E</button>
          <button className="btn btn-d btn-sm" style={{padding:"6px 8px"}} onClick={()=>setConfirmDelete(ex)}>D</button>
        </div>
      </div>
    );
  }

  const NAV = [
    { id:"dashboard", icon:"🏠", label:"Dashboard" },
    { id:"list", icon:"💳", label:"Crédito" },
    { id:"medeben", icon:"🤝", label:"Debemos", badge: debemosCount },
    { id:"budget", icon:"💰", label:"Presupuesto" },
    { id:"split", icon:"🧾", label:"Dividir cuenta" },
    { id:"summary", icon:"📊", label:"Resumen" },
    ...(me?.rol === "admin" ? [{ id:"accounts", icon:"👥", label:"Cuentas" }] : []),
  ];
  const goTo = id => { setTab(id); setMenuOpen(false); window.scrollTo(0,0); };
  // Jump to a section, and to a spot inside it once it has rendered.
  const openCategory = (cat, period) => {
    setCatView({ cat, range: period ? "bisemana" : "mes", period: period || null });
    setTab("categoria");
    window.scrollTo(0,0);
  };
  const goSection = (id, anchor) => {
    setTab(id);
    window.scrollTo(0,0);
    if (anchor) setTimeout(() => {
      const el = document.getElementById(anchor);
      if (el) window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - 12) });
    }, 80);
  };
  const renderInbox = ({ collapsed = false, onToggle = null, onGo = null } = {}) => (plaid.items.length > 0 || inboxRows.length > 0) && (
            <div id="por-revisar" className="card" style={{padding:14, marginBottom:16}}>
              <div style={{display:"flex",alignItems:"flex-start",justifyContent:"space-between",gap:8,marginBottom:collapsed?0:10}}>
              <div style={{fontSize:11,letterSpacing:1,color:"#94a3b8",fontWeight:700,flex:onToggle?1:undefined,cursor:onToggle?"pointer":undefined,minHeight:onToggle?30:undefined}} onClick={onToggle||undefined}>
                {onToggle && <span style={{display:"inline-block",marginRight:6,transition:"transform .2s",transform:collapsed?"none":"rotate(90deg)"}}>▸</span>}
                🏦 POR REVISAR ({inboxView.length})
                {inboxPendingCount > 0 && <span> · {inboxPendingCount} en proceso</span>}
                {inboxAdjustCount > 0 && <span style={{color:"#dc2626"}}> · ⚠️ {inboxAdjustCount} cambio{inboxAdjustCount!==1?"s":""} de monto</span>}
                {inboxDupCount > 0 && <span style={{color:"#b45309"}}> · ⚠️ {inboxDupCount} posible{inboxDupCount!==1?"s":""} duplicado{inboxDupCount!==1?"s":""}</span>}
                {onGo && <div style={{marginTop:6}}><GoLink label="Crédito" onClick={e=>{e.stopPropagation(); onGo();}} /></div>}
              </div>
              {plaid.items.length > 0 && (
                <div style={{textAlign:"right",flexShrink:0}}>
                  <button className="btn btn-g btn-sm" disabled={plaidSyncing} onClick={syncBank}>{plaidSyncing ? "Sincronizando..." : "🔄 Sincronizar"}</button>
                  {plaidLastSync && <div style={{fontSize:9,color:"#94a3b8",marginTop:3}}>Ultima: {plaidLastSync.toLocaleTimeString("es",{hour:"numeric",minute:"2-digit"})}</div>}
                </div>
              )}
              </div>
              {!collapsed && (<>
              {plaid.items.filter(i => i.error).map(i => (
                <div key={i.itemId} style={{display:"flex",alignItems:"center",gap:8,padding:"8px 10px",marginBottom:8,background:"#fef2f2",border:"1px solid #fecaca",borderRadius:8,fontSize:11,color:"#b91c1c"}}>
                  <span style={{flex:1}}>⚠️ <b>{i.institution || "Banco"}</b>: {bankErrorText(i.error)}</span>
                  <button className="btn btn-d btn-sm" onClick={()=>openBankSettings(i)}>Ver</button>
                </div>
              ))}
              {inboxView.length === 0 && <div style={{fontSize:12,color:"#94a3b8",padding:"6px 0"}}>Todo al dia ✓</div>}
              {inboxView.map(r => (
                <div key={r.txId} style={{display:"flex",alignItems:"center",flexWrap:"wrap",gap:8,padding:"10px 10px 10px 12px",marginBottom:8,borderRadius:12,
                  borderLeft:`5px solid ${accountColor(inboxShownCard(r))}`,background:`color-mix(in srgb, ${accountColor(inboxShownCard(r))} 11%, #fff)`}}>
                  <div style={{fontSize:18,width:22,textAlign:"center"}}>{CAT_EMOJI[r.category]||"📦"}</div>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontSize:13,fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{r.name}</div>
                    <div style={{fontSize:11,color:"#94a3b8",display:"flex",gap:4,flexWrap:"wrap",alignItems:"center"}}>
                      <span>{r.date}</span>
                      <span style={{background:accountColor(inboxShownCard(r)),color:"#fff",borderRadius:99,padding:"1px 9px",fontSize:10,fontWeight:700,whiteSpace:"nowrap"}}>{cardName(inboxShownCard(r))}{inboxGuessed(r) ? " · por defecto" : ""}</span>
                      {r.pending && r.status !== "ajuste" && <span className="badge badge-blue" style={{fontSize:8,padding:"1px 6px"}}>En proceso</span>}
                      {r.transfer && <span className="badge badge-gray" style={{fontSize:8,padding:"1px 6px"}}>Transferencia</span>}
                      {r.applepay && <span className="badge badge-blue" style={{fontSize:8,padding:"1px 6px"}}>Apple Pay</span>}
                    </div>
                  </div>
                  <div style={{fontSize:14,fontWeight:700}}>{fmt(r.amount)}</div>
                  {r.status === "ajuste" ? (
                    <>
                      {r.match && <button className="btn btn-p btn-sm" onClick={()=>startAdjust(r, r.match)}>{r.ajuste==="monto" ? "Ajustar gasto" : "Ver gasto"}</button>}
                      <button className="btn btn-g btn-sm" onClick={()=>resolveInbox(r.txId,"imported")}>{r.ajuste==="monto" ? "Dejarlo asi" : "Listo"}</button>
                    </>
                  ) : r.sim ? (
                    <>
                      <button className="btn btn-p btn-sm" onClick={()=>resolveInbox(r.txId,"dismissed")}>Es el mismo</button>
                      <button className="btn btn-g btn-sm" onClick={()=>startImport(r)}>Agregar igual</button>
                    </>
                  ) : (
                    <>
                      <button className="btn btn-p btn-sm" onClick={()=>startImport(r)}>Revisar</button>
                      <button className="btn btn-g btn-sm" onClick={()=>resolveInbox(r.txId,"dismissed")}>X</button>
                    </>
                  )}
                  {r.status === "ajuste" && (
                    <div style={{flexBasis:"100%",padding:"6px 8px",background:"#fef2f2",border:"1px solid #fecaca",borderRadius:8,fontSize:11,color:"#b91c1c"}}>
                      {r.ajuste === "monto"
                        ? <>💱 El monto final cambio: lo agregaste como <b>{fmt(r.prevAmount)}</b> y el banco cobro <b>{fmt(r.amount)}</b>.{r.match ? ` Gasto: ${r.match.desc}.` : " No encontre el gasto que agregaste."}</>
                        : <>⚠️ Este movimiento en proceso (<b>{fmt(r.prevAmount)}</b>) desaparecio del banco; puede haber sido una retencion cancelada.{r.match ? ` Gasto: ${r.match.desc}.` : ""}</>}
                    </div>
                  )}
                  {r.sim && (
                    <div style={{flexBasis:"100%",padding:"6px 8px",background:"#fffbeb",border:"1px solid #fde68a",borderRadius:8,fontSize:11,color:"#b45309"}}>
                      ⚠️ {r.sim.kind==="same" ? "Mismo monto que" : "Parecido a"}: <b>{r.sim.expense.desc}</b> · {fmt(r.sim.expense.amount)} · {r.sim.expense.date} · {cardName(r.sim.expense.account)}
                    </div>
                  )}
                </div>
              ))}
              </>)}
            </div>
          );
  const inboxCard = renderInbox();

  return (
    <div style={{minHeight:"100vh",background:"#f1f5f9",fontFamily:"'DM Sans','Helvetica Neue',sans-serif",color:"#0f172a"}}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@300;400;500;600;700&family=Playfair+Display:wght@700&display=swap');
        *{box-sizing:border-box;margin:0;padding:0;}
        input,select,textarea{outline:none;-webkit-appearance:none;}
        input:focus,select:focus,textarea:focus{border-color:#0f4c81!important;box-shadow:0 0 0 3px rgba(15,76,129,0.12);}
        .inp{background:#fff;border:1.5px solid #e2e8f0;color:#0f172a;padding:11px 14px;border-radius:10px;font-family:'DM Sans',sans-serif;font-size:14px;width:100%;transition:all .15s;}
        .sel{background:#fff;border:1.5px solid #e2e8f0;color:#0f172a;padding:11px 14px;border-radius:10px;font-family:'DM Sans',sans-serif;font-size:14px;width:100%;cursor:pointer;}
        .btn{cursor:pointer;border:none;font-family:'DM Sans',sans-serif;font-size:13px;border-radius:10px;padding:10px 18px;transition:all .15s;font-weight:600;}
        .btn:hover:not(:disabled){transform:translateY(-1px);box-shadow:0 4px 12px rgba(0,0,0,.1);}
        .btn:active{transform:translateY(0);}
        .btn:disabled{opacity:.5;cursor:default;}
        .btn-p{background:#0f4c81;color:#fff;}
        .btn-g{background:#fff;color:#64748b;border:1.5px solid #e2e8f0;}
        .btn-g:hover:not(:disabled){border-color:#cbd5e1;color:#0f172a;}
        .btn-d{background:#fef2f2;color:#dc2626;border:1.5px solid #fecaca;}
        .btn-amber{background:#fffbeb;color:#b45309;border:1.5px solid #fde68a;}
        .btn-sm{padding:6px 12px;font-size:12px;border-radius:8px;}
        .tog{padding:8px 14px;border-radius:20px;font-size:12px;cursor:pointer;border:none;background:transparent;color:#64748b;font-family:'DM Sans',sans-serif;font-weight:600;transition:all .15s;white-space:nowrap;}
        .tog.on{background:#0f4c81;color:#fff;}
        .ptt{display:flex;background:#f1f5f9;border-radius:8px;padding:3px;gap:2px;}
        .pto{flex:1;padding:7px 8px;text-align:center;font-size:12px;cursor:pointer;border:none;background:transparent;color:#64748b;font-family:'DM Sans',sans-serif;font-weight:600;transition:all .15s;border-radius:6px;}
        .pto.on{background:#fff;color:#0f4c81;box-shadow:0 1px 4px rgba(0,0,0,.1);}
        .chk{width:24px;height:24px;border-radius:7px;border:2px solid #e2e8f0;background:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;transition:all .15s;}
        .chk:hover{border-color:#94a3b8;transform:scale(1.05);}
        .chk.blue.on{background:#0f4c81;border-color:#0f4c81;box-shadow:0 2px 8px rgba(15,76,129,.3);}
        .chk.green.on{background:#059669;border-color:#059669;box-shadow:0 2px 8px rgba(5,150,105,.3);}
        .chk.amber.on{background:#b45309;border-color:#b45309;box-shadow:0 2px 8px rgba(180,83,9,.3);}
        .suggest{position:absolute;top:100%;left:0;right:0;background:#fff;border:1.5px solid #e2e8f0;border-radius:10px;margin-top:4px;z-index:50;box-shadow:0 8px 24px rgba(0,0,0,.1);overflow:hidden;}
        .suggest-item{padding:9px 14px;font-size:13px;cursor:pointer;}
        .suggest-item:hover{background:#f1f5f9;}
        .card{background:#fff;border-radius:14px;padding:20px;box-shadow:0 1px 4px rgba(0,0,0,.06);}
        .toast{position:fixed;bottom:88px;left:50%;transform:translateX(-50%);padding:12px 24px;border-radius:12px;font-size:13px;z-index:999;animation:pop .2s ease;font-weight:600;box-shadow:0 8px 24px rgba(0,0,0,.15);white-space:nowrap;}
        .tok{background:#0f4c81;color:#fff;}
        .twarn{background:#dc2626;color:#fff;}
        @keyframes pop{from{opacity:0;transform:translateX(-50%) translateY(8px);}to{opacity:1;transform:translateX(-50%) translateY(0);}}
        .pulse{animation:pulse 1.5s ease-in-out infinite;}
        @keyframes pulse{0%,100%{opacity:1;}50%{opacity:.4;}}
        .overlay{position:fixed;inset:0;background:rgba(15,23,42,.5);z-index:200;display:flex;align-items:flex-end;justify-content:center;backdrop-filter:blur(4px);}
        .sheet{background:#fff;border-radius:20px 20px 0 0;padding:28px 24px 40px;width:100%;max-width:720px;max-height:90vh;overflow-y:auto;animation:slideUp .25s ease;}
        @keyframes slideUp{from{transform:translateY(100%);}to{transform:translateY(0);}}
        .modal-overlay{position:fixed;inset:0;background:rgba(15,23,42,.5);z-index:300;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px);padding:20px;}
        .modal{background:#fff;border-radius:20px;padding:28px;max-width:380px;width:90%;box-shadow:0 20px 60px rgba(0,0,0,.2);animation:popIn .2s ease;}
        @keyframes popIn{from{opacity:0;transform:scale(.95);}to{opacity:1;transform:scale(1);}}
        .badge{display:inline-flex;align-items:center;gap:4px;font-size:10px;padding:3px 8px;border-radius:20px;font-weight:600;white-space:nowrap;}
        .badge-blue{background:#eff6ff;color:#0f4c81;border:1px solid #bfdbfe;}
        .badge-gray{background:#f8fafc;color:#94a3b8;border:1px solid #e2e8f0;}
        .badge-amber{background:#fffbeb;color:#b45309;border:1px solid #fde68a;}
        .badge-green{background:#f0fdf4;color:#059669;border:1px solid #bbf7d0;}
        .src-badge{font-size:9px;font-weight:700;letter-spacing:.3px;padding:2px 7px;border-radius:20px;background:#f1f5f9;color:#64748b;}
        .rec-row{display:flex;align-items:center;gap:10px;padding:11px 14px;background:#fff;border:1.5px solid #e2e8f0;border-radius:10px;margin-bottom:8px;}

        /* ---- credit-card hero stack ---- */
        .card-stack{position:relative;height:172px;margin-bottom:6px;}
        .card-stack .stack-card{
          position:absolute;left:0;right:0;top:0;border-radius:20px;padding:18px 20px;color:#fff;overflow:hidden;
          transition:transform .25s cubic-bezier(.3,.9,.4,1), box-shadow .25s ease, opacity .25s ease; cursor:pointer;
        }
        .stack-card::after{content:"";position:absolute;inset:-40% -10% auto auto;width:200px;height:200px;border-radius:50%;
          background:radial-gradient(circle at 30% 30%, rgba(255,255,255,.16), transparent 65%);}
        .stack-card.back{transform:translateY(0) scale(.94);z-index:1;opacity:.92;box-shadow:0 10px 20px -12px rgba(15,23,42,.35);}
        .stack-card.front{transform:translateY(18px) scale(1);z-index:2;box-shadow:0 16px 30px -14px rgba(15,76,129,.5);}
        .card-row1{display:flex;align-items:flex-start;justify-content:space-between;}
        .card-brand{font-size:10.5px;font-weight:700;letter-spacing:2.2px;opacity:.85;}
        .card-chip{width:28px;height:20px;border-radius:5px;margin-top:6px;background:linear-gradient(135deg,#fde68a,#f3c969);box-shadow:inset 0 0 0 1px rgba(0,0,0,.08);}
        .card-dots{font-size:16px;letter-spacing:2px;opacity:.85;}
        .card-row2{display:flex;align-items:flex-end;justify-content:space-between;position:relative;z-index:1;margin-top:22px;}
        .card-label{font-size:9px;letter-spacing:1.5px;opacity:.7;margin-bottom:3px;}
        .card-value{font-size:13px;font-weight:600;}
        .card-total{text-align:right;}
        .card-total .serif{font-size:24px;font-weight:700;line-height:1;}
        .due-pill{display:inline-flex;margin-top:8px;padding:3px 9px;border-radius:20px;background:rgba(255,255,255,.18);font-size:10px;font-weight:700;letter-spacing:.3px;}
        .pay-strip{background:#fff;border-radius:16px;padding:14px 16px;margin-top:12px;box-shadow:0 1px 4px rgba(0,0,0,.06);}
        .pay-top{display:flex;align-items:center;justify-content:space-between;gap:12px;}
        .pay-lbl{font-size:10px;letter-spacing:1.2px;font-weight:700;color:#64748b;}
        .pay-due{font-family:'Playfair Display',serif;font-size:24px;font-weight:700;color:#0f172a;line-height:1.2;}
        .pay-sub{font-size:11px;color:#64748b;margin-top:2px;}
        .sel-wrap{position:relative;}
        .sel-wrap .sel{appearance:none;-webkit-appearance:none;padding-right:38px;}
        .sel-arrow{position:absolute;right:14px;top:50%;transform:translateY(-50%);pointer-events:none;color:#64748b;font-size:14px;}
        .pay-last{font-size:12px;color:#475569;}
        .pay-last b{color:#0f172a;font-weight:700;}
        .pay-toggle{border:none;background:none;color:#0f4c81;font-size:12px;font-weight:700;cursor:pointer;font-family:inherit;padding:8px 4px;}
        .pay-list{margin-top:10px;border-top:1px solid #e2e8f0;padding-top:6px;}
        .pay-row{display:flex;align-items:center;gap:8px;padding:6px 0;font-size:12px;color:#334155;}
        .pay-dot{width:8px;height:8px;border-radius:50%;flex-shrink:0;}
        .pay-what{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#64748b;}
        .pay-x{border:none;background:none;color:#94a3b8;font-size:13px;cursor:pointer;padding:4px 6px;}
        .all-hero{border-radius:20px;padding:18px 20px;color:#fff;background:linear-gradient(135deg,#1e293b,#0f172a);box-shadow:0 16px 30px -14px rgba(15,23,42,.5);}
        .all-row{display:flex;align-items:center;gap:10px;width:100%;background:none;border:none;color:#fff;font-family:inherit;font-size:13px;padding:7px 0;cursor:pointer;}
        .chipcard{flex-shrink:0;display:flex;flex-direction:column;align-items:flex-start;gap:1px;padding:8px 14px;border-radius:14px;background:#fff;color:#334155;text-align:left;}
        .chipcard span{font-size:11px;font-weight:600;opacity:.9;}
        .chipcard b{font-size:13px;font-variant-numeric:tabular-nums;}
        .stack-hint{text-align:center;font-size:10.5px;color:#94a3b8;margin-bottom:14px;}
        .stack-hint b{color:#64748b;}

        /* ---- quick actions ---- */
        .quick{display:flex;justify-content:space-between;margin-bottom:6px;}
        .qbtn{display:flex;flex-direction:column;align-items:center;gap:6px;background:none;border:none;cursor:pointer;color:#0f172a;font-family:inherit;width:70px;}
        .qbtn .qicon{width:44px;height:44px;border-radius:15px;background:#fff;border:1px solid #e2e8f0;display:flex;align-items:center;justify-content:center;font-size:18px;box-shadow:0 1px 2px rgba(15,23,42,.05);transition:transform .15s ease;}
        .qbtn:active .qicon{transform:scale(.94);}
        .qbtn span{font-size:10.5px;font-weight:600;color:#64748b;}

        /* ---- stat tiles ---- */
        .stat{border-radius:14px;}
        .stat.blue{background:#eff6ff;border:1px solid #bfdbfe;}
        .stat.amber{background:#fffbeb;border:1px solid #fde68a;}
        .stat.green{background:#f0fdf4;border:1px solid #bbf7d0;}
        .stat.rose{background:#fdf2f8;border:1px solid #fbcfe8;}
        .brand-btn{display:flex;align-items:center;gap:10px;background:none;border:none;padding:0;cursor:pointer;font-family:inherit;color:inherit;border-radius:10px;}
        .brand-btn:focus-visible{outline:2px solid #0f4c81;outline-offset:3px;}
        .stat.slate{background:#f1f5f9;border:1px solid #cbd5e1;}
        .stat.slate .stat-label, .stat.slate .stat-value{color:#334155;}
        .stat.rose .stat-label, .stat.rose .stat-value{color:#9d174d;}
        .stat-sub{font-size:10px;margin-top:2px;opacity:.7;}
        .stat.blue .stat-sub{color:#0f4c81;}
        .stat.amber .stat-sub{color:#b45309;}
        .stat.rose .stat-sub{color:#9d174d;}
        .dash-link{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:10px 14px;border-radius:12px;font-family:inherit;font-size:16px;cursor:pointer;text-align:left;}
        .dash-link b{display:block;font-size:15px;font-weight:700;margin-top:2px;}
        .dash-link-l{display:block;font-size:9px;font-weight:700;letter-spacing:.8px;opacity:.85;}
        .dash-link.blue{border:1px solid #bfdbfe;background:#eff6ff;color:#0f4c81;}
        .dash-link.amber{border:1px solid #fde68a;background:#fffbeb;color:#b45309;}
        .stat-label{font-size:9px;font-weight:700;letter-spacing:.8px;opacity:.8;}
        .stat.blue .stat-label, .stat.blue .stat-value{color:#0f4c81;}
        .stat.amber .stat-label, .stat.amber .stat-value{color:#b45309;}
        .stat.green .stat-label, .stat.green .stat-value{color:#059669;}
        .stat-value{font-weight:700;margin-top:3px;}

        /* ---- transaction rows ---- */
        .tx{display:flex;align-items:flex-start;gap:10px;padding:12px 0;border-bottom:1px solid #e2e8f0;}
        .tx:last-child{border-bottom:none;}
        .tx.tx-dim{opacity:.4;}
        .tx-checks{display:flex;flex-direction:column;gap:6px;padding-top:2px;flex-shrink:0;}
        .tx-ico{width:38px;height:38px;border-radius:12px;flex-shrink:0;display:flex;align-items:center;justify-content:center;font-size:16px;background:#f1f5f9;margin-top:1px;}
        .tx-mid{flex:1;min-width:0;padding-top:2px;}
        .tx-title{font-size:13.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
        .tx-sub{font-size:11px;color:#94a3b8;margin-top:2px;display:flex;flex-wrap:wrap;gap:5px;align-items:center;}
        .tx-note{font-size:11px;color:#94a3b8;margin-top:3px;font-style:italic;}
        .tx-amt{text-align:right;flex-shrink:0;padding-top:2px;}
        .tx-amt .n{font-size:14px;font-weight:700;}
        .tx-amt .owe{font-size:10.5px;color:#b45309;font-weight:700;margin-top:2px;}
        .tx-actions{display:flex;flex-direction:column;gap:4px;flex-shrink:0;}
        .day-head{display:flex;justify-content:space-between;align-items:baseline;margin:18px 0 8px;padding:0 2px;font-size:11px;font-weight:700;color:#64748b;letter-spacing:1px;text-transform:uppercase;}
        .empty-state{text-align:center;padding:60px 0;font-size:13px;color:#cbd5e1;}

        /* ---- Nuevo gasto: receipt preview + category grid ---- */
        .acct-toggle{display:flex;gap:8px;margin-bottom:16px;}
        .acct-btn{flex:1;padding:13px 10px;border-radius:12px;border:1.5px solid #e2e8f0;background:#fff;font-family:inherit;font-size:12.5px;font-weight:700;color:#64748b;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;}
        .acct-btn.on.discover{border-color:#0f4c81;background:#eff6ff;color:#0f4c81;}
        .acct-btn.on.debito{border-color:#0f172a;background:#f1f5f9;color:#0f172a;}
        .acct-dot{width:8px;height:8px;border-radius:50%;}
        .acct-btn.on .acct-dot{background:#fff!important;}
        .receipt{border-radius:16px;padding:16px 18px;background:#fff;border:1.5px solid #e2e8f0;box-shadow:0 1px 3px rgba(15,23,42,.05);margin-bottom:16px;}
        .receipt-top{display:flex;align-items:center;gap:12px;}
        .receipt-ico{width:44px;height:44px;border-radius:13px;background:#fffbeb;border:1px solid #fde68a;display:flex;align-items:center;justify-content:center;font-size:19px;flex-shrink:0;}
        .receipt-desc{font-size:14.5px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:150px;}
        .receipt-cat{font-size:11px;color:#64748b;margin-top:2px;}
        .receipt-amt{margin-left:auto;text-align:right;flex-shrink:0;}
        .receipt-amt .serif{font-size:22px;font-weight:700;}
        .receipt-split{margin-top:12px;padding-top:12px;border-top:1px dashed #e2e8f0;display:flex;justify-content:space-between;font-size:12px;color:#64748b;}
        .receipt-split b{color:#b45309;font-weight:700;}
        .field{margin-bottom:12px;}
        .field label{display:block;font-size:10.5px;font-weight:700;letter-spacing:.6px;color:#94a3b8;text-transform:uppercase;margin-bottom:6px;}
        .row2{display:grid;grid-template-columns:1fr 1fr;gap:10px;}
        .catgrid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;}
        .catchip{display:flex;flex-direction:column;align-items:center;gap:5px;border:1.5px solid #e2e8f0;border-radius:13px;padding:10px 4px;background:#fff;cursor:pointer;font-family:inherit;}
        .catchip .e{font-size:17px;}
        .catchip span{font-size:9.5px;font-weight:700;color:#64748b;text-align:center;}
        .catchip.on{border-color:#0f4c81;background:#eff6ff;}
        .catchip.on span{color:#0f4c81;}
        .save-btn{width:100%;margin-top:8px;padding:14px;border:none;border-radius:14px;background:linear-gradient(135deg,#0f4c81,#1e6ab0);color:#fff;font-family:inherit;font-size:14.5px;font-weight:700;cursor:pointer;box-shadow:0 10px 20px -10px rgba(15,76,129,.6);}

        /* ---- Me deben ---- */
        .medeben-banner{border-radius:18px;padding:18px 20px;color:#fff;margin-bottom:14px;background:linear-gradient(135deg,#b45309,#d97706);box-shadow:0 14px 26px -14px rgba(180,83,9,.5);display:flex;justify-content:space-between;align-items:flex-end;}
        .mb-label{font-size:10px;letter-spacing:2px;font-weight:700;opacity:.85;}
        .mb-total{font-size:30px;font-weight:700;line-height:1.1;margin-top:2px;}
        .mb-sub{font-size:11px;opacity:.85;margin-top:4px;}

        /* ---- Resumen chart ---- */
        .chart-card{margin-bottom:18px;border-radius:16px;padding:16px 16px 12px;background:#fff;border:1px solid #e2e8f0;box-shadow:0 1px 3px rgba(15,23,42,.05);}
        .chart-legend{display:flex;gap:14px;font-size:11px;color:#64748b;margin-bottom:8px;}
        .chart-legend .sw{width:8px;height:8px;border-radius:2px;display:inline-block;margin-right:4px;}

        /* ---- bottom tab bar ---- */
        .hide-numbers input[type=number]{filter:blur(6px);}
        .who-badge{font-size:10px;font-weight:700;color:#475569;background:#f1f5f9;border-radius:99px;padding:1px 8px;}
        .menu-btn{width:36px;height:36px;border-radius:10px;border:1px solid #e2e8f0;background:#fff;font-size:18px;cursor:pointer;color:#334155;font-family:inherit;display:flex;align-items:center;justify-content:center;flex-shrink:0;}
        .fab{position:fixed;right:18px;bottom:calc(20px + env(safe-area-inset-bottom));width:56px;height:56px;border-radius:18px;border:none;cursor:pointer;background:linear-gradient(135deg,#0f4c81,#1e6ab0);color:#fff;font-size:28px;font-weight:400;line-height:1;box-shadow:0 10px 22px -6px rgba(15,76,129,.55);z-index:150;display:flex;align-items:center;justify-content:center;font-family:inherit;}
        .fab:active{transform:scale(.95);}
        .drawer-overlay{position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:350;animation:fadeIn .18s ease;}
        .drawer{position:absolute;left:0;top:0;bottom:0;width:min(290px,82vw);background:#fff;padding:calc(18px + env(safe-area-inset-top)) 16px 20px;box-shadow:8px 0 30px rgba(0,0,0,.18);animation:drawerIn .22s ease;overflow-y:auto;}
        .drawer-item{display:flex;align-items:center;gap:10px;width:100%;padding:13px 12px;margin-bottom:4px;border:none;border-radius:12px;background:none;font-family:inherit;font-size:15px;font-weight:600;color:#334155;cursor:pointer;}
        .drawer-item.on{background:#eff6ff;color:#0f4c81;}
        @keyframes drawerIn{from{transform:translateX(-100%)}to{transform:translateX(0)}}
        @keyframes fadeIn{from{opacity:0}to{opacity:1}}
        .tabbar{position:fixed;left:50%;transform:translateX(-50%);bottom:0;width:100%;max-width:720px;background:#fff;border-top:1px solid #e2e8f0;display:flex;padding:8px 10px calc(8px + env(safe-area-inset-bottom));z-index:100;}
        .tab{flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;background:none;border:none;font-family:inherit;cursor:pointer;color:#94a3b8;padding:6px 2px;}
        .tab.on{color:#0f4c81;}
        .tab .ticon{font-size:18px;line-height:1;}
        .tab span{font-size:9.5px;font-weight:700;white-space:nowrap;}
        .fab-tab{width:42px;height:42px;border-radius:14px;margin-top:-18px;background:linear-gradient(135deg,#0f4c81,#1e6ab0);display:flex;align-items:center;justify-content:center;color:#fff;box-shadow:0 8px 16px -6px rgba(15,76,129,.5);font-size:20px;font-weight:500;line-height:1;}
      `}</style>

      {confirmDelete && (
        <div className="modal-overlay" onClick={()=>setConfirmDelete(null)}>
          <div className="modal" onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:11,letterSpacing:2,color:"#dc2626",marginBottom:12,fontWeight:700}}>ELIMINAR GASTO</div>
            <div style={{fontSize:16,marginBottom:4,fontWeight:600}}>{confirmDelete.desc}</div>
            <div style={{fontSize:13,color:"#64748b",marginBottom:20}}>{fmt(confirmDelete.amount)} · {confirmDelete.date}</div>
            <div style={{display:"flex",gap:8}}>
              <button className="btn btn-d" style={{flex:1}} onClick={doDelete}>Eliminar</button>
              <button className="btn btn-g" onClick={()=>setConfirmDelete(null)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {confirmRecDelete && (
        <div className="modal-overlay" onClick={()=>setConfirmRecDelete(null)}>
          <div className="modal" onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:11,letterSpacing:2,color:"#dc2626",marginBottom:12,fontWeight:700}}>ELIMINAR GASTO FIJO</div>
            <div style={{fontSize:16,marginBottom:4,fontWeight:600}}>{confirmRecDelete.name}</div>
            <div style={{fontSize:13,color:"#64748b",marginBottom:20}}>{fmt(confirmRecDelete.amount)} · dia {confirmRecDelete.day}</div>
            <div style={{display:"flex",gap:8}}>
              <button className="btn btn-d" style={{flex:1}} onClick={doDeleteRec}>Eliminar</button>
              <button className="btn btn-g" onClick={()=>setConfirmRecDelete(null)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {showCardsModal && (
        <div className="modal-overlay" onClick={()=>{setShowCardsModal(false); setEditingCardId(null); setEditingRuleId(null);}}>
          <div className="modal" style={{maxWidth:420,maxHeight:"85vh",overflowY:"auto"}} onClick={e=>e.stopPropagation()}>
            <div className="ptt" style={{marginBottom:16}}>
              <button className={`pto ${cardsModalTab==="tarjetas"?"on":""}`} onClick={()=>setCardsModalTab("tarjetas")}>Tarjetas</button>
              <button className={`pto ${cardsModalTab==="reglas"?"on":""}`} onClick={()=>{setCardsModalTab("reglas"); startAddRule();}}>Reglas</button>
              <button className={`pto ${cardsModalTab==="bancos"?"on":""}`} onClick={()=>{setCardsModalTab("bancos"); setBankView(null);}}>Bancos</button>
            </div>

            {cardsModalTab === "tarjetas" && (
              <>
                {cards.map(c => (
                  <div key={c.id} className="rec-row">
                    <span style={{width:14,height:14,borderRadius:"50%",background:c.color||"#0f4c81",flexShrink:0}}></span>
                    <div style={{flex:1,minWidth:0}}>
                      <div style={{fontSize:13,fontWeight:600}}>{c.nombre}{(defaultCardId ? defaultCardId===c.id : cards[0]?.id===c.id) && <span className="badge badge-blue" style={{fontSize:9,marginLeft:6}}>Principal</span>}</div>
                      <div style={{fontSize:11,color:"#94a3b8"}}>Cierra el {c.cierreDay||"20"} · Paga el {c.dueDay||"17"}</div>
                    </div>
                    <button className="btn btn-g btn-sm" style={{padding:"6px 8px"}} title="Usar como tarjeta principal" aria-label={`Usar ${c.nombre} como tarjeta principal`} onClick={()=>makeMainCard(c.id)}>{(defaultCardId ? defaultCardId===c.id : cards[0]?.id===c.id) ? "★" : "☆"}</button>
                    <button className="btn btn-g btn-sm" style={{padding:"6px 8px"}} onClick={()=>startEditCard(c)}>E</button>
                    <button className="btn btn-d btn-sm" style={{padding:"6px 8px"}} onClick={()=>setConfirmDeleteCard(c)}>D</button>
                  </div>
                ))}

                <form onSubmit={submitCardForm} style={{marginTop:16,paddingTop:16,borderTop:"1px solid #e2e8f0"}}>
                  <div style={{fontSize:11,letterSpacing:1,color:"#94a3b8",marginBottom:10,fontWeight:700}}>{editingCardId?"EDITAR TARJETA":"AGREGAR TARJETA"}</div>
                  <input className="inp" style={{marginBottom:8}} placeholder="Nombre (ej. Chase Freedom)" value={cardForm.nombre} onChange={e=>setCardForm(f=>({...f,nombre:e.target.value}))} required />
                  <div style={{display:"flex",gap:8,marginBottom:8,alignItems:"center"}}>
                    <input type="color" value={cardForm.color} onChange={e=>setCardForm(f=>({...f,color:e.target.value}))} style={{width:40,height:38,border:"1.5px solid #e2e8f0",borderRadius:8,padding:2,cursor:"pointer"}} />
                    <input className="inp" type="number" min="1" max="31" placeholder="Dia de cierre" value={cardForm.cierreDay} onChange={e=>setCardForm(f=>({...f,cierreDay:e.target.value}))} />
                    <input className="inp" type="number" min="1" max="31" placeholder="Dia de pago" value={cardForm.dueDay} onChange={e=>setCardForm(f=>({...f,dueDay:e.target.value}))} />
                  </div>
                  <div style={{display:"flex",gap:8}}>
                    <button className="btn btn-p" style={{flex:1}} type="submit">{editingCardId?"Guardar cambios":"+ Agregar tarjeta"}</button>
                    {editingCardId && <button className="btn btn-g" type="button" onClick={startAddCard}>Cancelar</button>}
                  </div>
                </form>
              </>
            )}

            {cardsModalTab === "bancos" && (() => {
              if (!plaid.configured) return <div className="empty-state" style={{padding:20}}>Plaid todavia no esta configurado.</div>;
              const bank = plaid.items.find(i => i.itemId === bankView);

              if (!bank) return (
                <>
                  <div style={{display:"flex",gap:8,marginBottom:14}}>
                    <button className="btn btn-p" style={{flex:1}} disabled={plaidBusy} onClick={askConnect}>{plaidBusy?"...":"+ Conectar banco"}</button>
                    {plaid.accounts.length > 0 && <button className="btn btn-g" disabled={plaidBusy} onClick={syncBank}>Sincronizar</button>}
                  </div>
                  {plaid.items.length === 0 && <div className="empty-state" style={{padding:20}}>Sin bancos conectados.</div>}
                  {plaid.items.map(item => {
                    const accts = plaid.accounts.filter(a => a.itemId === item.itemId);
                    const pending = plaid.inbox.filter(r => accts.some(a => a.accountId === r.accountId)).length;
                    return (
                      <div key={item.itemId} className="rec-row" style={{cursor:"pointer"}} onClick={()=>openBank(item)}>
                        <span style={{fontSize:20}}>🏦</span>
                        <div style={{flex:1,minWidth:0}}>
                          <div style={{fontSize:13,fontWeight:600}}>{bankLabel(item)}</div>
                          <div style={{fontSize:11,color:"#94a3b8"}}>{accts.length} {accts.length===1?"cuenta":"cuentas"} · {accts.filter(a=>a.cardId).length} {accts.filter(a=>a.cardId).length===1?"asociada":"asociadas"} · {pending} por revisar</div>
                        </div>
                        {item.error && <span className="badge badge-amber" style={{background:"#fef2f2",color:"#b91c1c",borderColor:"#fecaca"}}>Requiere atencion</span>}
                        {sameBankCount(item) > 1 && <span className="badge badge-amber">Repetido</span>}
                        <span style={{color:"#94a3b8",fontSize:18}}>›</span>
                      </div>
                    );
                  })}
                  <div style={{fontSize:11,color:"#94a3b8",marginTop:10}}>Toca un banco para ver sus cuentas y transacciones. Solo se importan las cuentas que asocies a una tarjeta; los movimientos llegan a "Por revisar" y tu decides cuales agregar.</div>
                </>
              );

              const accts = plaid.accounts.filter(a => a.itemId === bank.itemId);
              const acctName = id => accts.find(a => a.accountId === id)?.name || "";
              const statusOf = t => {
                if (t.status === "imported") return ["Importada","badge-green"];
                if (t.status === "dismissed") return ["Descartada","badge-gray"];
                if (t.status === "removed") return ["Eliminada por el banco","badge-gray"];
                if (t.status === "ajuste") return [t.ajuste === "monto" ? "Cambio el monto" : "Cancelada","badge-amber"];
                if (t.pending && accts.find(a => a.accountId === t.accountId)?.cardId) return ["En proceso","badge-blue"];
                return accts.find(a => a.accountId === t.accountId)?.cardId ? ["Por revisar","badge-blue"] : ["Cuenta sin asociar","badge-gray"];
              };
              return (
                <>
                  <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:12}}>
                    <button className="btn btn-g btn-sm" onClick={()=>setBankView(null)}>‹ Bancos</button>
                    <button className="btn btn-d btn-sm" disabled={plaidBusy} onClick={()=>setConfirmDisconnect(bank)}>Desconectar</button>
                  </div>
                  <div style={{fontSize:16,fontWeight:700,marginBottom:12}}>{bankLabel(bank)}</div>
                  {bank.error && (
                    <div style={{padding:"10px 12px",marginBottom:14,background:"#fef2f2",border:"1px solid #fecaca",borderRadius:10,fontSize:12,color:"#b91c1c"}}>
                      ⚠️ {bankErrorText(bank.error)}
                      <div style={{marginTop:8}}><button className="btn btn-d btn-sm" disabled={plaidBusy} onClick={()=>reconnectBank(bank)}>{plaidBusy ? "..." : "Reconectar"}</button></div>
                    </div>
                  )}

                  {bankStatus && !bankStatus.unavailable && (() => {
                    const last = bankStatus.lastSuccessfulUpdate ? new Date(bankStatus.lastSuccessfulUpdate) : null;
                    const hours = last ? (Date.now() - last.getTime()) / 3600000 : null;
                    const stale = !last || hours > 36;
                    return (
                      <div style={{padding:"8px 10px",marginBottom:14,borderRadius:8,fontSize:11,background:stale?"#fffbeb":"#f0fdf4",border:`1px solid ${stale?"#fde68a":"#bbf7d0"}`,color:stale?"#b45309":"#047857"}}>
                        {last
                          ? <>Plaid actualizo los datos de este banco por ultima vez: <b>{last.toLocaleString("es",{day:"numeric",month:"short",hour:"numeric",minute:"2-digit"})}</b>.{stale ? " La app solo ve lo que Plaid ya trajo del banco, asi que compras mas recientes que eso aun no pueden aparecer." : ""}</>
                          : <>Plaid todavia no ha completado la primera carga de este banco. Los movimientos aparecen cuando termine.</>}
                        {bankStatus.lastFailedUpdate && <div style={{marginTop:4}}>Ultimo intento fallido de Plaid con el banco: {new Date(bankStatus.lastFailedUpdate).toLocaleString("es",{day:"numeric",month:"short",hour:"numeric",minute:"2-digit"})}.</div>}
                      </div>
                    );
                  })()}
                  <div style={{fontSize:11,letterSpacing:1,color:"#94a3b8",fontWeight:700,marginBottom:8}}>CUENTAS</div>
                  {accts.map(a => (
                    <div key={a.accountId} className="rec-row" style={{flexWrap:"wrap"}}>
                      <div style={{flex:1,minWidth:140,fontSize:13,fontWeight:600}}>{a.name}{a.mask ? ` ••${a.mask}` : ""}</div>
                      <select className="sel" style={{width:"auto",fontSize:12,padding:"7px 10px"}} value={a.cardId} onChange={e=>mapPlaidAccount(a.accountId, e.target.value)}>
                        <option value="">No importar</option>
                        {cards.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                        <option value="debit">Débito</option>
                      </select>
                    </div>
                  ))}

                  <div style={{fontSize:11,letterSpacing:1,color:"#94a3b8",fontWeight:700,margin:"16px 0 8px"}}>TRANSACCIONES</div>
                  {bankTx.loading && <div className="empty-state" style={{padding:16}}>Cargando...</div>}
                  {bankTx.error && <div className="empty-state" style={{padding:16}}>No se pudieron cargar.</div>}
                  {!bankTx.loading && !bankTx.error && bankTx.rows.length === 0 && <div className="empty-state" style={{padding:16}}>Sin transacciones todavia.</div>}
                  {bankTx.rows.slice(0,50).map(t => {
                    const [label, cls] = statusOf(t);
                    return (
                      <div key={t.txId} style={{display:"flex",alignItems:"center",gap:8,padding:"8px 0",borderBottom:"1px solid #f1f5f9"}}>
                        <div style={{fontSize:16,width:20,textAlign:"center"}}>{CAT_EMOJI[t.category]||"📦"}</div>
                        <div style={{flex:1,minWidth:0}}>
                          <div style={{fontSize:13,fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{t.name}</div>
                          <div style={{fontSize:11,color:"#94a3b8"}}>{t.date} · {acctName(t.accountId)}</div>
                        </div>
                        <div style={{textAlign:"right"}}>
                          <div style={{fontSize:13,fontWeight:700}}>{fmt(t.amount)}</div>
                          <span className={`badge ${cls}`} style={{fontSize:8,padding:"1px 6px"}}>{label}</span>
                        </div>
                      </div>
                    );
                  })}
                  {bankTx.rows.length > 50 && <div style={{fontSize:11,color:"#94a3b8",marginTop:8}}>y {bankTx.rows.length-50} mas</div>}
                </>
              );
            })()}

            {cardsModalTab === "reglas" && (
              <>
                {rules.length === 0 && <div className="empty-state" style={{padding:20}}>Sin reglas todavia.</div>}
                {rules.map(r => {
                  const c = cards.find(cc=>cc.id===r.cardId);
                  return (
                    <div key={r.id} className="rec-row">
                      <span style={{width:14,height:14,borderRadius:"50%",background:c?.color||"#0f4c81",flexShrink:0}}></span>
                      <div style={{flex:1,minWidth:0}}>
                        <div style={{fontSize:13,fontWeight:600}}>{c?.nombre||r.cardId} · {r.categoria} · {r.tasa}%</div>
                        <div style={{fontSize:11,color:"#94a3b8"}}>
                          {r.periodo === "trimestre" ? "Siempre · tope por trimestre" : r.periodo === "mes" ? "Siempre · tope por mes" : (r.fechaInicio || r.fechaFin ? `${r.fechaInicio||"..."} a ${r.fechaFin||"..."}` : "Permanente")}
                          {r.tope ? ` · tope ${isHidden() ? MASK : "$"+r.tope}${r.grupo ? ` compartido (${r.grupo})` : ""}` : ""}{r.requiereActivacion ? " · requiere activar" : ""}
                        </div>
                      </div>
                      <button className="btn btn-g btn-sm" style={{padding:"6px 8px"}} onClick={()=>startEditRule(r)}>E</button>
                      <button className="btn btn-d btn-sm" style={{padding:"6px 8px"}} onClick={()=>setConfirmDeleteRule(r)}>D</button>
                    </div>
                  );
                })}

                <form onSubmit={submitRuleForm} style={{marginTop:16,paddingTop:16,borderTop:"1px solid #e2e8f0"}}>
                  <div style={{fontSize:11,letterSpacing:1,color:"#94a3b8",marginBottom:10,fontWeight:700}}>{editingRuleId?"EDITAR REGLA":"AGREGAR REGLA"}</div>
                  <div style={{display:"flex",gap:8,marginBottom:8}}>
                    <select className="sel" value={ruleForm.cardId} onChange={e=>setRuleForm(f=>({...f,cardId:e.target.value}))} required>
                      <option value="">Tarjeta</option>
                      {cards.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                    </select>
                    <select className="sel" value={ruleForm.categoria} onChange={e=>setRuleForm(f=>({...f,categoria:e.target.value}))} required>
                      <option value="">Categoria</option>
                      {CATEGORIES.map(cat => <option key={cat} value={cat}>{cat}</option>)}
                    </select>
                  </div>
                  <input className="inp" style={{marginBottom:8}} type="number" min="0" step="0.1" placeholder="Tasa % (ej. 5)" value={ruleForm.tasa} onChange={e=>setRuleForm(f=>({...f,tasa:e.target.value}))} required />
                  <div style={{fontSize:10,color:"#94a3b8",marginBottom:4}}>Cuando aplica:</div>
                  <select className="sel" style={{marginBottom:8}} value={ruleForm.periodo} onChange={e=>setRuleForm(f=>({...f,periodo:e.target.value}))}>
                    <option value="trimestre">Siempre · el tope se reinicia cada trimestre</option>
                    <option value="mes">Siempre · el tope se reinicia cada mes</option>
                    <option value="">Solo entre fechas (categoria rotativa)</option>
                  </select>
                  {!ruleForm.periodo && (
                    <>
                      <div style={{fontSize:10,color:"#94a3b8",marginBottom:4}}>Fechas (deja vacio si es permanente):</div>
                      <div style={{display:"flex",gap:8,marginBottom:8}}>
                        <input className="inp" type="date" value={ruleForm.fechaInicio} onChange={e=>setRuleForm(f=>({...f,fechaInicio:e.target.value}))} />
                        <input className="inp" type="date" value={ruleForm.fechaFin} onChange={e=>setRuleForm(f=>({...f,fechaFin:e.target.value}))} />
                      </div>
                    </>
                  )}
                  <input className="inp" style={{marginBottom:8}} type="number" min="0" step="0.01" placeholder="Tope de gasto (opcional)" value={ruleForm.tope} onChange={e=>setRuleForm(f=>({...f,tope:e.target.value}))} />
                  {ruleForm.tope && (
                    <>
                      <input className="inp" style={{marginBottom:4}} list="grupos-tope" placeholder="Tope compartido con otras categorias (opcional)" value={ruleForm.grupo} onChange={e=>setRuleForm(f=>({...f,grupo:e.target.value}))} />
                      <datalist id="grupos-tope">
                        {[...new Set(rules.filter(r => r.cardId === ruleForm.cardId && r.grupo).map(r => r.grupo))].map(g => <option key={g} value={g} />)}
                      </datalist>
                      <div style={{fontSize:10,color:"#94a3b8",marginBottom:8}}>Pon el mismo nombre en cada regla que comparta el tope (ej. "Gas y restaurantes") y el gasto se cuenta junto.</div>
                    </>
                  )}
                  <label style={{display:"flex",alignItems:"center",gap:8,marginBottom:12,fontSize:12,color:"#64748b"}}>
                    <input type="checkbox" checked={ruleForm.requiereActivacion} onChange={e=>setRuleForm(f=>({...f,requiereActivacion:e.target.checked}))} />
                    Requiere activarla cada periodo
                  </label>
                  <div style={{display:"flex",gap:8}}>
                    <button className="btn btn-p" style={{flex:1}} type="submit">{editingRuleId?"Guardar cambios":"+ Agregar regla"}</button>
                    {editingRuleId && <button className="btn btn-g" type="button" onClick={startAddRule}>Cancelar</button>}
                  </div>
                </form>
              </>
            )}

            <button className="btn btn-g" style={{width:"100%",marginTop:16}} onClick={()=>{setShowCardsModal(false); setEditingCardId(null); setEditingRuleId(null);}}>Cerrar</button>
          </div>
        </div>
      )}

      {confirmDeleteCard && (
        <div className="modal-overlay" onClick={()=>setConfirmDeleteCard(null)}>
          <div className="modal" onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:11,letterSpacing:2,color:"#dc2626",marginBottom:12,fontWeight:700}}>ELIMINAR TARJETA</div>
            <div style={{fontSize:16,marginBottom:4,fontWeight:600}}>{confirmDeleteCard.nombre}</div>
            <div style={{fontSize:13,color:"#64748b",marginBottom:20}}>Sus gastos ya registrados no se borran, solo desaparece de la lista de tarjetas.</div>
            <div style={{display:"flex",gap:8}}>
              <button className="btn btn-d" style={{flex:1}} onClick={doDeleteCard}>Eliminar</button>
              <button className="btn btn-g" onClick={()=>setConfirmDeleteCard(null)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {confirmConnect && (
        <div className="modal-overlay" onClick={()=>setConfirmConnect(false)}>
          <div className="modal" onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:11,letterSpacing:2,color:"#b45309",marginBottom:12,fontWeight:700}}>ANTES DE CONECTAR</div>
            <div style={{fontSize:14,marginBottom:6,fontWeight:600}}>Ya tienes conectado: {plaid.items.map(i=>i.institution||"un banco").join(", ")}</div>
            <div style={{fontSize:13,color:"#64748b",marginBottom:20}}>Sigue solo si es un banco distinto. Cada conexion usa uno de los 10 cupos del plan gratis de Plaid, y aunque la desconectes el cupo no se devuelve.</div>
            <div style={{display:"flex",gap:8}}>
              <button className="btn btn-p" style={{flex:1}} onClick={connectBank}>Conectar otro banco</button>
              <button className="btn btn-g" onClick={()=>setConfirmConnect(false)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {confirmDisconnect && (
        <div className="modal-overlay" onClick={()=>setConfirmDisconnect(null)}>
          <div className="modal" onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:11,letterSpacing:2,color:"#dc2626",marginBottom:12,fontWeight:700}}>DESCONECTAR BANCO</div>
            <div style={{fontSize:16,marginBottom:4,fontWeight:600}}>{confirmDisconnect.institution}</div>
            <div style={{fontSize:13,color:"#64748b",marginBottom:20}}>Se borra la conexion y sus movimientos pendientes de revisar. Los gastos que ya importaste no se tocan. En el plan gratis de Plaid el cupo no se devuelve.</div>
            <div style={{display:"flex",gap:8}}>
              <button className="btn btn-d" style={{flex:1}} onClick={disconnectBank}>Desconectar</button>
              <button className="btn btn-g" onClick={()=>setConfirmDisconnect(null)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {plaidNotice && (
        <div className="modal-overlay" onClick={()=>setPlaidNotice(null)}>
          <div className="modal" onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:11,letterSpacing:2,color:"#b45309",marginBottom:12,fontWeight:700}}>BANCO REPETIDO</div>
            <div style={{fontSize:13,color:"#64748b",marginBottom:20}}>{plaidNotice}</div>
            <button className="btn btn-p" style={{width:"100%"}} onClick={()=>setPlaidNotice(null)}>Entendido</button>
          </div>
        </div>
      )}

      {confirmDeleteRule && (
        <div className="modal-overlay" onClick={()=>setConfirmDeleteRule(null)}>
          <div className="modal" onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:11,letterSpacing:2,color:"#dc2626",marginBottom:12,fontWeight:700}}>ELIMINAR REGLA</div>
            <div style={{fontSize:16,marginBottom:4,fontWeight:600}}>{confirmDeleteRule.categoria} · {confirmDeleteRule.tasa}%</div>
            <div style={{fontSize:13,color:"#64748b",marginBottom:20}}>Esta regla dejara de contar para la recomendacion de "Mejor tarjeta hoy".</div>
            <div style={{display:"flex",gap:8}}>
              <button className="btn btn-d" style={{flex:1}} onClick={doDeleteRule}>Eliminar</button>
              <button className="btn btn-g" onClick={()=>setConfirmDeleteRule(null)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {confirmPay && (
        <div className="modal-overlay" onClick={()=>setConfirmPay(null)}>
          <div className="modal" onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:11,letterSpacing:2,color:"#dc2626",marginBottom:12,fontWeight:700}}>BORRAR PAGO</div>
            <div style={{fontSize:15,marginBottom:8,fontWeight:600}}>{fmt(confirmPay.amount)} · {confirmPay.date.slice(5)} · {cardName(confirmPay.cardId)}</div>
            <div style={{fontSize:13,color:"#64748b",marginBottom:24}}>{confirmPay.by ? `Lo registró ${confirmPay.by}. ` : ""}Al borrarlo, lo que se debe vuelve a subir en ese monto.</div>
            <div style={{display:"flex",gap:8}}>
              <button className="btn btn-d" style={{flex:1}} onClick={()=>{ removePayment(confirmPay); setConfirmPay(null); }}>Si, borrar pago</button>
              <button className="btn btn-g" onClick={()=>setConfirmPay(null)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {confirmFijosAdded && (
        <div className="modal-overlay" onClick={()=>setConfirmFijosAdded(false)}>
          <div className="modal" onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:11,letterSpacing:2,color:"#b45309",marginBottom:12,fontWeight:700}}>MARCAR GASTOS FIJOS COMO INGRESADOS</div>
            <div style={{fontSize:15,marginBottom:8,fontWeight:600}}>{fijosPend.length} {fijosPend.length === 1 ? "gasto" : "gastos"} · {fmt(fijosPend.reduce((sum, e) => sum + e.amount, 0))}</div>
            <div style={{fontSize:13,color:"#64748b",marginBottom:24}}>Dejan de contar en el recuadro de Gastos fijos del Dashboard.</div>
            <div style={{display:"flex",gap:8}}>
              <button className="btn btn-amber" style={{flex:1}} onClick={markFijosAdded}>Si, todos ingresados</button>
              <button className="btn btn-g" onClick={()=>setConfirmFijosAdded(false)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {confirmBulkPaid && (
        <div className="modal-overlay" onClick={()=>setConfirmBulkPaid(null)}>
          <div className="modal" onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:11,letterSpacing:2,color:"#b45309",marginBottom:12,fontWeight:700}}>MARCAR TODO COMO REPUESTO</div>
            <div style={{fontSize:15,marginBottom:8,fontWeight:600}}>{confirmBulkPaid.who} · {confirmBulkPaid.items.length} gastos · {fmt(totalFor(confirmBulkPaid.items, confirmBulkPaid.who))}</div>
            <div style={{fontSize:13,color:"#64748b",marginBottom:24}}>Marca como repuestos todos los gastos que {confirmBulkPaid.who} le debía a la cuenta. Dejan de contar en "{confirmBulkPaid.who} debe".</div>
            <div style={{display:"flex",gap:8}}>
              <button className="btn btn-amber" style={{flex:1}} onClick={markAllPaid}>Si, todo repuesto</button>
              <button className="btn btn-g" onClick={()=>setConfirmBulkPaid(null)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {shareText && (
        <div className="modal-overlay" onClick={()=>setShareText(null)}>
          <div className="modal" style={{maxWidth:420}} onClick={e=>e.stopPropagation()}>
            <div style={{fontSize:11,letterSpacing:2,color:"#0f4c81",marginBottom:12,fontWeight:700}}>COMPARTIR</div>
            <textarea readOnly value={shareText}
              style={{width:"100%",minHeight:160,fontSize:12,fontFamily:"'DM Sans',sans-serif",border:"1.5px solid #e2e8f0",borderRadius:10,padding:10,marginBottom:14,resize:"vertical",color:"#0f172a"}} />
            <div style={{display:"flex",flexDirection:"column",gap:8}}>
              <a className="btn btn-p" style={{textAlign:"center",textDecoration:"none"}}
                href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noreferrer">Abrir WhatsApp</a>
              <a className="btn btn-g" style={{textAlign:"center",textDecoration:"none"}}
                href={`sms:?&body=${encodeURIComponent(shareText)}`}>Enviar por SMS</a>
              <button className="btn btn-g" onClick={()=>{navigator.clipboard?.writeText(shareText);showToast("Copiado");}}>Copiar texto</button>
              <button className="btn btn-g" onClick={()=>setShareText(null)}>Cerrar</button>
            </div>
          </div>
        </div>
      )}

      {showForm && (
        <div className="overlay" onClick={cancelEdit}>
          <div className="sheet" style={{borderTop:`10px solid ${formAccount ? accountColor(formAccount) : "#f59e0b"}`,background:formAccount ? `color-mix(in srgb, ${accountColor(formAccount)} 13%, #fff)` : "#fffbeb",transition:"background .2s"}} onClick={e=>e.stopPropagation()}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}>
              <div style={{fontSize:16,fontWeight:700,color:editId?"#0f4c81":"#0f172a",display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                {editId?"Editar gasto":"Nuevo gasto"}
                <span style={{background:formAccount ? accountColor(formAccount) : "#f59e0b",color:"#fff",borderRadius:99,padding:"3px 12px",fontSize:12,fontWeight:700}}>{formAccount ? cardName(formAccount) : "¿Qué tarjeta?"}</span>
              </div>
              <button className="btn btn-g btn-sm" onClick={cancelEdit}>X</button>
            </div>
            {adjustNote && <div style={{padding:"8px 10px",background:"#fef2f2",border:"1px solid #fecaca",borderRadius:10,fontSize:12,color:"#b91c1c",marginBottom:14}}>💱 {adjustNote}</div>}

            {editId && <div style={{fontSize:11,color:"#64748b",fontWeight:600,marginBottom:6}}>¿Con qué se pagó? Toca otra para moverlo.</div>}
            {(
              <div className="acct-toggle" style={{flexWrap:"wrap"}}>
                {cards.map(c => (
                  <button key={c.id} type="button" className={`acct-btn ${formAccount===c.id?"on":""}`}
                    style={formAccount===c.id ? {borderColor:c.color||"#0f4c81", background:c.color||"#0f4c81", color:"#fff", boxShadow:`0 6px 14px -6px ${c.color||"#0f4c81"}`} : {borderLeft:`6px solid ${c.color||"#0f4c81"}`}}
                    onClick={()=>setFormAccount(c.id)}>
                    <span className="acct-dot" style={{background:c.color||"#0f4c81"}}></span>{c.nombre}
                  </button>
                ))}
                <button type="button" className={`acct-btn ${formAccount==="debit"?"on":""}`}
                  style={formAccount==="debit" ? {borderColor:"#475569", background:"#475569", color:"#fff", boxShadow:"0 6px 14px -6px #475569"} : {borderLeft:"6px solid #475569"}}
                  onClick={()=>setFormAccount("debit")}>
                  <span className="acct-dot" style={{background:formAccount==="debit"?"#fff":"#475569"}}></span>Débito
                </button>
              </div>
            )}

            <div className="receipt">
              <div className="receipt-top">
                <div className="receipt-ico">{form.category ? (CAT_EMOJI[form.category]||"📦") : "🧾"}</div>
                <div>
                  <div className="receipt-desc">{form.desc || "Descripcion"}</div>
                  <div className="receipt-cat">{form.category || "Sin categoria"}</div>
                </div>
                <div className="receipt-amt"><div className="serif">{fmt(form.amount)}</div></div>
              </div>
              {showOwed && form.owed.some(p=>p.value) && (
                <div className="receipt-split">
                  <span>{form.owed.filter(p=>p.value).map(p=>p.name||"Alguien").join(", ")} debe</span>
                  <b>{fmt(owedTotalFromForm())}</b>
                </div>
              )}
            </div>

            <form onSubmit={submitForm}>
              <div className="row2" style={{marginBottom:12}}>
                <div className="field" style={{marginBottom:0}}>
                  <label>Descripcion</label>
                  <input ref={descRef} className="inp" placeholder="ej. Chick fil a" value={form.desc}
                    onChange={e=>{
                      const val = e.target.value;
                      setForm(f=>{
                        const suggested = categoryByName[val.trim().toLowerCase()];
                        return {...f, desc: val, category: (suggested && !f.category) ? suggested : f.category};
                      });
                    }} required />
                </div>
                <div className="field" style={{marginBottom:0}}>
                  <label>Monto</label>
                  <input className="inp" type="number" placeholder="0.00" value={form.amount}
                    min="0.01" step="0.01" onChange={e=>setForm(f=>({...f,amount:e.target.value}))} required />
                </div>
              </div>

              <div className="field">
                <label>Fecha</label>
                <input className="inp" type="date" value={form.date} onChange={e=>setForm(f=>({...f,date:e.target.value}))} />
              </div>

              <div className="field">
                <label>Categoria</label>
                <div className="catgrid">
                  {CATEGORIES.map(c=>(
                    <button key={c} type="button" className={`catchip ${form.category===c?"on":""}`} onClick={()=>setForm(f=>({...f,category:c}))}>
                      <span className="e">{CAT_EMOJI[c]}</span><span>{c}</span>
                    </button>
                  ))}
                </div>
              </div>

              {freeSpendingOwner(form.category) && (
                <div style={{fontSize:11,color:"#b45309",background:"#fffbeb",border:"1px solid #fde68a",borderRadius:10,padding:"8px 12px",margin:"-6px 0 14px"}}>
                  Este gasto cuenta como lo que {freeSpendingOwner(form.category)} le debe a la cuenta en conjunto, hasta que lo marques como repuesto.
                </div>
              )}
              <div className="field">
                <input className="inp" placeholder="Nota (opcional)" value={form.note}
                  onChange={e=>setForm(f=>({...f,note:e.target.value}))} />
              </div>

              <div style={{marginBottom:14}}>
                <button type="button" onClick={()=>setShowOwed(o=>!o)}
                  style={{display:"flex",alignItems:"center",gap:8,background:"none",border:"none",cursor:"pointer",color:"#b45309",fontSize:13,fontWeight:600,padding:0}}>
                  <span style={{width:20,height:20,borderRadius:5,border:"1.5px solid #b45309",display:"flex",alignItems:"center",justifyContent:"center",fontSize:14}}>
                    {showOwed?"-":"+"}
                  </span>
                  Alguien debe a la cuenta de este gasto
                </button>
                {showOwed && (
                  <div style={{background:"#fffbeb",border:"1.5px solid #fde68a",borderRadius:12,padding:"14px 16px",marginTop:10}}>
                    <div style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:10}}>
                      {DEBTORS.map(name=>(
                        <button key={name} type="button" onClick={()=>pickKnownPerson(name)}
                          style={{background:"#fff",border:"1.5px solid #e2e8f0",borderRadius:20,cursor:"pointer",fontSize:12,fontWeight:600,color:"#374151",padding:"6px 14px"}}>{name}</button>
                      ))}
                    </div>
                    {form.owed.length===0 && (
                      <button type="button" className="btn btn-g btn-sm" onClick={addPerson} style={{fontSize:11,width:"100%"}}>+ agregar persona</button>
                    )}
                    {form.owed.map((p,i)=>(
                      <div key={i} style={{display:"flex",gap:8,alignItems:"center",marginBottom:8}}>
                        <input className="inp" placeholder="Nombre (opcional)" value={p.name}
                          onChange={e=>updatePerson(i,"name",e.target.value)} style={{flex:2,fontSize:13}} />
                        <div className="ptt" style={{flexShrink:0,width:80}}>
                          <button type="button" className={`pto ${p.type==="fixed"?"on":""}`} onClick={()=>updatePerson(i,"type","fixed")}>$</button>
                          <button type="button" className={`pto ${p.type==="pct"?"on":""}`} onClick={()=>updatePerson(i,"type","pct")}>%</button>
                        </div>
                        <input className="inp" type="number" min="0" step="0.01"
                          placeholder={p.type==="pct"?"50":"25.00"} value={p.value}
                          onChange={e=>updatePerson(i,"value",e.target.value)} style={{flex:1,fontSize:13}} />
                        <button type="button" className="btn btn-d btn-sm" style={{padding:"6px 10px"}} onClick={()=>removePerson(i)}>X</button>
                      </div>
                    ))}
                    {form.owed.length>0 && (
                      <button type="button" className="btn btn-g btn-sm" onClick={addPerson} style={{fontSize:11}}>+ agregar otro</button>
                    )}
                  </div>
                )}
              </div>

              <button type="submit" className="save-btn">{editId?"Guardar cambios":"Agregar gasto"}</button>
            </form>
          </div>
        </div>
      )}

      {showRecForm && (
        <div className="overlay" onClick={()=>{setShowRecForm(false);setEditRecId(null);setRecForm(EMPTY_REC);}}>
          <div className="sheet" onClick={e=>e.stopPropagation()}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20}}>
              <div style={{fontSize:16,fontWeight:700}}>{editRecId?"Editar gasto fijo":"Nuevo gasto fijo"}</div>
              <button className="btn btn-g btn-sm" onClick={()=>{setShowRecForm(false);setEditRecId(null);setRecForm(EMPTY_REC);}}>X</button>
            </div>
            <form onSubmit={submitRecForm}>
              <input className="inp" placeholder="Nombre (ej. Netflix)" value={recForm.name}
                onChange={e=>setRecForm(f=>({...f,name:e.target.value}))} required style={{marginBottom:12}} />
              <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:16}}>
                <input className="inp" type="number" placeholder="$ Monto" value={recForm.amount}
                  min="0.01" step="0.01" onChange={e=>setRecForm(f=>({...f,amount:e.target.value}))} required />
                <input className="inp" type="number" placeholder="Dia del mes" value={recForm.day}
                  min="1" max="31" onChange={e=>setRecForm(f=>({...f,day:e.target.value}))} required />
              </div>
              <button type="submit" className="save-btn">{editRecId?"Guardar cambios":"Agregar gasto fijo"}</button>
            </form>
          </div>
        </div>
      )}

      <div style={{background:"#fff",borderBottom:"1px solid #e2e8f0",padding:"0 20px"}}>
        <div style={{maxWidth:720,margin:"0 auto",display:"flex",alignItems:"center",justifyContent:"space-between",height:58}}>
          <div style={{display:"flex",alignItems:"center",gap:10}}>
            <button className="menu-btn" aria-label="Menú" onClick={()=>setMenuOpen(true)}>☰</button>
            <button type="button" className="brand-btn" aria-label="Ir al Dashboard" onClick={()=>goSection("dashboard")}>
            <div style={{width:34,height:34,background:"linear-gradient(135deg,#0f4c81,#1e6ab0)",borderRadius:10,display:"flex",alignItems:"center",justifyContent:"center",boxShadow:"0 2px 8px rgba(15,76,129,.3)"}}>
              <span style={{color:"#fff",fontSize:16,fontWeight:700}}>B</span>
            </div>
            <div style={{textAlign:"left"}}>
              <div style={{fontFamily:"'Playfair Display',serif",fontSize:18,fontWeight:700,letterSpacing:-.3,lineHeight:1}}>Bolsillo</div>
              <div style={{fontSize:9,color:"#94a3b8",letterSpacing:1.5,fontWeight:600}}>{(NAV.find(n=>n.id===tab)?.label || (tab==="gastosfijos" ? "Gastos fijos" : tab==="categoria" ? catView.cat : "")).toUpperCase()}{tab==="list" && activeCard ? ` · ${cardName(activeCard).toUpperCase()}` : ""}{hideNums ? " · NÚMEROS OCULTOS" : ""}</div>
            </div>
            </button>
          </div>
          <div style={{display:"flex",gap:6,alignItems:"center"}}>
            {syncing && <span style={{fontSize:11,color:"#94a3b8",fontWeight:500}} className="pulse">Guardando...</span>}
            <div style={{display:"flex",alignItems:"center",gap:4,fontSize:11,color:"#64748b",fontWeight:500}}>
              <span style={{width:7,height:7,borderRadius:"50%",background:statusDot,display:"inline-block"}}></span>
              Sheet
            </div>
            <button className="btn btn-g btn-sm" onClick={loadAll} disabled={loading}>
              {loading?"...":"Sync"}
            </button>
            <button className="btn btn-g btn-sm" onClick={logout} title="Cerrar sesión">Salir</button>
          </div>
        </div>
      </div>

      <div style={{maxWidth:720,margin:"0 auto",padding:"20px 16px 96px"}}>

        {tab==="dashboard" && (
          <Dashboard
            renderInbox={renderInbox}
            onGo={goSection}
            onCategory={openCategory}
            expenses={expenses}
            cards={cards}
            recommendations={recommendations}
            fmt={fmt}
            catEmoji={CAT_EMOJI}
            categories={CATEGORIES}
            owedFor={owedForExp}
            todayStr={today()}
            fetcher={fetchWithTimeout}
            scriptUrl={SCRIPT_URL}
          />
        )}

        {tab==="list" && <>
          <div className="card-stack" style={{height:isAll?"auto":150}}>
            {isAll && (
              <div className="all-hero">
                <div className="card-label" style={{letterSpacing:1.5}}>FALTA PAGAR · TODAS LAS TARJETAS</div>
                <div className="serif" style={{fontSize:paySum.restante < 0 ? 24 : 34,margin:"4px 0 6px"}}>{owedText(paySum.restante, fmt)}</div>
                <div style={{marginTop:8,borderTop:"1px solid rgba(255,255,255,.18)",paddingTop:8}}>
                  {cards.map(c => (
                    <button key={c.id} type="button" className="all-row" onClick={()=>setActiveCard(c.id)}>
                      <span style={{width:9,height:9,borderRadius:"50%",background:c.color||"#0f4c81",boxShadow:"0 0 0 2px rgba(255,255,255,.7)"}}></span>
                      <span style={{flex:1,textAlign:"left"}}>{c.nombre}</span>
                      <span style={{opacity:.75,fontSize:11}}>vence {dueLabel(cycles[c.id]?.due)}</span>
                      <b>{owedText(cycleTotalOf(c.id) - paidIn(c.id), fmt)}</b>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {isDebit && (
              <div className="stack-card front" style={{background:"linear-gradient(135deg,#334155,#0f172a)",transform:"none",cursor:"default"}}>
                <div className="card-row1">
                  <div><div className="card-brand">DÉBITO · CUENTA CONJUNTA</div><div className="card-chip"></div></div>
                  <div className="card-dots">•••</div>
                </div>
                <div className="card-row2">
                  <div>
                    <div className="card-label">SIN CICLO</div>
                    <div className="card-value">Sale al momento</div>
                  </div>
                  <div className="card-total">
                    <div className="card-label">GASTADO ESTE MES</div>
                    <div className="serif">{fmt(debitMonthTotal)}</div>
                  </div>
                </div>
              </div>
            )}
            {!isAll && !isDebit && (
              <div className="stack-card front"
                style={{transform:"none",cursor:"default",background: activeCardObj?.color
                  ? `linear-gradient(135deg,${cycle.isUrgent?"#dc2626,#b91c1c":`${activeCardObj.color},${activeCardObj.color}`})`
                  : `linear-gradient(135deg,${cycle.isUrgent?"#dc2626,#b91c1c":"#0f4c81,#1e6ab0"})`}}>
                <div className="card-row1">
                  <div><div className="card-brand">{(activeCardObj?.nombre || "TARJETA").toUpperCase()}</div><div className="card-chip"></div></div>
                  <div className="card-dots">•••</div>
                </div>
                <div className="card-row2">
                  <div>
                    <div className="card-label">CICLO CIERRA</div>
                    <div className="card-value">{cycle.end}</div>
                    {cycle.daysUntilDue <= 10 && (
                      <div className="due-pill">Vence {cycle.due} · {cycle.daysUntilDue<=0?"VENCIDO":cycle.daysUntilDue===1?"Manana":`${cycle.daysUntilDue}d`}</div>
                    )}
                  </div>
                  <div className="card-total">
                    <div className="card-label">FALTA PAGAR</div>
                    <div className="serif" style={paySum.restante < 0 ? {fontSize:17} : undefined}>{owedText(paySum.restante, fmt)}</div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {!isDebit && <div className="pay-strip">
            {paySum.last
              ? <div className="pay-last">Último pago: <b>{fmt(paySum.last.amount)}</b> · {dayHeaderLabel(paySum.last.date)}{isAll ? ` · ${cardName(paySum.last.cardId)}` : ""}</div>
              : <div className="pay-last">Sin pagos registrados en este ciclo.</div>}
            <div className="pay-top" style={{marginTop:8}}>
              <button type="button" className="btn btn-p" style={{padding:"10px 14px",fontSize:12}} onClick={openPay}>+ Registrar pago</button>
              {paySum.list.length > 0 && (
                <button type="button" className="pay-toggle" aria-expanded={showPayList} onClick={() => setShowPayList(o => !o)}>
                  {showPayList ? "Ocultar pagos ▴" : `Ver pagos (${paySum.list.length}) ▾`}
                </button>
              )}
            </div>
            {showPayList && paySum.list.length > 0 && (
              <div className="pay-list">
                {paySum.list.map(pay => (
                  <div key={pay.id} className="pay-row">
                    <span className="pay-dot" style={{background:accountColor(pay.cardId)}}></span>
                    <span className="pay-what">{pay.date.slice(5)} · {isAll ? `${cardName(pay.cardId)} · ` : ""}{pay.by || "—"}{pay.note ? ` · ${pay.note}` : ""}</span>
                    <b>− {fmt(pay.amount)}</b>
                    <button type="button" className="pay-x" aria-label="Borrar pago" onClick={() => setConfirmPay(pay)}>✕</button>
                  </div>
                ))}
              </div>
            )}
            <button type="button" className="pay-toggle" style={{display:"block",paddingLeft:0,marginTop:2}} aria-expanded={showPayDetail} onClick={() => setShowPayDetail(o => !o)}>
              {showPayDetail ? "Ocultar cómo sale la cuenta ▴" : "Ver cómo sale la cuenta ▾"}
            </button>
            {showPayDetail && (
              <div className="pay-list" style={{borderTop:"none",paddingTop:0}}>
                <PayLines sum={paySum} fmt={fmt} total={isAll ? allCyclesTotal : cycleTotal} totalLabel={isAll ? "TOTAL DE LOS CICLOS" : "TOTAL DEL CICLO"} />
              </div>
            )}
          </div>}

          <div style={{display:"flex",gap:8,overflowX:"auto",padding:"14px 2px 12px",scrollbarWidth:"none"}}>
            {[{id:"all",nombre:"Todas",color:"#1e293b"},
              ...cards.map(c => ({id:c.id,nombre:c.nombre,color:c.color||"#0f4c81"})),
              {id:"debit",nombre:"Débito",color:"#475569"}].map(c => (
              <button key={c.id} className="tog chipcard" style={activeCard===c.id ? {background:c.color,color:"#fff",boxShadow:`0 6px 14px -6px ${c.color}`} : {borderLeft:`6px solid ${c.color}`}}
                onClick={()=>setActiveCard(c.id)}>
                <span>{c.nombre}</span>
              </button>
            ))}
            <button className="tog" style={{flexShrink:0}} onClick={()=>setShowCardsModal(true)}>⚙️ Tarjetas</button>
          </div>

          <div className="quick">
            <button className="qbtn" onClick={()=>startAdd(addTo)}><span className="qicon">➕</span><span>Agregar</span></button>
            <button className="qbtn" onClick={()=>setTab("medeben")}><span className="qicon">🤝</span><span>Debemos</span></button>
            <button className="qbtn" onClick={()=>shareSelected(debemos)}><span className="qicon">📤</span><span>Compartir</span></button>
            <button className="qbtn" onClick={loadAll}><span className="qicon">🔄</span><span>Sync</span></button>
          </div>

          {inboxCard}

          {(
            <>
              <div style={{display:"flex",gap:6,alignItems:"center",marginBottom:12,flexWrap:"wrap"}}>
                {!isDebit && <div style={{display:"flex",background:"#e2e8f0",borderRadius:20,padding:"3px",gap:2}}>
                  {[["all","Todos"],["pending","Pendientes"],["added","Ingresados"]].map(([v,l])=>(
                    <button key={v} className={`tog ${filter===v?"on":""}`} style={{padding:"6px 12px",fontSize:11}} onClick={()=>setFilter(v)}>{l}</button>
                  ))}
                </div>}
                {availableMonths.length > 1 && (
                  <select className="sel" value={monthFilter}
                    onChange={e=>{setMonthFilter(e.target.value);setDateFrom("");setDateTo("");}}
                    style={{width:"auto",padding:"7px 12px",fontSize:12,borderRadius:20}}>
                    <option value="all">Todos los meses</option>
                    {availableMonths.map(m=><option key={m} value={m}>{monthLabel(m)}</option>)}
                  </select>
                )}
                <button className="btn btn-g btn-sm" style={{borderRadius:20,borderColor:hasActiveFilters?"#0f4c81":undefined,color:hasActiveFilters?"#0f4c81":undefined}}
                  onClick={()=>setShowFilters(s=>!s)}>
                  Filtros{hasActiveFilters?" •":""}
                </button>
                <span style={{marginLeft:"auto",fontSize:11,color:"#94a3b8",fontWeight:500}}>{filtered.length} · {fmt(filteredTotal)}</span>
              </div>

              {showFilters && (
                <div className="card" style={{padding:14,marginBottom:14}}>
                  <div style={{position:"relative",marginBottom:10}}>
                    <input className="inp" placeholder="Buscar por nombre de gasto..." value={nameFilter}
                      onChange={e=>setNameFilter(e.target.value)}
                      onFocus={()=>setShowNameSuggestions(true)}
                      onBlur={()=>setTimeout(()=>setShowNameSuggestions(false),150)} />
                    {showNameSuggestions && nameSuggestions.length>0 && (
                      <div className="suggest">
                        {nameSuggestions.map(n=>(
                          <div key={n} className="suggest-item" onMouseDown={()=>{setNameFilter(n);setShowNameSuggestions(false);}}>{n}</div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginBottom:hasActiveFilters?10:0}}>
                    <div>
                      <div style={{fontSize:10,color:"#94a3b8",marginBottom:4,fontWeight:600}}>DESDE</div>
                      <input className="inp" type="date" value={dateFrom} onChange={e=>{setDateFrom(e.target.value);setMonthFilter("all");}} />
                    </div>
                    <div>
                      <div style={{fontSize:10,color:"#94a3b8",marginBottom:4,fontWeight:600}}>HASTA</div>
                      <input className="inp" type="date" value={dateTo} onChange={e=>{setDateTo(e.target.value);setMonthFilter("all");}} />
                    </div>
                  </div>
                  {hasActiveFilters && (
                    <button className="btn btn-g btn-sm" onClick={()=>{setNameFilter("");setDateFrom("");setDateTo("");}}>Limpiar filtros</button>
                  )}
                </div>
              )}

              <div style={{display:isDebit?"none":"flex",gap:12,marginBottom:6,fontSize:11,color:"#94a3b8",fontWeight:500}}>
                <div style={{display:"flex",alignItems:"center",gap:5}}>
                  <div className="chk blue on" style={{width:16,height:16}}><span style={{fontSize:9,color:"#fff",fontWeight:800}}>v</span></div>
                  Ingresado
                </div>
                <div style={{display:"flex",alignItems:"center",gap:5}}>
                  <div className="chk green on" style={{width:16,height:16}}><span style={{fontSize:9,color:"#fff",fontWeight:800}}>v</span></div>
                  Pagado
                </div>
              </div>

              {loading ? (
                <div className="empty-state">Cargando...</div>
              ) : <>
                {filtered.length===0 && <div className="empty-state">Sin gastos aqui.</div>}
                {filteredGroups.map(group => (
                  <div key={group.date}>
                    <div className="day-head"><span>{dayHeaderLabel(group.date)}</span><span>{fmt(group.total)}</span></div>
                    {group.items.map(ex => ExpenseRow(ex, {showAdded: ex.account !== "debit", showSource: isAll}))}
                  </div>
                ))}
                {!isDebit && cardExpenses.some(e=>!e.added) && (
                  <button className="btn btn-g" style={{width:"100%",marginTop:14,borderStyle:"dashed",fontSize:12,padding:"13px"}}
                    onClick={markAllAdded}>
                    Marcar todos como ingresados ({fmt(cardExpenses.filter(e=>!e.added).reduce((s,e)=>s+e.amount,0))})
                  </button>
                )}
              </>}
            </>
          )}
        </>}

        {tab==="medeben" && (
          <div>
            <div className="medeben-banner">
              <div>
                <div className="mb-label">DEBEMOS A LA CUENTA EN CONJUNTO</div>
                <div className="serif mb-total">{fmt(debemosTotal)}</div>
                <div className="mb-sub">{debemos.map(d => `${d.who} ${fmt(d.total)}`).join(" · ")}</div>
              </div>
              {debemosCount>0 && (
                <button className="btn" style={{background:"rgba(255,255,255,.2)",color:"#fff",border:"1.5px solid rgba(255,255,255,.4)",fontSize:12,padding:"10px 16px"}}
                  onClick={()=>shareSelected(debemos)}>
                  Compartir
                </button>
              )}
            </div>

            {debemosCount===0 && <div className="empty-state">Nadie debe nada a la cuenta.</div>}

            {debemos.map(d => (
              <div key={d.who} style={{marginBottom:22}}>
                <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:8,margin:"4px 0 10px"}}>
                  <div>
                    <div style={{fontSize:16,fontWeight:700}}>{d.who} debe</div>
                    <div style={{fontSize:12,color:"#64748b"}}>{d.items.length} {d.items.length===1?"gasto":"gastos"} · <b style={{color:"#b45309"}}>{fmt(d.total)}</b></div>
                  </div>
                  {d.items.length>0 && (
                    <div style={{display:"flex",gap:6}}>
                      <button className="btn btn-g btn-sm" onClick={()=>shareSelected([d])}>Compartir</button>
                      <button className="btn btn-amber btn-sm" onClick={()=>setConfirmBulkPaid({who:d.who, items:d.items})}>Todo repuesto</button>
                    </div>
                  )}
                </div>
                {d.items.length===0
                  ? <div className="empty-state" style={{padding:"14px 0"}}>{d.who} no debe nada.</div>
                  : d.groups.map(group => (
                    <div key={group.date}>
                      <div className="day-head">
                        <span>{dayHeaderLabel(group.date)}</span>
                        <span style={{color:"#b45309"}}>{fmt(group.items.reduce((s,e)=>s+debtOf(e, d.who),0))}</span>
                      </div>
                      {group.items.map(ex => ExpenseRow(ex, {showAdded:false, showSource:true, person:d.who}))}
                    </div>
                  ))}
              </div>
            ))}
          </div>
        )}

        {tab==="categoria" && (() => {
          // Lo que cuenta en la categoría: lo que alguien debe de un gasto va a su Free spending, el resto a la categoría del gasto.
          const month = today().slice(0, 7);
          const inRange = e => catView.range === "todos" ? true
            : catView.range === "bisemana" && catView.period ? (e.date >= catView.period.start && e.date <= catView.period.end)
            : getMonth(e.date) === month;
          const hits = expenses.filter(inRange)
            .map(e => ({ e, counted: splitByCategory(e).filter(p => p.cat === catView.cat).reduce((t, p) => t + p.amount, 0) }))
            .filter(x => Math.abs(x.counted) > 0.005);
          const countedById = new Map(hits.map(x => [x.e.id, x.counted]));
          const total = hits.reduce((t, x) => t + x.counted, 0);
          const groups = groupByDate(hits.map(x => x.e));
          const ranges = [...(catView.period ? [["bisemana", "Esta bisemana"]] : []), ["mes", "Este mes"], ["todos", "Todos"]];
          return (
            <div>
              <button type="button" className="pay-toggle" style={{paddingLeft:0,marginBottom:6}} onClick={()=>goSection("dashboard")}>‹ Dashboard</button>
              <div className="medeben-banner">
                <div>
                  <div className="mb-label">{CAT_EMOJI[catView.cat]} {catView.cat.toUpperCase()}</div>
                  <div className="serif mb-total">{fmt(total)}</div>
                  <div className="mb-sub">{hits.length} {hits.length === 1 ? "gasto" : "gastos"}{catView.range === "bisemana" && catView.period ? ` · ${catView.period.label}` : ""}</div>
                </div>
              </div>
              <div style={{display:"flex",flexWrap:"wrap",gap:6,paddingBottom:8}}>
                {CATEGORIES.map(c => (
                  <button key={c} type="button" className={`tog ${catView.cat===c?"on":""}`} style={{flexShrink:0,border:"1.5px solid #e2e8f0"}} onClick={()=>setCatView(v=>({...v,cat:c}))}>{CAT_EMOJI[c]} {c}</button>
                ))}
              </div>
              <div style={{display:"flex",background:"#e2e8f0",borderRadius:20,padding:3,gap:2,marginBottom:14,width:"fit-content"}}>
                {ranges.map(([v,l])=>(
                  <button key={v} className={`tog ${catView.range===v?"on":""}`} style={{padding:"6px 14px",fontSize:12}} onClick={()=>setCatView(x=>({...x,range:v}))}>{l}</button>
                ))}
              </div>
              {hits.length===0
                ? <div className="empty-state">No hay gastos en {catView.cat} en ese período.</div>
                : groups.map(group => (
                  <div key={group.date}>
                    <div className="day-head">
                      <span>{dayHeaderLabel(group.date)}</span>
                      <span style={{color:"#b45309"}}>{fmt(group.items.reduce((t,e)=>t+(countedById.get(e.id)||0),0))}</span>
                    </div>
                    {group.items.map(ex => ExpenseRow(ex, {showSource:true, counted:countedById.get(ex.id)}))}
                  </div>
                ))}
            </div>
          );
        })()}

        {tab==="gastosfijos" && (
          <div>
            <div className="medeben-banner">
              <div>
                <div className="mb-label">GASTOS FIJOS {fijosView === "todos" ? "" : "POR INGRESAR"}</div>
                <div className="serif mb-total">{fmt(fijosShown.reduce((sum, e) => sum + e.amount, 0))}</div>
                <div className="mb-sub">{fijosShown.length} {fijosShown.length === 1 ? "gasto" : "gastos"}</div>
              </div>
              {fijosView === "pendientes" && fijosPend.length > 0 && (
                <button className="btn" style={{background:"rgba(255,255,255,.2)",color:"#fff",border:"1.5px solid rgba(255,255,255,.4)",fontSize:12,padding:"10px 16px"}}
                  onClick={()=>setConfirmFijosAdded(true)}>
                  Todos ingresados
                </button>
              )}
            </div>

            <div style={{display:"flex",background:"#e2e8f0",borderRadius:20,padding:3,gap:2,marginBottom:14,width:"fit-content"}}>
              {[["pendientes","Por ingresar"],["todos","Todos"]].map(([v,l])=>(
                <button key={v} className={`tog ${fijosView===v?"on":""}`} style={{padding:"6px 14px",fontSize:12}} onClick={()=>setFijosView(v)}>{l}</button>
              ))}
            </div>

            {fijosShown.length===0
              ? <div className="empty-state">{fijosView==="pendientes" ? "No hay gastos fijos por ingresar." : "Todavía no hay gastos con la categoría Gastos fijos."}</div>
              : fijosGroups.map(group => (
                <div key={group.date}>
                  <div className="day-head">
                    <span>{dayHeaderLabel(group.date)}</span>
                    <span style={{color:"#b45309"}}>{fmt(group.total)}</span>
                  </div>
                  {group.items.map(ex => ExpenseRow(ex, {showAdded:true, showSource:true}))}
                </div>
              ))}
          </div>
        )}

        {tab==="recurring" && (
          <div>
            <div style={{fontSize:12,color:"#64748b",marginBottom:16,lineHeight:1.5}}>
              Toca el <strong>+</strong> para agregar el cargo al listado de pendientes con la fecha de hoy.
            </div>
            {recurring.length===0 && !loading && (
              <div className="empty-state" style={{padding:"40px 0"}}>Sin gastos fijos aun.</div>
            )}
            {recurring.sort((a,b)=>parseInt(a.day)-parseInt(b.day)).map(rec=>(
              <div key={rec.id} className="rec-row">
                <div style={{flex:1}}>
                  <div style={{fontSize:14,fontWeight:600}}>{rec.name}</div>
                  <div style={{fontSize:11,color:"#94a3b8",marginTop:2}}>Dia {rec.day} de cada mes</div>
                </div>
                <div style={{fontSize:15,fontWeight:700,marginRight:8}}>{fmt(rec.amount)}</div>
                <button className="btn btn-g btn-sm" style={{padding:"6px 8px",marginRight:4}} onClick={()=>startEditRec(rec)}>E</button>
                <button className="btn btn-d btn-sm" style={{padding:"6px 8px",marginRight:8}} onClick={()=>setConfirmRecDelete(rec)}>D</button>
                <button onClick={()=>addRecurringToList(rec)}
                  style={{width:32,height:32,borderRadius:"50%",background:"#0f4c81",border:"none",color:"#fff",fontSize:20,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
                  +
                </button>
              </div>
            ))}
            <button className="btn btn-g" style={{width:"100%",marginTop:8,borderStyle:"dashed",fontSize:12,padding:"13px"}}
              onClick={()=>{setShowRecForm(true);setEditRecId(null);setRecForm(EMPTY_REC);}}>
              + agregar gasto fijo
            </button>
          </div>
        )}

        {tab==="accounts" && me?.rol === "admin" && (
          <Accounts fetcher={fetchWithTimeout} showToast={showToast} me={me} />
        )}

        {tab==="split" && (
          <Split suggestedNames={knownPeople} todayStr={today()} showToast={showToast} />
        )}

        {tab==="budget" && (
          <Budget
            expenses={expenses}
            fetcher={fetchWithTimeout}
            showToast={showToast}
            owedFor={owedForExp}
            categories={CATEGORIES}
            catEmoji={CAT_EMOJI}
            fmt={fmt}
            todayStr={today()}
            scriptUrl={SCRIPT_URL}
          />
        )}

        {tab==="summary" && (
          <div>
            {months.length===0 && <div className="empty-state">Sin gastos para resumir.</div>}

            {chartData.length>1 && (
              <div className="chart-card">
                <div className="chart-legend">
                  <span><span className="sw" style={{background:"#0f4c81"}}></span>Gastos</span>
                  <span><span className="sw" style={{background:"#b45309"}}></span>Debemos</span>
                </div>
                <svg viewBox="0 0 320 150" width="100%" height="150">
                  <line x1="30" y1="10" x2="30" y2="118" stroke="#e2e8f0" strokeWidth="1"/>
                  <line x1="30" y1="118" x2="312" y2="118" stroke="#e2e8f0" strokeWidth="1"/>
                  <text x="4" y="14" fontSize="8" fill="#94a3b8">{fmt(chartMax).replace(/\.00$/,"")}</text>
                  <text x="12" y="121" fontSize="8" fill="#94a3b8">$0</text>
                  {chartData.map((d,i) => {
                    const groupW = 282/chartData.length;
                    const gx = 30 + i*groupW;
                    const barW = Math.min(14, groupW/2 - 4);
                    const h1 = chartMax>0 ? (d.total/chartMax)*100 : 0;
                    const h2 = chartMax>0 ? (d.owed/chartMax)*100 : 0;
                    const isCurrent = d.month === getMonth(today());
                    return (
                      <g key={d.month}>
                        <rect x={gx+groupW/2-barW-2} y={118-h1} width={barW} height={h1} rx="2" fill="#0f4c81"/>
                        <rect x={gx+groupW/2+2} y={118-h2} width={barW} height={h2} rx="2" fill="#b45309"/>
                        <text x={gx+groupW/2} y="130" fontSize="8" fill={isCurrent?"#0f172a":"#94a3b8"} fontWeight={isCurrent?700:400} textAnchor="middle">
                          {monthLabel(d.month).slice(0,3)}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}

            {months.map((month, monthIdx) => {
              const monthExps = cardExpenses.filter(e=>getMonth(e.date)===month);
              const total = monthExps.reduce((s,e)=>s+e.amount,0);
              const pending = monthExps.filter(e=>!e.added).reduce((s,e)=>s+e.amount,0);
              const owedTotal = monthExps.reduce((s,e)=>s+debtTotalOf(e),0);
              const net = total - owedTotal;
              const prevMonth = months[monthIdx + 1];
              const prevTotal = prevMonth ? cardExpenses.filter(e=>getMonth(e.date)===prevMonth).reduce((s,e)=>s+e.amount,0) : 0;
              const diff = total - prevTotal;
              const diffPct = prevTotal > 0 ? Math.abs(diff/prevTotal*100).toFixed(0) : null;
              const catMap = {};
              monthExps.forEach(e=>{ splitByCategory(e).forEach(p=>{ const cat=catDisplay(p.cat); catMap[cat]=(catMap[cat]||0)+p.amount; }); });
              const topCats = Object.entries(catMap).sort((a,b)=>b[1]-a[1]).slice(0,5);
              const top3 = [...monthExps].sort((a,b)=>b.amount-a.amount).slice(0,3);
              return (
                <div key={month} className="card" style={{marginBottom:12}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:14}}>
                    <div>
                      <div style={{fontFamily:"'Playfair Display',serif",fontSize:18,fontWeight:700}}>{monthLabel(month)}</div>
                      {diffPct !== null && (
                        <div style={{display:"flex",alignItems:"center",gap:4,marginTop:4}}>
                          <span style={{fontSize:12,fontWeight:700,color:diff>0?"#dc2626":"#059669"}}>{diff>0?"^":"v"} {fmt(Math.abs(diff))}</span>
                          <span style={{fontSize:11,color:"#94a3b8"}}>({diffPct}% {diff>0?"mas":"menos"} que {monthLabel(prevMonth)})</span>
                        </div>
                      )}
                    </div>
                    <div style={{textAlign:"right"}}>
                      <div style={{fontSize:22,fontWeight:700,color:"#0f4c81"}}>{fmt(total)}</div>
                      <div style={{fontSize:11,color:"#94a3b8"}}>neto {fmt(net)}</div>
                    </div>
                  </div>
                  <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8,marginBottom:16}}>
                    <div style={{background:"#f8fafc",borderRadius:8,padding:"8px 10px"}}>
                      <div style={{fontSize:9,color:"#94a3b8",letterSpacing:1,fontWeight:600,marginBottom:2}}>GASTOS</div>
                      <div style={{fontSize:15,fontWeight:700}}>{monthExps.length}</div>
                    </div>
                    <div style={{background:"#eff6ff",borderRadius:8,padding:"8px 10px"}}>
                      <div style={{fontSize:9,color:"#0f4c81",letterSpacing:1,fontWeight:600,marginBottom:2}}>PENDIENTE</div>
                      <div style={{fontSize:15,fontWeight:700,color:"#0f4c81"}}>{fmt(pending)}</div>
                    </div>
                    <div style={{background:"#fffbeb",borderRadius:8,padding:"8px 10px"}}>
                      <div style={{fontSize:9,color:"#b45309",letterSpacing:1,fontWeight:600,marginBottom:2}}>DEBEMOS</div>
                      <div style={{fontSize:15,fontWeight:700,color:"#b45309"}}>{fmt(owedTotal)}</div>
                    </div>
                  </div>
                  {topCats.length>0 && (
                    <div style={{marginBottom:16}}>
                      <div style={{fontSize:10,color:"#94a3b8",letterSpacing:1,fontWeight:600,marginBottom:10}}>CATEGORIAS</div>
                      {topCats.map(([cat,amt])=>{
                        const pct = total>0 ? Math.round(amt/total*100) : 0;
                        return (
                          <div key={cat} style={{display:"flex",alignItems:"center",gap:8,marginBottom:8}}>
                            <div style={{fontSize:12,color:"#64748b",width:100,flexShrink:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{cat}</div>
                            <div style={{flex:1,height:6,background:"#f1f5f9",borderRadius:3,overflow:"hidden"}}>
                              <div style={{width:`${pct}%`,height:"100%",background:"linear-gradient(90deg,#0f4c81,#1e6ab0)",borderRadius:3}}></div>
                            </div>
                            <div style={{fontSize:11,color:"#94a3b8",fontWeight:600,width:28,textAlign:"right",flexShrink:0}}>{pct}%</div>
                            <div style={{fontSize:12,fontWeight:700,width:60,textAlign:"right",flexShrink:0}}>{fmt(amt)}</div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {top3.length>0 && (
                    <div>
                      <div style={{fontSize:10,color:"#94a3b8",letterSpacing:1,fontWeight:600,marginBottom:10}}>TOP GASTOS</div>
                      {top3.map((ex,i)=>(
                        <div key={ex.id} style={{display:"flex",alignItems:"center",gap:10,padding:"8px 10px",background:i===0?"#eff6ff":i===1?"#f8fafc":"#fafafa",borderRadius:8,marginBottom:6}}>
                          <div style={{width:20,height:20,borderRadius:"50%",background:i===0?"#0f4c81":i===1?"#64748b":"#94a3b8",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
                            <span style={{color:"#fff",fontSize:10,fontWeight:700}}>{i+1}</span>
                          </div>
                          <div style={{flex:1,minWidth:0}}>
                            <div style={{fontSize:13,fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{ex.desc}</div>
                            <div style={{fontSize:10,color:"#94a3b8"}}>{ex.date}{ex.category?" - "+catDisplay(ex.category):""}</div>
                          </div>
                          <div style={{fontSize:14,fontWeight:700,color:i===0?"#0f4c81":"#0f172a",flexShrink:0}}>{fmt(ex.amount)}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {menuOpen && (
        <div className="drawer-overlay" onClick={()=>setMenuOpen(false)}>
          <nav className="drawer" onClick={e=>e.stopPropagation()}>
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:18}}>
              <div style={{fontFamily:"'Playfair Display',serif",fontSize:20,fontWeight:700}}>Bolsillo</div>
              <button className="btn btn-g btn-sm" aria-label="Cerrar menú" onClick={()=>setMenuOpen(false)}>✕</button>
            </div>
            {NAV.map(n => (
              <button key={n.id} className={`drawer-item ${tab===n.id?"on":""}`} onClick={()=>goTo(n.id)}>
                <span style={{fontSize:20,width:26,textAlign:"center"}}>{n.icon}</span>
                <span style={{flex:1,textAlign:"left"}}>{n.label}</span>
                {n.badge > 0 && <span className="badge badge-amber" style={{fontSize:10}}>{n.badge}</span>}
              </button>
            ))}
            <div style={{borderTop:"1px solid #e2e8f0",margin:"14px 0 8px"}}></div>
            <button className="drawer-item" onClick={()=>{ const v = !hideNums; setHidden(v); setHideNums(v); setMenuOpen(false); showToast(v ? "Números ocultos" : "Números visibles"); }}>
              <span style={{fontSize:20,width:26,textAlign:"center"}}>{hideNums ? "👁️" : "🙈"}</span><span style={{flex:1,textAlign:"left"}}>{hideNums ? "Mostrar números" : "Ocultar números"}</span>
            </button>
            <button className="drawer-item" onClick={()=>{setMenuOpen(false); setShowCardsModal(true);}}>
              <span style={{fontSize:20,width:26,textAlign:"center"}}>⚙️</span><span style={{flex:1,textAlign:"left"}}>Tarjetas y bancos</span>
            </button>
            <button className="drawer-item" onClick={()=>{setMenuOpen(false); logout();}}>
              <span style={{fontSize:20,width:26,textAlign:"center"}}>🚪</span><span style={{flex:1,textAlign:"left"}}>Salir</span>
            </button>
          </nav>
        </div>
      )}

      <button className="fab" aria-label="Agregar gasto" onClick={()=>startAdd(addTo)}>+</button>

      {showPay && (
        <div className="modal-overlay" onClick={()=>setShowPay(false)}>
          <form className="modal" onClick={e=>e.stopPropagation()} onSubmit={addPayment}>
            <div style={{fontSize:11,letterSpacing:2,color:"#0f4c81",marginBottom:14,fontWeight:700}}>REGISTRAR PAGO</div>
            <div className="field"><label>Tarjeta</label>
              <div className="sel-wrap">
                <select className="sel" value={payForm.cardId} onChange={e=>setPayForm(f=>({...f,cardId:e.target.value}))} required>
                  <option value="" disabled>Elige una tarjeta</option>
                  {cards.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                </select>
                <span className="sel-arrow" aria-hidden="true">▾</span>
              </div>
              <div style={{fontSize:10.5,color:"#94a3b8",marginTop:6}}>El pago se aplica a esa tarjeta y también baja el total de "Todas".</div>
            </div>
            <div className="field"><label>Monto pagado</label>
              <input className="inp" type="number" min="0" step="0.01" inputMode="decimal" placeholder="0.00" value={payForm.amount} onChange={e=>setPayForm(f=>({...f,amount:e.target.value}))} required autoFocus />
            </div>
            <div className="field"><label>Fecha</label>
              <input className="inp" type="date" value={payForm.date} onChange={e=>setPayForm(f=>({...f,date:e.target.value}))} required />
            </div>
            <div className="field"><label>Nota (opcional)</label>
              <input className="inp" value={payForm.note} onChange={e=>setPayForm(f=>({...f,note:e.target.value}))} placeholder="Ej. pago del estado de cuenta" />
            </div>
            <div style={{display:"flex",gap:8,marginTop:16}}>
              <button className="btn btn-p" style={{flex:1}} type="submit">Guardar pago</button>
              <button className="btn btn-g" type="button" onClick={()=>setShowPay(false)}>Cancelar</button>
            </div>
          </form>
        </div>
      )}

      {toast && <div className={`toast ${toast.type==="warn"?"twarn":"tok"}`}>{toast.msg}</div>}
    </div>
  );
}

async function authApi(action, extra={}) {
  const res = await fetch("/api/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...extra }),
  });
  const data = await res.json().catch(()=>({}));
  if (!res.ok) throw new Error(data.error || `${action} failed`);
  return data;
}

const LG_STYLES = `
  @import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&display=swap');
  .lg-wrap{min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f1f5f9;font-family:'DM Sans','Helvetica Neue',sans-serif;padding:20px;}
  .lg-wrap *{box-sizing:border-box;}
  .lg-col{width:100%;max-width:380px;}
  .lg-card{background:#fff;border-radius:20px;padding:26px 22px 22px;width:100%;box-shadow:0 1px 4px rgba(0,0,0,.06);}
  .lg-logo{display:flex;align-items:center;justify-content:center;gap:12px;margin-bottom:20px;}
  .lg-logo img{width:46px;height:46px;border-radius:12px;}
  .lg-title{font-size:22px;font-weight:700;color:#0f172a;}
  .lg-tabs{display:flex;background:#f1f5f9;border-radius:12px;padding:4px;gap:4px;margin-bottom:20px;}
  .lg-tab{flex:1;border:none;background:transparent;font-family:inherit;font-size:14px;font-weight:600;color:#64748b;padding:10px 8px;border-radius:9px;cursor:pointer;}
  .lg-tab.on{background:#fff;color:#0f172a;box-shadow:0 1px 4px rgba(0,0,0,.1);}
  .lg-label{display:block;text-align:left;font-size:13px;font-weight:600;color:#334155;margin:0 0 6px;}
  .lg-btn{cursor:pointer;border:none;font-family:inherit;font-size:14px;border-radius:12px;padding:13px 16px;font-weight:600;width:100%;margin-bottom:10px;transition:all .15s;}
  .lg-btn:disabled{opacity:.5;cursor:default;}
  .lg-btn-p{background:#0f4c81;color:#fff;}
  .lg-btn-p:hover:not(:disabled){transform:translateY(-1px);box-shadow:0 4px 12px rgba(15,76,129,.25);}
  .lg-btn-d{background:#1e293b;color:#fff;}
  .lg-btn-g{background:#fff;color:#64748b;border:1.5px solid #e2e8f0;}
  .lg-input{background:#fff;border:1.5px solid #e2e8f0;color:#0f172a;padding:12px 14px;border-radius:10px;font-family:inherit;font-size:14px;width:100%;margin-bottom:14px;outline:none;}
  .lg-input:focus{border-color:#0f4c81;}
  .lg-code{font-family:ui-monospace,Menlo,monospace;letter-spacing:2px;text-transform:uppercase;}
  .lg-or{display:flex;align-items:center;gap:10px;color:#94a3b8;font-size:12px;margin:6px 0 14px;}
  .lg-or:before,.lg-or:after{content:"";flex:1;height:1px;background:#e2e8f0;}
  .lg-link{display:block;margin:4px auto 0;background:none;border:none;color:#64748b;font-family:inherit;font-size:12.5px;cursor:pointer;text-decoration:underline;}
  .lg-note{font-size:12px;color:#64748b;line-height:1.45;background:#f8fafc;border-radius:10px;padding:10px 12px;margin:10px 0 0;text-align:left;}
  .lg-error{color:#dc2626;font-size:12.5px;margin:-4px 0 10px;text-align:left;}
  .lg-install{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;margin-top:14px;padding:13px 16px;border-radius:14px;border:1.5px solid #e2e8f0;background:rgba(255,255,255,.7);color:#334155;font-family:inherit;font-size:14px;font-weight:600;cursor:pointer;}
  .lg-foot{text-align:center;font-size:12px;color:#94a3b8;margin:14px 0 0;}
  .lg-hint{font-size:12px;color:#94a3b8;margin:-2px 0 6px;text-align:center;}
  .lg-fab{position:fixed;right:18px;bottom:calc(20px + env(safe-area-inset-bottom));width:56px;height:56px;border-radius:18px;border:none;cursor:pointer;background:linear-gradient(135deg,#0f4c81,#1e6ab0);color:#fff;font-size:28px;font-weight:400;line-height:1;box-shadow:0 10px 22px -6px rgba(15,76,129,.55);display:flex;align-items:center;justify-content:center;font-family:inherit;}
  .lg-fab:active{transform:scale(.95);}
  .lg-fab:disabled{opacity:.6;cursor:default;}
`;

// Not installed yet? "Instalar app" uses the browser's own install prompt when it offers one
// (Android / desktop Chrome); on iPhone there is none, so it explains the Share menu steps.
const isStandalone = () => typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true);
const isIOS = () => typeof navigator !== "undefined" && /iphone|ipad|ipod/i.test(navigator.userAgent);

function LoginGate({ onLogin }) {
  const [tab, setTab] = useState("signin"); // "signin" | "create"
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [passkeySupported, setPasskeySupported] = useState(true);
  const [pwUser, setPwUser] = useState("");
  const [pwPass, setPwPass] = useState("");
  const [setupName, setSetupName] = useState("");
  const [setupCode, setSetupCode] = useState("");
  const [setupPass, setSetupPass] = useState("");
  const [forgot, setForgot] = useState(false);
  const [installEvt, setInstallEvt] = useState(null);
  const [installHelp, setInstallHelp] = useState(false);
  const [installed, setInstalled] = useState(isStandalone());

  useEffect(() => {
    if (typeof window === "undefined" || !window.PublicKeyCredential) { setPasskeySupported(false); return; }
    if (PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable) {
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
        .then(setPasskeySupported).catch(()=>setPasskeySupported(false));
    }
  }, []);

  useEffect(() => {
    const onPrompt = e => { e.preventDefault(); setInstallEvt(e); };
    const onInstalled = () => { setInstalled(true); setInstallEvt(null); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => { window.removeEventListener("beforeinstallprompt", onPrompt); window.removeEventListener("appinstalled", onInstalled); };
  }, []);

  async function handleInstall() {
    if (installEvt) {
      installEvt.prompt();
      try { await installEvt.userChoice; } catch { /* dismissed */ }
      setInstallEvt(null);
    } else setInstallHelp(h => !h);
  }

  const BLOCKED = "Tu cuenta está bloqueada. Habla con quien administra Bolsillo.";
  const setupError = err => err.name === "NotAllowedError" ? "Cancelado"
    : err.message === "invalid_setup_code" ? "Código incorrecto, usado o vencido"
    : err.message === "blocked" ? "Esta cuenta está bloqueada"
    : err.message === "missing_userLabel" ? "Escribe también tu nombre"
    : `No se pudo completar (${String(err.message || err.name || "error").slice(0, 80)})`;

  async function handlePasskeyLogin(intent = "dashboard") {
    setBusy(true); setError("");
    try {
      const { startAuthentication } = await import("@simplewebauthn/browser");
      const { options, challengeToken } = await authApi("passkey-login-options");
      const assertionResponse = await startAuthentication({ optionsJSON: options });
      const { token, userLabel } = await authApi("passkey-login-verify", { challengeToken, assertionResponse });
      onLogin(token, userLabel, intent);
    } catch (err) {
      setError(err.name === "NotAllowedError" ? "Cancelado o no reconocido" : (err.message === "blocked" || err.message === "no_access") ? BLOCKED : (err.message || "No se pudo entrar"));
    } finally { setBusy(false); }
  }

  async function handlePasswordLogin(e) {
    e.preventDefault();
    // Nothing typed: "Entrar" uses Face ID / Touch ID.
    if (!pwUser.trim() && !pwPass) {
      if (passkeySupported) return handlePasskeyLogin("dashboard");
      setError("Escribe tu nombre y tu contraseña"); return;
    }
    if (!pwUser.trim() || !pwPass) { setError("Escribe tu nombre y tu contraseña"); return; }
    setBusy(true); setError("");
    try {
      const { token, userLabel } = await authApi("password-login", { userLabel: pwUser.trim(), password: pwPass });
      onLogin(token, userLabel);
    } catch (err) { setError(err.message === "invalid_credentials" ? "Nombre o contraseña incorrectos" : (err.message === "blocked" || err.message === "no_access") ? BLOCKED : (err.message || "No se pudo entrar")); }
    finally { setBusy(false); }
  }

  async function handleSetupPasskey() {
    setBusy(true); setError("");
    try {
      const { startRegistration } = await import("@simplewebauthn/browser");
      const { options, challengeToken } = await authApi("passkey-register-options", { setupCode: setupCode.trim(), userLabel: setupName.trim() });
      const attestationResponse = await startRegistration({ optionsJSON: options });
      const { token, userLabel } = await authApi("passkey-register-verify", { challengeToken, attestationResponse });
      onLogin(token, userLabel);
    } catch (err) { setError(setupError(err)); }
    finally { setBusy(false); }
  }

  async function handleSetupPassword(e) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const { token, userLabel } = await authApi("password-set", { setupCode: setupCode.trim(), userLabel: setupName.trim(), password: setupPass });
      onLogin(token, userLabel);
    } catch (err) { setError(setupError(err)); }
    finally { setBusy(false); }
  }

  const switchTab = t => { setTab(t); setError(""); setForgot(false); };

  return (
    <div className="lg-wrap">
      <style>{LG_STYLES}</style>
      <div className="lg-col">
        <div className="lg-card">
          <div className="lg-logo">
            <img src="/apple-touch-icon.png" alt="" />
            <div className="lg-title">Bolsillo</div>
          </div>

          <div className="lg-tabs" role="tablist">
            <button role="tab" aria-selected={tab === "signin"} className={`lg-tab ${tab === "signin" ? "on" : ""}`} onClick={() => switchTab("signin")}>Entrar</button>
            <button role="tab" aria-selected={tab === "create"} className={`lg-tab ${tab === "create" ? "on" : ""}`} onClick={() => switchTab("create")}>Crear cuenta</button>
          </div>

          {tab === "signin" && (
            <>
              <form onSubmit={handlePasswordLogin}>
                <label className="lg-label" htmlFor="lg-user">Nombre</label>
                <input id="lg-user" className="lg-input" placeholder="Tu nombre" value={pwUser} onChange={e => setPwUser(e.target.value)} autoCapitalize="words" autoComplete="username" />
                <label className="lg-label" htmlFor="lg-pass">Contraseña</label>
                <input id="lg-pass" className="lg-input" type="password" placeholder="Contraseña" value={pwPass} onChange={e => setPwPass(e.target.value)} autoComplete="current-password" />
                {error && <p className="lg-error">{error}</p>}
                <button className="lg-btn lg-btn-d" type="submit" disabled={busy}>{busy ? "..." : "Entrar"}</button>
                {passkeySupported && <p className="lg-hint">Sin escribir nada, toca Entrar para usar Face ID.</p>}
              </form>
              <button className="lg-link" type="button" onClick={() => setForgot(f => !f)}>¿Olvidaste tu contraseña?</button>
              {forgot && <p className="lg-note">Pídele a quien administra Bolsillo una invitación nueva con tu nombre. En la pestaña <b>Crear cuenta</b> la usas para poner una contraseña nueva o registrar tu Face ID otra vez.</p>}
            </>
          )}

          {tab === "create" && (
            <>
              <p className="lg-note" style={{ marginTop: 0, marginBottom: 14 }}>Para crear tu cuenta necesitas una <b>invitación</b> de quien administra Bolsillo. El código sirve una sola vez y vence en 48 horas.</p>
              <label className="lg-label" htmlFor="lg-code">Código de invitación</label>
              <input id="lg-code" className="lg-input lg-code" placeholder="XXXX-XXXX-XXXX" value={setupCode} onChange={e => setSetupCode(e.target.value)} autoCapitalize="characters" autoCorrect="off" autoComplete="off" />
              <label className="lg-label" htmlFor="lg-name">Tu nombre <span style={{ fontWeight: 400, color: "#94a3b8" }}>(el de la invitación)</span></label>
              <input id="lg-name" className="lg-input" placeholder="Tu nombre" value={setupName} onChange={e => setSetupName(e.target.value)} autoCapitalize="words" autoComplete="off" />
              {passkeySupported && (
                <button className="lg-btn lg-btn-p" disabled={busy || !setupCode.trim()} onClick={handleSetupPasskey}>
                  {busy ? "..." : "🔐 Crear cuenta con Face ID / Touch ID"}
                </button>
              )}
              <div className="lg-or">o con una contraseña</div>
              <form onSubmit={handleSetupPassword}>
                <input className="lg-input" type="password" placeholder="Contraseña (mínimo 6)" value={setupPass} onChange={e => setSetupPass(e.target.value)} autoComplete="new-password" />
                {error && <p className="lg-error">{error}</p>}
                <button className="lg-btn lg-btn-d" type="submit" disabled={busy || !setupCode.trim() || setupPass.length < 6}>{busy ? "..." : "Crear cuenta con contraseña"}</button>
              </form>
            </>
          )}
        </div>

        {!installed && (
          <>
            <button className="lg-install" onClick={handleInstall}>
              <span aria-hidden="true" style={{ fontSize: 16 }}>⬇</span> Instalar app
            </button>
            {installHelp && (
              <p className="lg-note">
                {isIOS()
                  ? <>En el iPhone: abre esta página en <b>Safari</b>, toca el botón <b>Compartir</b> (el cuadro con la flecha hacia arriba) y elige <b>Agregar a pantalla de inicio</b>.</>
                  : <>En el menú de tu navegador (⋮ o Compartir) elige <b>Instalar app</b> o <b>Agregar a pantalla de inicio</b>.</>}
              </p>
            )}
          </>
        )}
        <p className="lg-foot">Solo personas autorizadas.</p>
      </div>
      {tab === "signin" && passkeySupported && (
        <button className="lg-fab" aria-label="Agregar gasto rápido" title="Agregar gasto rápido" disabled={busy} onClick={() => handlePasskeyLogin("quickadd")}>{busy ? "…" : "+"}</button>
      )}
    </div>
  );
}

// A quicker path than the full dashboard: log one expense and get out.
// Reuses the same api helpers as the main app, just without loadAll's fetch
// of every existing row first.
function QuickAdd({ onDone }) {
  const [cards, setCards] = useState([]);
  const [account, setAccount] = useState("");
  const [desc, setDesc] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today());
  const [category, setCategory] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    cardsList().then(rows => {
      setCards(rows);
      if (rows.length) setAccount(a => a || rows[0].id);
    }).catch(() => {});
  }, []);

  function reset() {
    setDesc(""); setAmount(""); setCategory(""); setDate(today()); setSaved(false); setError("");
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      await apiFor(account).append({ desc, amount, date, category, owed: [] });
      setSaved(true);
    } catch {
      setError("No se pudo guardar. Intenta de nuevo.");
    } finally { setBusy(false); }
  }

  return (
    <div className="lg-wrap">
      <style>{LG_STYLES}</style>
      <div className="lg-card">
        <div className="lg-title">➕ Gasto rápido</div>
        {saved ? (
          <>
            <p style={{color:"#059669",fontWeight:600,marginBottom:16}}>✅ Guardado</p>
            <button className="lg-btn lg-btn-p" onClick={reset}>Agregar otro</button>
            <button className="lg-btn lg-btn-g" onClick={onDone}>Ir al dashboard</button>
            <button className="lg-link" onClick={logout}>Salir</button>
          </>
        ) : (
          <form onSubmit={handleSubmit}>
            {cards.map(c => (
              <button key={c.id} type="button" className={`lg-btn ${account===c.id?"lg-btn-p":"lg-btn-g"}`} style={{marginBottom:4}} onClick={()=>setAccount(c.id)}>💳 {c.nombre}</button>
            ))}
            <button type="button" className={`lg-btn ${account==="debit"?"lg-btn-p":"lg-btn-g"}`} onClick={()=>setAccount("debit")}>🏦 Débito</button>
            <input className="lg-input" placeholder="Descripción" value={desc} onChange={e=>setDesc(e.target.value)} required />
            <input className="lg-input" type="number" step="0.01" inputMode="decimal" placeholder="Monto" value={amount} onChange={e=>setAmount(e.target.value)} required />
            <input className="lg-input" type="date" value={date} onChange={e=>setDate(e.target.value)} required />
            <select className="lg-input" value={category} onChange={e=>setCategory(e.target.value)}>
              <option value="">Categoría (opcional)</option>
              {CATEGORIES.map(c => <option key={c} value={c}>{catDisplay(c)}</option>)}
            </select>
            {error && <p className="lg-error">{error}</p>}
            <button className="lg-btn lg-btn-p" type="submit" disabled={busy}>{busy ? "..." : "Guardar"}</button>
            <button className="lg-link" type="button" onClick={onDone}>Ir al dashboard</button>
          </form>
        )}
      </div>
    </div>
  );
}

// Bumping this is a one-line change if 2 minutes ever feels too tight.
const IDLE_TIMEOUT_MS = 2 * 60 * 1000;

export default function AppRoot() {
  const [token, setToken] = useState(() => getSessionToken());
  const [intent, setIntent] = useState("dashboard"); // "dashboard" | "quickadd"

  useEffect(() => {
    onUnauthorized(() => setToken(null));
  }, []);

  // Auto-logout after IDLE_TIMEOUT_MS of no taps/clicks/keys/scrolls. Also
  // checks immediately when the tab regains focus, since a backgrounded
  // mobile tab can have its timers paused while the screen was locked.
  useEffect(() => {
    if (!token) return;
    noteActivity();
    const markActive = noteActivity;
    const events = ["click", "touchstart", "keydown", "scroll"];
    events.forEach(e => window.addEventListener(e, markActive, { passive: true }));
    const checkIdle = () => { if (Date.now() < sessionHeldUntil) return; if (Date.now() - lastActivity > IDLE_TIMEOUT_MS) logout(); };
    const interval = setInterval(checkIdle, 15000);
    const onVisibility = () => { if (document.visibilityState === "visible") checkIdle(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      events.forEach(e => window.removeEventListener(e, markActive));
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [token]);

  function handleLogin(newToken, userLabel, loginIntent = "dashboard") {
    setSessionToken(newToken);
    setToken(newToken);
    setIntent(loginIntent);
  }

  // Installed web apps can keep running old code after a deploy. Compare the
  // bundle this page loaded with the one the server serves now, and offer a
  // reload (never forced, so nothing half-typed is lost).
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const current = document.querySelector('script[type="module"][src*="/assets/index-"]')?.getAttribute("src");
    if (!current) return;
    async function check() {
      try {
        const html = await (await fetch("/", { cache: "no-store" })).text();
        const latest = html.match(/\/assets\/index-[A-Za-z0-9_-]+\.js/)?.[0];
        if (latest && latest !== current) setStale(true);
      } catch {}
    }
    const onVisible = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(check, 5 * 60 * 1000);
    check();
    return () => { document.removeEventListener("visibilitychange", onVisible); clearInterval(timer); };
  }, []);

  const content = !token ? <LoginGate onLogin={handleLogin} />
    : intent === "quickadd" ? <QuickAdd key={token} onDone={() => setIntent("dashboard")} />
    : <App key={token} />;
  return (
    <>
      {stale && (
        <div style={{position:"fixed",top:0,left:0,right:0,zIndex:1000,background:"#0f4c81",color:"#fff",padding:"10px 16px",display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,fontSize:13,fontFamily:"'DM Sans',sans-serif"}}>
          <span>Hay una version nueva de Bolsillo</span>
          <button onClick={()=>window.location.reload()} style={{background:"#fff",color:"#0f4c81",border:"none",borderRadius:8,padding:"6px 12px",fontWeight:700,fontSize:12,cursor:"pointer"}}>Actualizar</button>
        </div>
      )}
      {content}
    </>
  );
}
