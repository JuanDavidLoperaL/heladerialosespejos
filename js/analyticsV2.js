import { app, db } from "./firebase.js";
import {
    collection, doc, getDoc, getDocs, query, where, orderBy, limit, documentId
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-functions.js";
import { todayString, GASTO_CATEGORIAS } from "./utils.js";
import { escapeHtml } from "./safeHtml.js";

// ══════════════════════════════════════════════════════════════════════════════
// Analíticas V2 (solo admin). Tres fuentes, cada una para lo que mejor sabe:
//
//   · Reporte financiero (financialReporting/{YYYY-MM}.dias): el DINERO oficial — ventas en
//     efectivo y transferencia por punto, gastos por categoría y facturado a la DIAN.
//   · POS del punto principal: posDaily/{fecha}, un resumen por día (por hora, forma de pago,
//     producto y colaboradora).
//   · Domicilios entregados: domicilioDaily/{fecha}, el mismo resumen por día.
//
// Nunca se leen pedidos uno por uno: un mes son ~30 documentos por fuente. Los resúmenes los
// mantienen las Cloud Functions (repo de functions, summaries/) de forma exacta, y se verifican
// cada noche contra los pedidos. Si a un día le falta su resumen (días viejos, o de antes de
// esta versión), se le pide al servidor que lo arme (rebuildDailySummaries, solo admin).
//
// Antes de que existiera el POS, del punto principal solo hay totales del Reporte financiero.
// ══════════════════════════════════════════════════════════════════════════════

const root = document.querySelector(".av2");
const $ = id => document.getElementById(id);

// ── Fechas (texto YYYY-MM-DD, cálculos en UTC para no depender del huso del equipo) ──
const toDate = s => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const toStr  = d => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = toDate(s); d.setUTCDate(d.getUTCDate() + n); return toStr(d); };
const weekday = s => toDate(s).getUTCDay(); // 0 = domingo
const lastOfMonth = ym => { const [y, m] = ym.split("-").map(Number); return toStr(new Date(Date.UTC(y, m, 0))); };
const dayCount = (from, to) => Math.round((toDate(to) - toDate(from)) / 86400000) + 1;
function datesBetween(from, to) {
    const out = [];
    for (let s = from; s <= to; s = addDays(s, 1)) out.push(s);
    return out;
}
function monthsBetween(from, to) {
    const out = [];
    let ym = from.slice(0, 7);
    while (ym <= to.slice(0, 7)) {
        out.push(ym);
        ym = addDays(lastOfMonth(ym), 1).slice(0, 7);
    }
    return out;
}

const W_SHORT = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const MESES_LARGO = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
    "septiembre", "octubre", "noviembre", "diciembre"];
const dayLabel = s => `${W_SHORT[weekday(s)]} ${Number(s.slice(8))} ${MESES[Number(s.slice(5, 7)) - 1]}`;

// ── Festivos de Colombia (Ley Emiliani + Semana Santa). Cuentan como domingo. ──
function easter(y) {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return toStr(new Date(Date.UTC(y, month - 1, day)));
}
const nextMonday = s => addDays(s, (8 - weekday(s)) % 7);
const holidayCache = new Map();
function holidays(y) {
    if (holidayCache.has(y)) return holidayCache.get(y);
    const set = new Set(["01-01", "05-01", "07-20", "08-07", "12-08", "12-25"].map(md => `${y}-${md}`));
    ["01-06", "03-19", "06-29", "08-15", "10-12", "11-01", "11-11"]
        .forEach(md => set.add(nextMonday(`${y}-${md}`)));
    const e = easter(y);
    [-3, -2, 43, 64, 71].forEach(n => set.add(addDays(e, n)));
    holidayCache.set(y, set);
    return set;
}
const isHoliday = s => holidays(Number(s.slice(0, 4))).has(s);
const dayKind = s => (isHoliday(s) ? 0 : weekday(s)); // festivo = domingo

// ── Formato ──────────────────────────────────────────────────────────────────
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const fmt = n => "$" + Math.round(n).toLocaleString("es-CO");
function short(n) {
    const a = Math.abs(n);
    if (a >= 1e6) return (n < 0 ? "-" : "") + "$" + (a / 1e6).toFixed(1).replace(".", ",") + " M";
    if (a >= 1e4) return (n < 0 ? "-" : "") + "$" + Math.round(a / 1000) + "k";
    return fmt(n);
}
const pct = (part, whole, digits = 1) =>
    whole > 0 ? (part / whole * 100).toFixed(digits).replace(".", ",") + "%" : "—";
const normName = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/\s+/g, " ").trim();
const mix = (a, b, t) => Math.round(a + (b - a) * t);
function hourLabel(h) {
    if (h === 0) return "12am";
    if (h === 12) return "12m";
    return h > 12 ? `${h - 12}pm` : `${h}am`;
}

// ══════════════════════════════════════════════════════════════════════════════
// Lectura de datos (con caché por carga de la página; "hoy" nunca se cachea)
// ══════════════════════════════════════════════════════════════════════════════

const TODAY = todayString();

// Reporte financiero: un documento por mes con todos los días de ambos puntos.
const frMonthCache = new Map();
function fetchFRMonth(ym) {
    if (!frMonthCache.has(ym)) {
        frMonthCache.set(ym, getDoc(doc(db, "financialReporting", ym))
            .then(snap => Object.values(snap.exists() ? (snap.data().dias || {}) : {}))
            .catch(err => { frMonthCache.delete(ym); throw err; }));
    }
    return frMonthCache.get(ym);
}
async function fetchFR(from, to) {
    const months = await Promise.all(monthsBetween(from, to).map(fetchFRMonth));
    return months.flat().filter(r => r && r.fecha >= from && r.fecha <= to);
}
// Ventas del Reporte financiero por fecha y punto: { fecha: { principal: {cash, tr}, domicilio: {...} } }
function frSalesByDate(entries) {
    const out = {};
    entries.forEach(r => {
        if (r.punto !== "principal" && r.punto !== "domicilio") return;
        const day = out[r.fecha] ??= { principal: { cash: 0, tr: 0 }, domicilio: { cash: 0, tr: 0 } };
        day[r.punto].cash += num(r.ventasEfectivo);
        day[r.punto].tr   += num(r.ventasTransferencia);
    });
    return out;
}

// ── Resúmenes por día (posDaily, domicilioDaily) ─────────────────────────────
// Formato actual de cada resumen (debe coincidir con summaries/specs.ts del repo de functions).
const SUMMARIES = {
    pos:       { col: "posDaily",       version: 2 },
    domicilio: { col: "domicilioDaily", version: 1 },
};
const rebuildFn = httpsCallable(getFunctions(app, "us-central1"), "rebuildDailySummaries");

