import { sheetsFetch, getSheetGid, rowFromUpdatedRange, ensureSheetExists } from "../lib/sheetsClient.js";
import { requireAuth } from "../lib/session.js";
import { listCards, addCard, editCard, deleteCard, getCard } from "../lib/cardsStore.js";
import { listRules, addRule, editRule, deleteRule } from "../lib/rewardsStore.js";
import { listLines, addLine, editLine, deleteLine, reorderLines, listIncomes, setIncomes, getConfig, setConfig } from "../lib/budgetStore.js";
import { rebuildBudgetView, refreshBudgetView } from "../lib/budgetView.js";
import { getSettings, setSetting } from "../lib/settingsStore.js";
import { splitCategoryOwed } from "../lib/expenseCols.js";
import { listPagos, addPago, deletePago } from "../lib/pagosStore.js";

export const config = { api: { bodyParser: true } };

// Talks to the Sheet directly via the Sheets API v4, using a service account.
// Replaces the old Apps Script Web App proxy (removed for its "cold start"
// latency: idle deployments could take 20-30s+, sometimes over a minute, to
// respond to the first request). Every action name and JSON shape below is
// kept identical to the old backend so the front-end needs no changes.

// "Debito" es la cuenta conjunta: gastos que salen directo de la cuenta, sin ciclo.
const SHEET_NAMES = { credit: "Credit Card", debit: "Debito", recurring: "Recurrentes" };

// Sheets' date epoch is 1899-12-30; 25569 is the day count from there to the
// Unix epoch. UNFORMATTED_VALUE returns date cells as this kind of serial
// number rather than a string, so this is needed to get back to YYYY-MM-DD.
function serialToDateStr(serial) {
  const ms = Math.round((Number(serial) - 25569) * 86400 * 1000);
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth()+1).padStart(2,"0");
  const day = String(d.getUTCDate()).padStart(2,"0");
  return `${y}-${m}-${day}`;
}

// ---- shared helpers for any "expenses"-shaped tab (Credit Card) ----

async function readExpenses(sheetName) {
  const range = encodeURIComponent(`${sheetName}!A1:I`);
  const data = await sheetsFetch(`/values/${range}?valueRenderOption=UNFORMATTED_VALUE`);
  const rows = data.values || [];
  let headerRow = -1;
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0]||"").toLowerCase().indexOf("descripci") > -1) { headerRow = i; break; }
  }
  const expenses = [];
  if (headerRow >= 0) {
    for (let j = headerRow + 1; j < rows.length; j++) {
      const row = rows[j];
      if (!row || !row[0]) continue;
      const rawDate = row[2];
      const dateStr = typeof rawDate === "number" ? serialToDateStr(rawDate) : String(rawDate||"");
      const colD = String(row[3]??"");
      const colE = String(row[4]??"");
      const { category, owed } = splitCategoryOwed(colD, colE);
      expenses.push({
        id: String(j+1),
        desc: String(row[0]??""),
        amount: String(row[1]??"").replace(/[$,]/g,"").trim(),
        date: dateStr,
        category,
        owed: String(owed).replace(/[$,]/g,"").trim(),
        added: String(row[5]??"").trim().toUpperCase() === "SI",
        paid: String(row[6]??"").trim().toUpperCase() === "SI",
        registradoPor: String(row[8]??"").trim(),
      });
    }
  }
  return expenses;
}

// El "id" de un gasto es su número de fila, y borrar una fila corre hacia arriba todas las de abajo: una pantalla que
// no se ha recargado puede apuntar a otro gasto. Por eso, antes de tocar una fila se comprueba que sea la esperada
// (descripción, monto y fecha); si no lo es, se busca; y si no aparece, no se toca nada.
const rowCache = new Map();   // lectura de la pestaña compartida unos segundos (marcar muchos gastos de una vez)
const forgetRows = sheetName => rowCache.delete(sheetName);
function rowsForCheck(sheetName) {
  const hit = rowCache.get(sheetName);
  if (hit && Date.now() - hit.at < 3000) return hit.rows;
  const rows = readExpenses(sheetName).catch(err => { rowCache.delete(sheetName); throw err; });
  rowCache.set(sheetName, { at: Date.now(), rows });
  return rows;
}
async function locateRow(sheetName, id, expected) {
  const rowNum = parseInt(id, 10);
  if (!expected || expected.desc === undefined || expected.amount === undefined || !expected.date) return rowNum > 0 ? rowNum : null;
  const same = e => String(e.desc).trim() === String(expected.desc).trim()
    && Math.abs(Number(e.amount) - Number(expected.amount)) < 0.005 && String(e.date) === String(expected.date);
  const rows = await rowsForCheck(sheetName);
  if (rows.some(e => Number(e.id) === rowNum && same(e))) return rowNum;
  const matches = rows.filter(same).map(e => Number(e.id)).sort((a, b) => a - b);
  if (!matches.length) throw new Error("fila_cambiada");
  // Las filas solo se corren hacia arriba: la más cercana por encima de donde estaba.
  return [...matches].reverse().find(n => n <= rowNum) ?? matches[0];
}