async function readSummaries(kind, from, to) {
    const q = query(collection(db, SUMMARIES[kind].col),
        where(documentId(), ">=", from), where(documentId(), "<=", to));
    const snap = await getDocs(q);
    const out = {};
    snap.forEach(d => { out[d.id] = d.data(); });
    return out;
}

// Trae los resúmenes del rango. Los días que no tienen resumen (o lo tienen en un formato
// viejo) se le piden al servidor, que los arma desde los pedidos, y se vuelven a leer.
// Del POS solo se piden desde su primer día (antes no existía).
const summaryCache = new Map();
function fetchSummaries(kind, from, to) {
    const key = `${kind}_${from}_${to}`;
    if (!summaryCache.has(key)) {
        summaryCache.set(key, (async () => {
            let days = await readSummaries(kind, from, to);
            const first = kind === "pos" ? await fetchPosFirstDate() : "";
            if (kind === "pos" && !first) return days;
            const missing = datesBetween(from, to > TODAY ? TODAY : to).filter(d =>
                d >= first && days[d]?.v !== SUMMARIES[kind].version);
            if (missing.length) {
                setStatus(`Preparando el resumen de ${missing.length} ${missing.length === 1 ? "día" : "días"} (solo la primera vez)…`);
                for (let i = 0; i < missing.length; i += 31) {
                    await rebuildFn({ kind, dates: missing.slice(i, i + 31) });
                }
                days = await readSummaries(kind, from, to);
            }
            return days;
        })().catch(err => { summaryCache.delete(key); throw err; }));
    }
    return summaryCache.get(key);
}
const fetchPosDaily = (from, to) => fetchSummaries("pos", from, to);
const fetchDomDaily = (from, to) => fetchSummaries("domicilio", from, to);

// Primer día con datos del POS (para avisar que antes no hay detalle del principal).
let posFirstDatePromise = null;
function fetchPosFirstDate() {
    if (!posFirstDatePromise) {
        posFirstDatePromise = getDocs(query(collection(db, "posDaily"), orderBy(documentId()), limit(1)))
            .then(snap => (snap.empty ? null : snap.docs[0].id))
            .catch(err => { posFirstDatePromise = null; throw err; });
    }
    return posFirstDatePromise;
}

// Catálogo activo (para "menos vendidos" y "sin ventas"). Las adiciones no cuentan.
let catalogPromise = null;
function fetchCatalog() {
    if (!catalogPromise) {
        catalogPromise = getDoc(doc(db, "productCategories", "categories")).then(snap => {
            const products = [];
            (snap.exists() ? snap.data().products || [] : []).forEach(cat => {
                if (cat.active === false || normName(cat.title) === "adiciones") return;
                (cat.items || []).forEach(item => {
                    if (item.active === false || !item.name) return;
                    products.push({ name: String(item.name).trim(), categoria: cat.title });
                });
            });
            return products;
        }).catch(err => { catalogPromise = null; throw err; });
    }
    return catalogPromise;
}

// ══════════════════════════════════════════════════════════════════════════════
// Detalle (pedidos y horas) por punto, respetando el método de pago
// ══════════════════════════════════════════════════════════════════════════════

// Pedidos, valor y horas de un resumen del día, según la forma de pago elegida. Con filtro,
// una comanda mixta cuenta en las dos formas de pago, cada una con su parte del dinero.
function detailOfDay(d, method) {
    const field = method === "Efectivo" ? "cash" : method === "Transferencia" ? "transfer" : "total";
    const orders = method === "Efectivo" ? num(d.cashOrders)
        : method === "Transferencia" ? num(d.transferOrders) : num(d.orders);
    const hours = {};
    Object.entries(d.byHour || {}).forEach(([k, v]) => {
        const n = num(v[field]);
        if (n) hours[Number(k.slice(1))] = n;
    });
    return { orders, total: num(d[field]), hours };
}

// Devuelve, por punto, { fecha: { orders, total, hours: { h: total } } }.
async function loadDetail(from, to, punto, method) {
    const [pos, dom] = await Promise.all([
        punto !== "domicilio" ? fetchPosDaily(from, to) : {},
        punto !== "principal" ? fetchDomDaily(from, to) : {},
    ]);
    const out = { principal: {}, domicilio: {} };
    Object.entries(pos).forEach(([date, d]) => { out.principal[date] = detailOfDay(d, method); });
    Object.entries(dom).forEach(([date, d]) => { out.domicilio[date] = detailOfDay(d, method); });
    return out;
}

// Suma un campo del detalle de ambos puntos (opcionalmente solo hasta una fecha).
const sumDetail = (detail, key, until = "9999") => ["principal", "domicilio"].reduce((s, p) =>
    s + Object.entries(detail[p]).reduce((a, [date, d]) => (date <= until ? a + d[key] : a), 0), 0);

// ══════════════════════════════════════════════════════════════════════════════
// Estado y filtros
// ══════════════════════════════════════════════════════════════════════════════

const state = {
    tab: "ventas",
    from: TODAY.slice(0, 8) + "01",
    to: TODAY,
    range: "mes",
    punto: "all",
    method: "",
    compare: "prev",
    metric: "qty",
};

function rangeDates(name) {
    if (name === "hoy") return [TODAY, TODAY];
    if (name === "semana") return [addDays(TODAY, -((weekday(TODAY) + 6) % 7)), TODAY];
    if (name === "mes") return [TODAY.slice(0, 8) + "01", TODAY];
    const prevLast = addDays(TODAY.slice(0, 8) + "01", -1);
    return [prevLast.slice(0, 8) + "01", prevLast];
}

// Periodo para comparar. Si el rango empieza el día 1, se compara con los mismos días del mes
// anterior (1–4 dic contra 1–4 nov; mes completo contra mes completo).
function compareRange(from, to, mode) {
    if (mode === "none") return null;
    if (mode === "year") {
        const back = s => {
            const y = Number(s.slice(0, 4)) - 1;
            const ym = `${y}-${s.slice(5, 7)}`;
            const last = lastOfMonth(ym);
            const cand = `${ym}-${s.slice(8)}`;
            return cand > last ? last : cand;
        };
        return { from: back(from), to: back(to), label: "vs el mismo periodo del año pasado" };
    }
    if (from.endsWith("-01")) {
        const prevFirst = addDays(from, -1).slice(0, 8) + "01";
        const prevLast = lastOfMonth(prevFirst.slice(0, 7));
        const fullMonth = to === lastOfMonth(to.slice(0, 7)) && from.slice(0, 7) === to.slice(0, 7);
        const end = addDays(prevFirst, dayCount(from, to) - 1);
        return { from: prevFirst, to: fullMonth || end > prevLast ? prevLast : end, label: "vs el periodo anterior" };
    }
    const n = dayCount(from, to);
    return { from: addDays(from, -n), to: addDays(from, -1), label: "vs el periodo anterior" };
}

function periodName(from, to) {
    if (from === to) return dayLabel(from);
    if (from.endsWith("-01") && from.slice(0, 7) === to.slice(0, 7)
        && (to === lastOfMonth(to.slice(0, 7)) || to === TODAY)) {
        return `${MESES_LARGO[Number(from.slice(5, 7)) - 1]} ${from.slice(0, 4)}`;
    }
    return `${dayLabel(from)} – ${dayLabel(to)}`;
}

function syncControls() {
    $("av2-from").value = state.from;
    $("av2-to").value = state.to;
    $("av2-from").max = TODAY;
    $("av2-to").max = TODAY;
    root.querySelectorAll("#av2-ranges button").forEach(b =>
        b.setAttribute("aria-pressed", String(b.dataset.range === state.range)));
    root.querySelectorAll("#av2-puntos button").forEach(b =>
        b.setAttribute("aria-pressed", String(b.dataset.punto === state.punto)));
    root.querySelectorAll("#av2-metric button").forEach(b =>
        b.setAttribute("aria-pressed", String(b.dataset.metric === state.metric)));
    root.querySelectorAll(".av2-tabs button").forEach(b =>
        b.setAttribute("aria-selected", String(b.dataset.tab === state.tab)));
    root.querySelectorAll(".av2-panel").forEach(p => { p.hidden = p.dataset.panel !== state.tab; });
    root.querySelectorAll(".av2-only-ventas").forEach(el => { el.hidden = state.tab !== "ventas"; });
}

root.querySelectorAll(".av2-tabs button").forEach(b => b.addEventListener("click", () => {
    state.tab = b.dataset.tab; render();
}));
root.querySelectorAll("#av2-ranges button").forEach(b => b.addEventListener("click", () => {
    state.range = b.dataset.range;
    [state.from, state.to] = rangeDates(state.range);
    render();
}));
root.querySelectorAll("#av2-puntos button").forEach(b => b.addEventListener("click", () => {
    state.punto = b.dataset.punto; render();
}));
root.querySelectorAll("#av2-metric button").forEach(b => b.addEventListener("click", () => {
    state.metric = b.dataset.metric; render();
}));
["av2-from", "av2-to"].forEach(id => $(id).addEventListener("change", () => {
    let from = $("av2-from").value || state.from;
    let to = $("av2-to").value || state.to;
    if (from > to) [from, to] = [to, from];
    state.from = from; state.to = to; state.range = null;
    render();
}));
$("av2-method").addEventListener("change", e => { state.method = e.target.value; render(); });
$("av2-compare").addEventListener("change", e => { state.compare = e.target.value; render(); });

// ══════════════════════════════════════════════════════════════════════════════
// Render
// ══════════════════════════════════════════════════════════════════════════════

let renderId = 0;

function setStatus(text) {
    const status = $("av2-status");
    status.classList.remove("error");
    status.textContent = text;
}

async function render() {
    syncControls();
    const id = ++renderId;
    const status = $("av2-status");
    setStatus("Cargando…");
    try {
        if (state.tab === "ventas") await renderVentas(id);
        else if (state.tab === "productos") await renderProductos(id);
        else await renderResumen(id);
        if (id === renderId) status.textContent = "";
    } catch (err) {
        console.error("Analíticas V2:", err);
        if (id !== renderId) return;
        status.classList.add("error");
        status.textContent = "No se pudieron cargar los datos. Revisa la conexión e intenta de nuevo.";
    }
}

async function renderPosNote() {
    const note = $("av2-pos-note");
    if (state.tab === "resumen" || state.punto === "domicilio") { note.hidden = true; return; }
    const first = await fetchPosFirstDate();
    if (first && state.from >= first) { note.hidden = true; return; }
    note.hidden = false;
    note.textContent = first
        ? `El POS del punto principal empezó el ${dayLabel(first)}. Antes de esa fecha, del principal solo están los totales del Reporte financiero (sin pedidos, horas, productos ni colaboradoras).`
        : "Todavía no hay datos del POS del punto principal: del principal solo están los totales del Reporte financiero.";
    return first;
}

// ── Ventas ───────────────────────────────────────────────────────────────────
async function renderVentas(id) {
    const { from, to, punto, method } = state;
    const [fr, detail, posFirst] = await Promise.all([
        fetchFR(from, to),
        loadDetail(from, to, punto, method),
        fetchPosFirstDate(),
        renderPosNote(),
    ]);
    if (id !== renderId) return;
    // El día de hoy casi nunca tiene Reporte financiero (se llena al cierre): para comparar
    // parejo, el periodo se corta en el último día que sí tiene reporte.
    const lastFr = fr.reduce((m, r) => (r.fecha > m ? r.fecha : m), "");
    const cmpTo = lastFr && lastFr < to ? lastFr : to;
    const cmp = compareRange(from, cmpTo, state.compare);
    const [cmpFr, cmpDetail] = cmp
        ? await Promise.all([fetchFR(cmp.from, cmp.to), loadDetail(cmp.from, cmp.to, punto, method)])
        : [null, null];
    if (id !== renderId) return;

    const usePri = punto !== "domicilio", useDom = punto !== "principal";
    const money = (side, m) => (method === "Efectivo" ? side.cash : method === "Transferencia" ? side.tr : side.cash + side.tr);
    const moneyOf = (day) => (usePri ? money(day.principal) : 0) + (useDom ? money(day.domicilio) : 0);
    const sales = frSalesByDate(fr);
    const totalsOf = salesMap => Object.values(salesMap).reduce((acc, d) => {
        ["principal", "domicilio"].forEach(p => {
            if ((p === "principal" && !usePri) || (p === "domicilio" && !useDom)) return;
            acc.cash += d[p].cash; acc.tr += d[p].tr;
        });
        acc.money += moneyOf(d);
        return acc;
    }, { cash: 0, tr: 0, money: 0 });

    const t = totalsOf(sales);
    const orders = sumDetail(detail, "orders");
    const detailTotal = sumDetail(detail, "total");
    const ticket = orders ? detailTotal / orders : 0;
    // Para la comparación, pedidos y ticket se cuentan hasta el mismo día de corte.
    const cmpOrders = sumDetail(detail, "orders", cmpTo);
    const cmpTicket = cmpOrders ? sumDetail(detail, "total", cmpTo) / cmpOrders : 0;

    let c = null;
    if (cmp) {
        const ct = totalsOf(frSalesByDate(cmpFr));
        // Pedidos y ticket solo se comparan si el periodo anterior también tenía POS.
        const cmpHasPos = !usePri || (posFirst && cmp.from >= posFirst);
        const cOrders = sumDetail(cmpDetail, "orders");
        c = {
            money: ct.money, cash: ct.cash, tr: ct.tr,
            orders: cmpHasPos ? cOrders : 0,
            ticket: cmpHasPos && cOrders ? sumDetail(cmpDetail, "total") / cOrders : 0,
        };
    }
    const delta = (now, before) => {
        if (!c || !before) return "";
        const d = (now - before) / before * 100;
        const cls = d >= 0 ? "av2-up" : "av2-down";
        return `<strong class="${cls}">${d >= 0 ? "▲" : "▼"} ${Math.abs(d).toFixed(1).replace(".", ",")}%</strong> `;
    };
    const nDays = dayCount(from, to > TODAY ? TODAY : to);
    const ordersLabel = punto === "domicilio" ? "Pedidos" : punto === "principal" ? "Comandas" : "Comandas + pedidos";
    const kpis = [
        { key: "ventas", label: "Ventas totales" + (method ? ` (${method.toLowerCase()})` : ""), value: short(t.money), exact: fmt(t.money), d: delta(t.money, c?.money), sub: cmp ? cmp.label : "" },
        { key: "pedidos", label: ordersLabel, value: orders.toLocaleString("es-CO"), exact: String(orders), d: delta(cmpOrders, c?.orders), sub: `en ${nDays} ${nDays === 1 ? "día" : "días"}` },
        { key: "ticket", label: "Ticket promedio", value: orders ? fmt(ticket) : "—", exact: orders ? fmt(ticket) : "—", d: delta(cmpTicket, c?.ticket), sub: "por pedido" },
        { key: "efectivo", label: "Efectivo", value: short(t.cash), exact: fmt(t.cash), d: delta(t.cash, c?.cash), sub: `${pct(t.cash, t.cash + t.tr, 0)} de las ventas` },
        { key: "transferencia", label: "Transferencia", value: short(t.tr), exact: fmt(t.tr), d: delta(t.tr, c?.tr), sub: `${pct(t.tr, t.cash + t.tr, 0)} de las ventas` },
    ];
    // El valor exacto sale al pasar el cursor (las tarjetas muestran cifras cortas).
    $("av2-kpis").innerHTML = kpis.map(k => `
        <div class="av2-kpi" data-kpi="${k.key}">
            <h3>${escapeHtml(k.label)}</h3>
            <p title="${escapeHtml(k.exact)}">${escapeHtml(k.value)}</p>
            <span>${k.d}${escapeHtml(k.sub)}</span>
        </div>`).join("");

    renderDayBars(sales, money, usePri, useDom);
    renderSplit(sales, detail, money, usePri, useDom);
    renderHeat(detail, usePri, useDom);
    renderWeekdays(sales, moneyOf);
    renderCalendar(sales, moneyOf);
}