// Mueve un gasto a otra pestaña (otra tarjeta o Débito): lo escribe en la nueva, lo comprueba y solo entonces lo borra
// de la vieja. `p` trae los datos ya editados y `p.prev` los que tenía, para encontrar la fila.
async function moveExpense(fromSheet, toSheet, p, toDebit) {
  forgetRows(fromSheet); forgetRows(toSheet);
  const rowNum = await locateRow(fromSheet, p.id, p.prev);
  if (!rowNum) throw new Error("fila_cambiada");
  const read = await sheetsFetch(`/values/${encodeURIComponent(`${fromSheet}!A${rowNum}:I${rowNum}`)}?valueRenderOption=UNFORMATTED_VALUE`);
  const old = read.values?.[0] || [];
  if (!old[0]) throw new Error("fila_cambiada");
  const flag = v => (String(v ?? "").trim().toUpperCase() === "SI" ? "SI" : "NO");
  const row = [p.desc, p.amount, p.date, p.category || "", p.owed || "", toDebit ? "SI" : flag(old[5]), flag(old[6]), String(old[7] ?? ""), String(old[8] ?? "")];
  const added = await appendRowTo(toSheet, row);
  const check = await sheetsFetch(`/values/${encodeURIComponent(`${toSheet}!A${added}:I${added}`)}`);
  if (String(check.values?.[0]?.[0] ?? "").trim() !== String(p.desc).trim()) throw new Error("no_se_pudo_mover");
  await removeRow(fromSheet, rowNum);
  forgetRows(fromSheet); forgetRows(toSheet);
  return { ok: true, id: added };
}

async function ensureExpenseHeader(sheetName) {
  const headerCheck = await sheetsFetch(`/values/${encodeURIComponent(`${sheetName}!A1:I1`)}`);
  const head = headerCheck.values?.[0] || [];
  const hasHeader = String(head[0]||"").toLowerCase().indexOf("descripci") > -1;
  if (!hasHeader) {
    await sheetsFetch(`/values/${encodeURIComponent(`${sheetName}!A1`)}?valueInputOption=USER_ENTERED`, {
      method: "PUT",
      body: JSON.stringify({ values: [["Descripción","Monto","Fecha","Categoría","Me deben","Ingresado","Me pagaron","Notas","Registró"]] }),
    });
  } else if (!head[8]) {
    // Older tabs have no heading for the "who registered it" column yet.
    await sheetsFetch(`/values/${encodeURIComponent(`${sheetName}!I1`)}?valueInputOption=USER_ENTERED`, { method: "PUT", body: JSON.stringify({ values: [["Registró"]] }) });
  }
}