// Escala "redonda" para el eje Y: paso de 1, 2, 2,5 o 5 × 10^n, con hasta
// `divisions` divisiones y el tope justo encima del día más alto.
function niceScale(top, divisions) {
    const pow = Math.pow(10, Math.floor(Math.log10(top / divisions)));
    const step = [1, 2, 2.5, 5, 10].map(m => m * pow).find(s => Math.ceil(top / s) <= divisions) ?? 10 * pow;
    return { max: Math.ceil(top / step) * step, step };
}
function axisMoney(v) {
    if (v === 0) return "$0";
    if (v >= 1e6) return "$" + (v / 1e6).toLocaleString("es-CO", { maximumFractionDigits: 2 }) + " M";
    if (v >= 1e3) return "$" + (v / 1e3).toLocaleString("es-CO", { maximumFractionDigits: 1 }) + "k";
    return fmt(v);
}

// ── Recuadro con los valores de una columna (mouse o toque en el celular) ──
let dayBuckets = [];
function hideTip() {
    $("av2-tip").hidden = true;
    root.querySelectorAll("#av2-bars > div.on").forEach(el => el.classList.remove("on"));
}
function showTip(col) {
    const b = dayBuckets[Number(col.dataset.i)];
    if (!b) return;
    const tip = $("av2-tip");
    const label = state.method ? ` (${state.method.toLowerCase()})` : "";
    const row = (color, name, v) => `<div><span><i style="background:${color}"></i>${name}</span><span>${fmt(v)}</span></div>`;
    tip.innerHTML = `<strong>${escapeHtml(b.title)}${label}</strong>` + (b.has
        ? (b.usePri ? row("#F27127", "Punto principal", b.pri) : "")
          + (b.useDom ? row("#194073", "Domicilio", b.dom) : "")
          + (b.usePri && b.useDom ? `<div class="tot"><span>Total</span><span>${fmt(b.pri + b.dom)}</span></div>` : "")
        : `<div class="none">Sin Reporte financiero todavía</div>`);
    root.querySelectorAll("#av2-bars > div.on").forEach(el => el.classList.remove("on"));
    col.classList.add("on");
    tip.hidden = false;
    // Encima de la columna, sin salirse de la gráfica. Si no cabe arriba
    // (columna muy alta), al lado de la columna para no tapar las barras.
    const plot = $("av2-plot");
    const stackTop = col.offsetTop + col.offsetHeight - (col.firstElementChild.offsetHeight + col.lastElementChild.offsetHeight);
    const w = tip.offsetWidth, h = tip.offsetHeight, gap = 8;
    const center = col.offsetLeft + col.offsetWidth / 2;
    let left, top;
    if (stackTop >= h + gap) {
        left = Math.min(Math.max(center - w / 2, 0), plot.clientWidth - w);
        top = stackTop - h - gap;
    } else {
        const right = col.offsetLeft + col.offsetWidth + gap;
        left = right + w <= plot.clientWidth ? right : Math.max(col.offsetLeft - gap - w, 0);
        top = 0;
    }
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
}
$("av2-bars").addEventListener("mouseover", e => { const col = e.target.closest("#av2-bars > div"); if (col) showTip(col); });
$("av2-bars").addEventListener("mouseleave", hideTip);
$("av2-bars").addEventListener("click", e => {
    const col = e.target.closest("#av2-bars > div");
    if (!col) return hideTip();
    if (col.classList.contains("on") && !$("av2-tip").hidden && e.pointerType !== "mouse") hideTip(); else showTip(col);
});
// En el celular, tocar fuera de la gráfica cierra el recuadro (en `root`, que
// se va con la página al cambiar de sección).
root.addEventListener("click", e => { if (!$("av2-tip").hidden && !e.target.closest("#av2-bars")) hideTip(); });

function renderDayBars(sales, money, usePri, useDom) {
    const { from, to } = state;
    const end = to > TODAY ? TODAY : to;
    const byMonth = dayCount(from, end) > 62;
    const buckets = [];
    if (byMonth) {
        monthsBetween(from, end).forEach(ym => {
            const b = { key: ym, pri: 0, dom: 0, label: MESES[Number(ym.slice(5)) - 1], hol: false, has: true,
                title: `${MESES_LARGO[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}` };
            datesBetween(from, end).filter(d => d.startsWith(ym)).forEach(d => {
                const s = sales[d]; if (!s) return;
                b.pri += usePri ? money(s.principal) : 0;
                b.dom += useDom ? money(s.domicilio) : 0;
            });
            buckets.push(b);
        });
    } else {
        datesBetween(from, end).forEach(d => {
            const s = sales[d];
            buckets.push({ key: d, label: String(Number(d.slice(8))), hol: dayKind(d) === 0, title: dayLabel(d), has: !!s,
                pri: s && usePri ? money(s.principal) : 0, dom: s && useDom ? money(s.domicilio) : 0 });
        });
    }
    const top = Math.max(0, ...buckets.map(b => b.pri + b.dom));
    $("av2-days-title").textContent = byMonth ? "Ventas por mes" : "Ventas por día";
    hideTip();
    if (!top) {
        $("av2-bars").innerHTML = `<p class="av2-empty" style="flex:1;align-self:center">Sin ventas en el Reporte financiero para este período.</p>`;
        $("av2-yaxis").innerHTML = $("av2-grid").innerHTML = "";
        $("av2-bar-labels").innerHTML = "";
        $("av2-days-foot").textContent = "";
        return;
    }
    // Eje Y: tope "redondo" y hasta 5 divisiones (ej. $0 · $2,5 M · … · $12,5 M).
    const { max, step } = niceScale(top, 5);
    const ticks = []; for (let v = 0; v <= max + step / 2; v += step) ticks.push(v);
    $("av2-yaxis").innerHTML = ticks.map(v => `<span style="bottom:${(v / max * 100).toFixed(2)}%">${axisMoney(v)}</span>`).join("");
    $("av2-grid").innerHTML = ticks.slice(1).map(v => `<span style="bottom:${(v / max * 100).toFixed(2)}%"></span>`).join("");
    dayBuckets = buckets.map(b => ({ ...b, usePri, useDom }));
    $("av2-bars").innerHTML = buckets.map((b, i) => `<div data-i="${i}" aria-label="${escapeHtml(`${b.title}: ${fmt(b.pri + b.dom)}`)}">
            <div class="dom" style="height:${(b.dom / max * 100).toFixed(2)}%"></div>
            <div class="pri" style="height:${(b.pri / max * 100).toFixed(2)}%"></div>
        </div>`).join("");
    // Con muchos días o pantalla angosta, solo se rotulan algunos para que no
    // se encimen (cada rótulo necesita unos 16 px).
    const colWidth = $("av2-plot").clientWidth / buckets.length;
    const every = Math.max(buckets.length > 45 ? 3 : buckets.length > 31 ? 2 : 1, colWidth ? Math.ceil(16 / colWidth) : 1);
    $("av2-bar-labels").innerHTML = buckets.map((b, i) =>
        `<span class="${b.hol ? "hol" : ""}">${i % every === 0 ? escapeHtml(b.label) : ""}</span>`).join("");
    const best = buckets.reduce((a, b) => (b.pri + b.dom > a.pri + a.dom ? b : a));
    $("av2-days-foot").innerHTML = (byMonth ? "" : "En negrilla: domingos y festivos. ")
        + `Mejor ${byMonth ? "mes" : "día"}: <strong>${escapeHtml(best.title)} (${fmt(best.pri + best.dom)})</strong>.`;
}

function renderSplit(sales, detail, money, usePri, useDom) {
    const sum = p => Object.values(sales).reduce((acc, d) => {
        acc.cash += d[p].cash; acc.tr += d[p].tr; acc.money += money(d[p]); return acc;
    }, { cash: 0, tr: 0, money: 0 });
    const pri = sum("principal"), dom = sum("domicilio");
    const whole = (usePri ? pri.money : 0) + (useDom ? dom.money : 0);
    const items = [];
    const count = p => Object.values(detail[p]).reduce((s, d) => s + d.orders, 0);
    if (usePri) items.push({ name: "Punto principal", t: pri, n: count("principal"), word: "comandas" });
    if (useDom) items.push({ name: "Domicilio", t: dom, n: count("domicilio"), word: "pedidos" });
    $("av2-split").innerHTML = items.map(i => {
        const cashPct = i.t.cash + i.t.tr > 0 ? i.t.cash / (i.t.cash + i.t.tr) * 100 : 0;
        return `<div class="av2-split-item">
            <div class="top"><span>${i.name}</span><span title="${fmt(i.t.money)}">${short(i.t.money)}</span></div>
            <span class="av2-muted" data-orders="${i.n}">${pct(i.t.money, whole, 0)} del total · ${i.n.toLocaleString("es-CO")} ${i.word}</span>
            <div class="bar"><div class="cash" style="width:${cashPct.toFixed(1)}%"></div><div class="tr"></div></div>
            <div class="pay"><span style="color:#2e7d32">Efectivo ${short(i.t.cash)}</span><span style="color:#1565c0">Transferencia ${short(i.t.tr)}</span></div>
        </div>`;
    }).join("");
}