async function appendRowTo(sheetName, values) {
  await ensureExpenseHeader(sheetName);
  const result = await sheetsFetch(`/values/${encodeURIComponent(`${sheetName}!A1:I1`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, {
    method: "POST",
    body: JSON.stringify({ values: [values] }),
  });
  forgetRows(sheetName);
  return rowFromUpdatedRange(result.updates?.updatedRange);
}

async function appendExpense(sheetName, p, me = "") {
  const who = String(p.registradoPor || me || "").trim().slice(0, 40);
  return { id: await appendRowTo(sheetName, [p.desc, p.amount, p.date, p.category||"", p.owed||"", "NO", "NO", "", who]) };
}

async function editExpense(sheetName, p) {
  const rowNum = await locateRow(sheetName, p.id, p.prev);
  if (!(rowNum > 0)) return;
  await sheetsFetch(`/values/${encodeURIComponent(`${sheetName}!A${rowNum}:E${rowNum}`)}?valueInputOption=USER_ENTERED`, {
    method: "PUT",
    body: JSON.stringify({ values: [[p.desc, p.amount, p.date, p.category||"", p.owed||""]] }),
  });
  forgetRows(sheetName);
}

async function updateExpenseStatus(sheetName, p) {
  const rowNum = await locateRow(sheetName, p.id, p);
  if (!(rowNum > 0)) return;
  if (p.owed !== undefined) {
    await sheetsFetch(`/values/${encodeURIComponent(`${sheetName}!E${rowNum}`)}?valueInputOption=USER_ENTERED`, {
      method: "PUT",
      body: JSON.stringify({ values: [[p.owed || ""]] }),
    });
  }
  await sheetsFetch(`/values/${encodeURIComponent(`${sheetName}!F${rowNum}:G${rowNum}`)}?valueInputOption=USER_ENTERED`, {
    method: "PUT",
    body: JSON.stringify({ values: [[p.added === "true" ? "SI" : "NO", p.paid === "true" ? "SI" : "NO"]] }),
  });
}

async function deleteRow(sheetName, p) {
  forgetRows(sheetName);   // antes de borrar siempre se lee de nuevo
  const rowNum = await locateRow(sheetName, p.id, p);
  if (!(rowNum > 0)) return;
  await removeRow(sheetName, rowNum);
}

async function removeRow(sheetName, rowNum) {
  const gid = await getSheetGid(sheetName);
  if (gid === undefined) throw new Error(`Sheet tab not found: ${sheetName}`);
  await sheetsFetch(`:batchUpdate`, {
    method: "POST",
    body: JSON.stringify({
      requests: [{ deleteDimension: { range: { sheetId: gid, dimension: "ROWS", startIndex: rowNum-1, endIndex: rowNum } } }],
    }),
  });
  forgetRows(sheetName);
}

// ---- Recurrentes (fixed row layout: name, amount, day; row 1 is always header) ----

async function readRecurring() {
  const range = encodeURIComponent(`${SHEET_NAMES.recurring}!A1:C`);
  const data = await sheetsFetch(`/values/${range}?valueRenderOption=UNFORMATTED_VALUE`);
  const rows = data.values || [];
  const items = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || !row[0]) continue;
    items.push({ id: String(r+1), name: String(row[0]??""), amount: String(row[1]??""), day: String(row[2]??"") });
  }
  return items;
}

async function appendRecurring(p) {
  const result = await sheetsFetch(`/values/${encodeURIComponent(`${SHEET_NAMES.recurring}!A1:C1`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, {
    method: "POST",
    body: JSON.stringify({ values: [[p.name, p.amount, p.day]] }),
  });
  return { id: rowFromUpdatedRange(result.updates?.updatedRange) };
}

async function editRecurring(p) {
  const rowNum = parseInt(p.id, 10);
  if (!(rowNum > 0)) return;
  await sheetsFetch(`/values/${encodeURIComponent(`${SHEET_NAMES.recurring}!A${rowNum}:C${rowNum}`)}?valueInputOption=USER_ENTERED`, {
    method: "PUT",
    body: JSON.stringify({ values: [[p.name, p.amount, p.day]] }),
  });
}

async function deleteRecurring(p) {
  const rowNum = parseInt(p.id, 10);
  if (!(rowNum > 0)) return;
  const gid = await getSheetGid(SHEET_NAMES.recurring);
  if (gid === undefined) throw new Error(`Sheet tab not found: ${SHEET_NAMES.recurring}`);
  await sheetsFetch(`:batchUpdate`, {
    method: "POST",
    body: JSON.stringify({
      requests: [{ deleteDimension: { range: { sheetId: gid, dimension: "ROWS", startIndex: rowNum-1, endIndex: rowNum } } }],
    }),
  });
}

// Keeps the "Vista Presupuesto" tab in Drive in line with the budget lines. The real
// change is already saved, so a slow or failed refresh never holds up or fails the request.
const refreshView = () => Promise.race([refreshBudgetView(), new Promise(r => setTimeout(r, 6000))]);

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") { res.status(200).end(); return; }
  const me = await requireAuth(req, res);
  if (!me) return;

  try {
    let action, body;
    if (req.method === "GET") {
      action = req.query.action || "read";
      body = {};
    } else {
      body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      action = body.action || "read";
    }

    let result = {};
    if (action === "read") result = { expenses: await readExpenses(SHEET_NAMES.credit) };
    else if (action === "append") result = await appendExpense(SHEET_NAMES.credit, body, me);
    else if (action === "edit") { await editExpense(SHEET_NAMES.credit, body); result = { ok:true }; }
    else if (action === "update") { await updateExpenseStatus(SHEET_NAMES.credit, body); result = { ok:true }; }
    else if (action === "delete") { await deleteRow(SHEET_NAMES.credit, body); result = { ok:true }; }

    else if (action === "debito-read") result = { expenses: (await getSheetGid(SHEET_NAMES.debit)) === undefined ? [] : await readExpenses(SHEET_NAMES.debit) };
    else if (action === "debito-append") { await ensureSheetExists(SHEET_NAMES.debit); result = await appendExpense(SHEET_NAMES.debit, body, me); }
    else if (action === "debito-edit") { await editExpense(SHEET_NAMES.debit, body); result = { ok:true }; }
    else if (action === "debito-update") { await updateExpenseStatus(SHEET_NAMES.debit, body); result = { ok:true }; }
    else if (action === "debito-delete") { await deleteRow(SHEET_NAMES.debit, body); result = { ok:true }; }

    else if (action === "recurring-read") result = { items: await readRecurring() };
    else if (action === "recurring-append") result = await appendRecurring(body);
    else if (action === "recurring-edit") { await editRecurring(body); result = { ok:true }; }
    else if (action === "recurring-delete") { await deleteRecurring(body); result = { ok:true }; }

    else if (action === "cards-list") result = { cards: await listCards() };
    else if (action === "cards-add") result = await addCard(body);
    else if (action === "cards-edit") { await editCard(body.id, body); result = { ok:true }; }
    else if (action === "cards-delete") { await deleteCard(body.id); result = { ok:true }; }

    else if (action === "card-read") {
      const card = await getCard(req.method === "GET" ? req.query.cardId : body.cardId);
      if (!card) return res.status(404).json({ error: "card_not_found" });
      result = { expenses: await readExpenses(card.sheetTab) };
    }
    else if (action === "card-append") {
      const card = await getCard(body.cardId);
      if (!card) return res.status(404).json({ error: "card_not_found" });
      result = await appendExpense(card.sheetTab, body, me);
    }
    else if (action === "card-edit") {
      const card = await getCard(body.cardId);
      if (!card) return res.status(404).json({ error: "card_not_found" });
      await editExpense(card.sheetTab, body); result = { ok:true };
    }
    else if (action === "card-update") {
      const card = await getCard(body.cardId);
      if (!card) return res.status(404).json({ error: "card_not_found" });
      await updateExpenseStatus(card.sheetTab, body); result = { ok:true };
    }
    else if (action === "expense-move") {
      const tabOf = async id => (id === "debit" ? SHEET_NAMES.debit : (await getCard(String(id || "")))?.sheetTab);
      const fromSheet = await tabOf(body.from), toSheet = await tabOf(body.to);
      if (!fromSheet || !toSheet || fromSheet === toSheet) return res.status(400).json({ error: "card_not_found" });
      await ensureSheetExists(toSheet);
      result = await moveExpense(fromSheet, toSheet, body, body.to === "debit");
    }
    else if (action === "card-delete") {
      const card = await getCard(body.cardId);
      if (!card) return res.status(404).json({ error: "card_not_found" });
      await deleteRow(card.sheetTab, body); result = { ok:true };
    }

    else if (action === "rules-list") result = { rules: await listRules() };
    else if (action === "rules-add") result = await addRule(body);
    else if (action === "rules-edit") { await editRule(body.id, body); result = { ok:true }; }
    else if (action === "rules-delete") { await deleteRule(body.id); result = { ok:true }; }

    else if (action === "pagos-list") result = { pagos: await listPagos() };
    else if (action === "pagos-add") {
      try { result = { ok:true, ...(await addPago(body, me)) }; }
      catch (err) {
        if (["id_invalido", "card_not_found", "fecha_invalida", "monto_invalido"].includes(err.message)) return res.status(400).json({ error: err.message });
        throw err;
      }
    }
    else if (action === "pagos-delete") { await deletePago(String(body.id || "")); result = { ok:true }; }
    else if (action === "settings-get") result = { settings: await getSettings() };
    else if (action === "settings-set") {
      const id = String(body.tarjetaPrincipal || "");
      if (!(await getCard(id))) return res.status(400).json({ error: "card_not_found" });
      await setSetting("tarjetaPrincipal", id);
      result = { ok: true };
    }
    else if (action === "budget-list") result = { lines: await listLines(), config: await getConfig(), ingresos: await listIncomes() };
    else if (action === "budget-add") { result = await addLine(body); await refreshView(); }
    else if (action === "budget-edit") { const r = await editLine(body.id, body); if (r?.structural) await refreshView(); result = { ok:true }; }
    else if (action === "budget-delete") { await deleteLine(body.id); await refreshView(); result = { ok:true }; }
    else if (action === "budget-reorder") { await reorderLines(body.items); await refreshView(); result = { ok:true }; }
    else if (action === "budget-ingresos") {
      // Incomes per person plus how many months of essentials the emergency fund should cover; rebuilds the Drive view.
      if (body.fondoMeses !== undefined) {   // check before writing anything
        const n = Number(body.fondoMeses);
        if (!Number.isInteger(n) || n < 1 || n > 36) throw new Error("config_invalida");
      }
      const ingresos = await setIncomes(body.ingresos);
      if (body.fondoMeses !== undefined) await setConfig({ fondoMeses: body.fondoMeses });
      await refreshView();
      result = { ok:true, ingresos, config: await getConfig() };
    }
    else if (action === "budget-view") result = { ok:true, ...(await rebuildBudgetView()) };
    else if (action === "budget-config") { await setConfig(body); result = { ok:true, config: await getConfig() }; }

    res.status(200).json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