function renderHeat(detail, usePri, useDom) {
    // Suma por (tipo de día, hora) y cuántos días de cada tipo tuvieron ventas, para promediar.
    const sums = {}, daysWithData = {};
    const dates = new Set([...(usePri ? Object.keys(detail.principal) : []), ...(useDom ? Object.keys(detail.domicilio) : [])]);
    const hoursSeen = new Set();
    dates.forEach(date => {
        const k = dayKind(date);
        let any = false;
        [usePri && detail.principal[date], useDom && detail.domicilio[date]].forEach(d => {
            if (!d) return;
            Object.entries(d.hours).forEach(([h, v]) => {
                if (!v) return;
                any = true;
                hoursSeen.add(Number(h));
                sums[`${k}_${h}`] = (sums[`${k}_${h}`] || 0) + v;
            });
        });
        if (any) daysWithData[k] = (daysWithData[k] || 0) + 1;
    });
    const heat = $("av2-heat");
    if (!hoursSeen.size) {
        heat.style.gridTemplateColumns = "1fr";
        heat.style.minWidth = "0";
        heat.innerHTML = `<p class="av2-empty">Sin pedidos con hora en este período${usePri ? " (el detalle del punto principal sale del POS)" : ""}.</p>`;
        $("av2-heat-foot").textContent = "";
        return;
    }
    const minH = Math.min(11, ...hoursSeen), maxH = Math.max(21, ...hoursSeen);
    const hours = []; for (let h = minH; h <= maxH; h++) hours.push(h);
    const order = [1, 2, 3, 4, 5, 6, 0];
    const avg = (k, h) => (daysWithData[k] ? (sums[`${k}_${h}`] || 0) / daysWithData[k] : 0);
    let maxCell = 0, peak = null;
    order.forEach(k => hours.forEach(h => {
        const v = avg(k, h);
        if (v > maxCell) { maxCell = v; peak = { k, h, v }; }
    }));
    heat.style.gridTemplateColumns = `48px repeat(${hours.length}, minmax(40px, 1fr))`;
    heat.style.minWidth = "";
    const cells = [`<span class="h"></span>`, ...hours.map(h => `<span class="h">${hourLabel(h)}</span>`)];
    order.forEach(k => {
        cells.push(`<span class="d">${W_SHORT[k]}</span>`);
        hours.forEach(h => {
            const v = avg(k, h), tt = maxCell ? v / maxCell : 0;
            const bg = v ? `rgb(${mix(253, 242, tt)},${mix(238, 113, tt)},${mix(228, 39, tt)})` : "#f7f7f7";
            const fg = tt > 0.55 ? "#fff" : "#7a3a00";
            const text = tt > 0.55 ? Math.round(v / 1000) + "k" : "";
            const title = `${k === 0 ? "Domingos y festivos" : W_SHORT[k]} ${h}:00 · promedio ${fmt(v)}`;
            cells.push(`<span title="${escapeHtml(title)}" style="background:${bg};color:${fg}">${text}</span>`);
        });
    });
    heat.innerHTML = cells.join("");
    const when = peak.k === 0 ? "domingos y festivos" : `los ${["", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados"][peak.k]}`;
    $("av2-heat-foot").innerHTML = `Venta promedio de cada hora según el día de la semana. Hora pico: <strong>${when} de ${hourLabel(peak.h)} a ${hourLabel((peak.h + 1) % 24)}</strong>. Sirve para decidir cuántas personas poner por turno.`;
}

function renderWeekdays(sales, moneyOf) {
    const sums = {}, counts = {};
    Object.entries(sales).forEach(([date, d]) => {
        const v = moneyOf(d);
        if (!v) return;
        const k = dayKind(date);
        sums[k] = (sums[k] || 0) + v;
        counts[k] = (counts[k] || 0) + 1;
    });
    const order = [1, 2, 3, 4, 5, 6, 0];
    const avgs = order.map(k => (counts[k] ? sums[k] / counts[k] : 0));
    const max = Math.max(0, ...avgs);
    if (!max) { $("av2-weekdays").innerHTML = `<p class="av2-empty">Sin ventas en este período.</p>`; return; }
    $("av2-weekdays").innerHTML = order.map((k, i) => `
        <div>
            <span class="n">${W_SHORT[k]}</span>
            <span class="track"><span style="width:${(avgs[i] / max * 100).toFixed(1)}%;background:${avgs[i] === max ? "#F27127" : "#194073"}"></span></span>
            <strong>${avgs[i] ? short(avgs[i]) : "—"}</strong>
        </div>`).join("");
}

function renderCalendar(sales, moneyOf) {
    const { from, to } = state;
    const end = to > TODAY ? TODAY : to;
    const cal = $("av2-cal");
    $("av2-cal-title").textContent = `Mapa de calor: días del período · ${periodName(from, to)}`;
    if (dayCount(from, end) > 62) {
        cal.innerHTML = `<p class="av2-empty" style="grid-column:1/-1">Elige un rango de hasta 2 meses para ver el calendario.</p>`;
        $("av2-cal-foot").textContent = "";
        return;
    }
    const dates = datesBetween(from, end);
    const vals = dates.map(d => (sales[d] ? moneyOf(sales[d]) : 0));
    const withSales = dates.map((d, i) => ({ d, v: vals[i] })).filter(x => x.v > 0);
    const hi = Math.max(0, ...vals);
    const lo = withSales.length ? Math.min(...withSales.map(x => x.v)) : 0;
    const best = withSales.reduce((a, b) => (!a || b.v > a.v ? b : a), null);
    const worst = withSales.reduce((a, b) => (!a || b.v < a.v ? b : a), null);
    const cells = W_SHORT.map(w => `<span class="wh">${w}</span>`);
    for (let i = 0; i < weekday(from); i++) cells.push("<span></span>");
    dates.forEach((d, i) => {
        const v = vals[i];
        const tt = v && hi > lo ? (v - lo) / (hi - lo) : v ? 1 : 0;
        const bg = v ? `rgb(${mix(232, 25, tt)},${mix(238, 64, tt)},${mix(247, 115, tt)})` : "#f7f7f7";
        const fg = v && tt > 0.5 ? "#fff" : "#194073";
        const tag = isHoliday(d) ? " · festivo" : "";
        cells.push(`<div class="c${best && d === best.d ? " best" : ""}" title="${escapeHtml(`${dayLabel(d)} · ${fmt(v)}`)}" style="background:${bg};color:${fg}">
            <span>${Number(d.slice(8))}${tag}</span><span class="v">${v ? short(v) : "—"}</span></div>`);
    });
    cal.innerHTML = cells.join("");
    $("av2-cal-foot").innerHTML = best
        ? `Cada día pintado según lo que se vendió. Más fuerte: <strong>${escapeHtml(dayLabel(best.d))} (${fmt(best.v)})</strong>. Más flojo: <strong>${escapeHtml(dayLabel(worst.d))} (${fmt(worst.v)})</strong>. Pasa el cursor por un día para ver el detalle.`
        : "Sin ventas en el Reporte financiero para este período.";
}

// ── Productos y equipo ───────────────────────────────────────────────────────
async function renderProductos(id) {
    const { from, to, punto } = state;
    const usePri = punto !== "domicilio", useDom = punto !== "principal";
    const [posDays, domDays, catalog, fr, posFirst] = await Promise.all([
        usePri ? fetchPosDaily(from, to) : {},
        useDom ? fetchDomDaily(from, to) : {},
        fetchCatalog(),
        usePri ? fetchFR(from, to) : [],
        fetchPosFirstDate(),
        renderPosNote(),
    ]);
    if (id !== renderId) return;

    // Productos: principal (POS) + domicilio, unidos por nombre.
    const catalogByKey = new Map(catalog.map(p => [normName(p.name), p]));
    const prods = new Map();
    const add = (name, side, qty, total) => {
        const key = normName(name);
        if (!key) return;
        const p = prods.get(key) ?? { name: catalogByKey.get(key)?.name ?? name, pq: 0, pt: 0, dq: 0, dt: 0 };
        if (side === "p") { p.pq += qty; p.pt += total; } else { p.dq += qty; p.dt += total; }
        prods.set(key, p);
    };
    Object.values(posDays).forEach(d => Object.values(d.byProduct || {}).forEach(v => add(v.name, "p", num(v.qty), num(v.total))));
    Object.values(domDays).forEach(d => Object.values(d.byProduct || {}).forEach(v => add(v.name, "d", num(v.qty), num(v.total))));

    const byQty = state.metric === "qty";
    const valOf = p => (byQty ? p.pq + p.dq : p.pt + p.dt);
    const ranking = [...prods.values()].filter(p => valOf(p) > 0).sort((a, b) => valOf(b) - valOf(a) || a.name.localeCompare(b.name));
    const top = ranking.slice(0, 10);
    const max = top.length ? valOf(top[0]) : 0;
    $("av2-top").innerHTML = top.length ? top.map((p, i) => {
        const wp = (byQty ? p.pq : p.pt) / max * 100, wd = (byQty ? p.dq : p.dt) / max * 100;
        const label = byQty ? `${valOf(p).toLocaleString("es-CO")} und` : short(valOf(p));
        const title = byQty ? `Principal ${p.pq} · Domicilio ${p.dq}` : `Principal ${fmt(p.pt)} · Domicilio ${fmt(p.dt)}`;
        return `<div class="av2-top-row" title="${escapeHtml(title)}" data-name="${escapeHtml(p.name)}" data-qty="${p.pq + p.dq}" data-total="${p.pt + p.dt}">
            <span class="r">${i + 1}</span>
            <strong class="name">${escapeHtml(p.name)}</strong>
            <span class="bar"><span class="p" style="width:${wp.toFixed(1)}%"></span><span class="d" style="width:${wd.toFixed(1)}%"></span></span>
            <strong class="val">${label}</strong>
        </div>`;
    }).join("") : `<p class="av2-empty">Sin productos vendidos en este período.</p>`;

    // Menos vendidos y sin ventas: solo productos activos del menú.
    const qtyOf = name => { const p = prods.get(normName(name)); return p ? p.pq + p.dq : 0; };
    if (!ranking.length) {
        $("av2-bottom").innerHTML = `<p class="av2-empty">Sin ventas en este período.</p>`;
        $("av2-none").innerHTML = "";
    } else {
        const sold = catalog.filter(p => qtyOf(p.name) > 0).sort((a, b) => qtyOf(a.name) - qtyOf(b.name) || a.name.localeCompare(b.name));
        $("av2-bottom").innerHTML = sold.slice(0, 5).map(p =>
            `<div class="av2-bottom-row"><span>${escapeHtml(p.name)}</span><strong>${qtyOf(p.name)} vendidos</strong></div>`).join("");
        const none = catalog.filter(p => qtyOf(p.name) === 0);
        $("av2-none").innerHTML = none.length
            ? none.map(p => `<span title="${escapeHtml(p.categoria)}">${escapeHtml(p.name)}</span>`).join("")
            : `<p class="av2-muted" style="margin:0">Todos los productos activos se vendieron al menos una vez. 🎉</p>`;
    }

    renderTeam(posDays, usePri);
    renderCuadre(posDays, fr, usePri, posFirst);
}

function renderTeam(posDays, usePri) {
    const leader = $("av2-leader"), body = $("av2-team");
    if (!usePri) {
        leader.innerHTML = "";
        body.innerHTML = `<tr><td colspan="6" class="av2-empty">El equipo solo aplica al punto principal.</td></tr>`;
        return;
    }
    // Por colaboradora: comandas, vendido y unidades de cada producto (del resumen del día).
    const team = new Map();
    Object.values(posDays).forEach(d => Object.entries(d.bySeller || {}).forEach(([k, v]) => {
        const m = team.get(k) ?? { name: v.name || "Sin nombre", total: 0, orders: 0, products: {} };
        m.total += num(v.total); m.orders += num(v.orders);
        if (v.name) m.name = v.name;
        Object.values(v.products || {}).forEach(p => {
            if (p.name) m.products[p.name] = (m.products[p.name] || 0) + num(p.qty);
        });
        team.set(k, m);
    }));
    const starOf = m => {
        const [best] = Object.entries(m.products).filter(([, q]) => q > 0).sort((a, b) => b[1] - a[1]);
        return best ? `${best[0]} (${best[1]})` : "—";
    };
    const rows = [...team.values()].filter(m => m.orders > 0).sort((a, b) => b.total - a.total);
    if (!rows.length) {
        leader.innerHTML = "";
        body.innerHTML = `<tr><td colspan="6" class="av2-empty">Sin comandas del POS en este período.</td></tr>`;
        return;
    }
    const [first, second] = rows;
    const period = periodName(state.from, state.to);
    leader.innerHTML = `<div class="av2-leader">
        <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#F27127" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/></svg>
        <div>
            <span class="k">Mejor vendedora · ${escapeHtml(period)}</span>
            <strong>${escapeHtml(first.name)} · ${short(first.total)}</strong>
            <span class="s">${first.orders} comandas · ticket promedio ${fmt(first.total / first.orders)}${second ? ` · le saca ${short(first.total - second.total)} a ${escapeHtml(second.name)}` : ""}</span>
        </div>
    </div>`;
    body.innerHTML = rows.map((m, i) => `<tr>
        <td style="color:#999;font-weight:bold">${i + 1}</td>
        <td class="av2-left" style="font-weight:bold">${escapeHtml(m.name)}</td>
        <td>${m.orders.toLocaleString("es-CO")}</td>
        <td style="font-weight:bold;color:#194073">${fmt(m.total)}</td>
        <td>${fmt(m.total / m.orders)}</td>
        <td class="av2-left" style="color:#555">${escapeHtml(starOf(m))}</td>
    </tr>`).join("");
}

function renderCuadre(posDays, fr, usePri, posFirst) {
    const body = $("av2-cuadre");
    if (!usePri) {
        body.innerHTML = `<tr><td colspan="4" class="av2-empty">El cuadre solo aplica al punto principal.</td></tr>`;
        return;
    }
    const rep = {};
    fr.filter(r => r.punto === "principal").forEach(r => {
        rep[r.fecha] = (rep[r.fecha] || 0) + num(r.ventasEfectivo) + num(r.ventasTransferencia);
    });
    const dates = [...new Set([...Object.keys(posDays), ...Object.keys(rep)])]
        // Antes de que existiera el POS no hay nada que cuadrar.
        .filter(d => d >= state.from && d <= state.to && (posDays[d] || (posFirst && d >= posFirst)))
        .sort().reverse();
    if (!dates.length) {
        body.innerHTML = `<tr><td colspan="4" class="av2-empty">Sin datos para cuadrar en este período.</td></tr>`;
        return;
    }
    const pill = (text, bg, fg) => `<span class="av2-pill" style="background:${bg};color:${fg}">${text}</span>`;
    const shown = dates.slice(0, 31);
    body.innerHTML = shown.map(d => {
        const pos = posDays[d] ? num(posDays[d].total) : null;
        const r = rep[d] ?? null;
        let st;
        if (pos == null) st = pill("Sin POS", "#eee", "#555");
        else if (r == null) st = pill("Sin reporte", "#fff4e5", "#a64608");
        else if (Math.abs(pos - r) < 1) st = pill("Cuadra", "#e8f5e9", "#1c6b3a");
        // Faltan: el reporte dice menos de lo cobrado en el POS. Sobran: dice más.
        else st = pill(`${r < pos ? "Faltan" : "Sobran"} ${fmt(Math.abs(r - pos))}`, "#fdecea", "#c62828");
        return `<tr>
            <td class="av2-left" style="font-weight:bold">${escapeHtml(dayLabel(d))}</td>
            <td>${pos == null ? "—" : fmt(pos)}</td>
            <td>${r == null ? "—" : fmt(r)}</td>
            <td>${st}</td>
        </tr>`;
    }).join("") + (dates.length > shown.length
        ? `<tr><td colspan="4" class="av2-muted">Se muestran los últimos 31 días del rango.</td></tr>` : "");
}

// ── Resumen financiero ───────────────────────────────────────────────────────
const CATEGORIA_COLORS = {
    "Nómina": "#194073", "Frutas": "#4CAF50", "Helados": "#EC407A", "Lacteos": "#FDD835",
    "Aseo": "#26A69A", "Comidas y Bebidas": "#FF7043", "Ahorros": "#8E6BBF",
    "Papelería y oficina": "#8D6E63", "Materia prima": "#F27127", "Empaques y desechables": "#00897B",
    "Publicidad y marketing": "#AB47BC", "Mantenimiento y reparaciones": "#607D8B",
    "Transporte y domicilios": "#FFA000", "Impuestos y contabilidad": "#C62828",
    "Dotación y uniformes": "#3949AB", "Seguros": "#5D4037", "Tecnología y software": "#00ACC1",
    "Servicios públicos": "#6A1B9A", "Arriendo": "#9E9D24", "Otros": "#999999",
};
const EXTRA_COLORS = ["#3f72af", "#f6a26b", "#2e7d32", "#c2185b", "#455a64"];

async function renderResumen(id) {
    const { from, to, punto } = state;
    const [fr] = await Promise.all([fetchFR(from, to), renderPosNote()]);
    if (id !== renderId) return;

    const rows = fr.filter(r => punto === "all" || r.punto === punto);
    const ventas = rows.reduce((s, r) => s + num(r.ventasEfectivo) + num(r.ventasTransferencia), 0);
    const facturado = rows.reduce((s, r) => s + num(r.facturacionDian), 0);
    const iva = facturado * 0.19;
    const cats = {};
    let gastos = 0;
    rows.forEach(r => [...(r.gastos || []), ...(r.gastosTransfer || []), ...(r.gastosCajaMayor || [])].forEach(g => {
        const cat = g.categoria || "Otros";
        cats[cat] = (cats[cat] || 0) + num(g.monto);
        gastos += num(g.monto);
    }));
    const utilidad = ventas - gastos - iva;

    const cards = [
        { label: "Ventas", value: ventas, pct: ventas > 0 ? "100%" : "—", note: "del período", color: "#194073", bg: "#f7f9fc" },
        { label: "Gastos", value: gastos, pct: pct(gastos, ventas), note: "de las ventas", color: "#c62828", bg: "#fdf3f2" },
        { label: "IVA 19% DIAN", value: iva, pct: pct(iva, ventas), note: `de las ventas · 19% de ${short(facturado)} facturados`, color: "#a64608", bg: "#fff6ef" },
        { label: "Utilidad neta", value: utilidad, pct: pct(utilidad, ventas), note: "de las ventas", color: utilidad < 0 ? "#c62828" : "#2e7d32", bg: utilidad < 0 ? "#fdf3f2" : "#f1f8f2" },
    ];
    $("av2-result").innerHTML = cards.map(c => `
        <div style="background:${c.bg};border-left-color:${c.color}">
            <h3>${c.label}</h3>
            <p style="color:${c.color}">${fmt(c.value)}</p>
            <span><strong style="color:${c.color}">${c.pct}</strong> ${escapeHtml(c.note)}</span>
        </div>`).join("");

    const bar = [
        { title: `Gastos ${pct(gastos, ventas)}`, v: gastos, color: "#c62828" },
        { title: `IVA ${pct(iva, ventas)}`, v: iva, color: "#f6a26b" },
        { title: `Utilidad neta ${pct(utilidad, ventas)}`, v: Math.max(0, utilidad), color: "#2e7d32" },
    ];
    const barEl = $("av2-result-bar");
    barEl.setAttribute("aria-label", `De cada peso vendido: ${bar.map(b => b.title).join(", ")}`);
    barEl.innerHTML = ventas > 0
        ? bar.map(b => `<div title="${b.title}" style="width:${Math.min(100, b.v / ventas * 100).toFixed(1)}%;background:${b.color}"></div>`).join("")
        : "";
    $("av2-result-legend").innerHTML = bar.map(b =>
        `<span><i style="background:${b.color}"></i>${b.title}</span>`).join("");

    // Gastos por categoría, de mayor a menor.
    let extra = 0;
    const list = Object.entries(cats).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([name, v]) => ({
        name, v,
        color: CATEGORIA_COLORS[name] || (GASTO_CATEGORIAS.includes(name) ? "#999999" : EXTRA_COLORS[extra++ % EXTRA_COLORS.length]),
    }));
    $("av2-donut-total").textContent = short(gastos);
    const donut = $("av2-donut");
    donut.setAttribute("aria-label", `Gastos por categoría, total ${fmt(gastos)}`);
    if (gastos > 0) {
        let acc = 0;
        const stops = list.map(g => { const a = acc; acc += g.v / gastos * 100; return `${g.color} ${a.toFixed(2)}% ${acc.toFixed(2)}%`; });
        donut.style.background = `conic-gradient(${stops.join(", ")})`;
    } else {
        donut.style.background = "#eee";
    }
    $("av2-gastos").innerHTML = list.length
        ? list.map(g => `<tr>
            <td class="av2-left"><span class="av2-dot" style="background:${g.color}"></span>${escapeHtml(g.name)}</td>
            <td class="av2-right" style="font-weight:bold">${fmt(g.v)}</td>
            <td class="av2-right" style="color:#555">${pct(g.v, gastos)}</td>
        </tr>`).join("") + `<tr>
            <td class="av2-left" style="font-weight:bold;color:#194073">Total gastos</td>
            <td class="av2-right" style="font-weight:bold;color:#194073">${fmt(gastos)}</td>
            <td class="av2-right" style="font-weight:bold;color:#194073">100%</td>
        </tr>`
        : `<tr><td colspan="3" class="av2-empty">Sin gastos registrados para este período.</td></tr>`;
}

render();
