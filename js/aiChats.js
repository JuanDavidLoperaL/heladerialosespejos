import { app, db } from "./firebase.js";
import { escapeHtml, toNumber } from "./safeHtml.js";
import {
    collection, doc, onSnapshot, query, where, orderBy, limitToLast, Timestamp,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-functions.js";

// Conversaciones IA: a quién atender y quién dejó de responder en el WhatsApp que atiende el
// bot. Se lee en vivo de whatsappPanel (un resumen por chat que escribe el bot). Los botones
// pasan por la Cloud Function whatsappChatAction.
const chatAction = httpsCallable(getFunctions(app, 'us-central1'), 'whatsappChatAction');
const botSwitch = httpsCallable(getFunctions(app, 'us-central1'), 'whatsappBotSwitch');
const trialAction = httpsCallable(getFunctions(app, 'us-central1'), 'whatsappTrial');

const MINUTE = 60 * 1000;
const SILENT_AFTER_MS = 15 * MINUTE;       // sin contestar algo que falta → "dejó de responder"
const SILENT_UNTIL_MS = 6 * 60 * MINUTE;   // después de 6 h el bot empieza una charla nueva
const RECENT_MS = 24 * 60 * MINUTE;        // chats del bot que se muestran
const MAX_MESSAGES = 100;
const BUSY_RETRIES = 4;                    // si el bot está respondiendo, se intenta otra vez
const BUSY_WAIT_MS = 2500;

const WAITING_LABELS = {
    confirmar: 'No confirmó el pedido',
    comprobante: 'Falta el comprobante',
    devuelta: 'Falta saber la devuelta',
    pedido_no_encontrado: 'Pegó un pedido que no existe',
    respuesta: 'No contestó la pregunta',
};

const root = document.getElementById('chats-root');
const $ = (id) => root.querySelector(`#${id}`);

const attention = new Map();   // chats en espera de una persona, sin importar la fecha
const recent = new Map();      // chats con movimiento en las últimas 24 h
const loaded = { attention: false, recent: false };
const working = new Set();     // chats con un botón en proceso
let openChat = null;           // chat abierto en el popup
let stopMessages = null;

const cleanups = [];

// El dashboard reemplaza el contenido al cambiar de sección: ahí se sueltan los listeners.
const observer = new MutationObserver(() => {
    if (root.isConnected) return;
    observer.disconnect();
    cleanups.forEach(stop => stop());
    stopMessages?.();
});
observer.observe(document.getElementById('content-frame') ?? document.body, { childList: true });

// ── Datos en vivo ────────────────────────────────────────────────────────────
function listen(target, key, constraint) {
    return onSnapshot(query(collection(db, 'whatsappPanel'), constraint), (snap) => {
        target.clear();
        // Con 'estimate' un chat recién escrito no queda un instante sin hora.
        snap.forEach(d => target.set(d.id, { waId: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
        loaded[key] = true;
        render();
    }, (error) => {
        console.error('No se pudieron leer los chats', error);
        showError('No se pudieron cargar los chats. Recarga la página; si sigue igual, avísale al administrador.');
    });
}

cleanups.push(
    listen(attention, 'attention', where('status', '==', 'attention')),
    listen(recent, 'recent', where('updatedAt', '>=', Timestamp.fromMillis(Date.now() - RECENT_MS))),
);
const timer = setInterval(render, MINUTE / 2);   // "hace X min" y quién dejó de responder
cleanups.push(() => clearInterval(timer));

function showError(text) {
    $('chats-error').textContent = text;
    $('chats-error').hidden = !text;
}

function showNotice(text) {
    $('chats-notice').textContent = text;
    $('chats-notice').hidden = !text;
}

// ── Interruptor del bot ──────────────────────────────────────────────────────
// whatsappBot/settings: si no existe o no dice nada, el bot está prendido.
const OFF_REASONS = {
    sin_uso: 'No lo vamos a usar por ahora',
    contesta_mal: 'Está contestando mal',
    otro: 'Otro motivo',
};
let bot = null;             // null mientras no se sabe
let switching = false;

cleanups.push(onSnapshot(doc(db, 'whatsappBot', 'settings'), (snap) => {
    bot = snap.data({ serverTimestamps: 'estimate' }) ?? {};
    renderTrial();
    closeBotForm();         // si alguien más lo cambió, la pregunta ya no aplica
    renderBot();
}, (error) => {
    console.error('No se pudo leer si el bot está prendido', error);
    showError('No se pudo saber si el bot está prendido. Recarga la página; si sigue igual, avísale al administrador.');
}));

const botIsOn = () => bot?.enabled !== false;

function dayAndTime(t) {
    if (!millis(t)) return '';
    const date = new Date(millis(t));
    const time = date.toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });
    const today = date.toDateString() === new Date().toDateString();
    return `${today ? 'hoy' : `el ${date.toLocaleDateString('es-CO', { day: 'numeric', month: 'long' })}`} a las ${time}`;
}

function renderBot() {
    if (!root.isConnected || !bot) return;
    const on = botIsOn();
    const noCredit = !on && bot.offReason === 'sin_saldo';
    const who = String(bot.changedBy ?? '').split('@')[0].replace(/^./, c => c.toUpperCase());
    const when = dayAndTime(bot.changedAt);
    $('bot-bar').className = `bot-bar ${on ? 'chats-green' : noCredit ? 'chats-amber' : 'chats-red'}`;
    $('bot-title').textContent = on ? '🟢 El bot está prendido'
        : noCredit ? '⚠️ El bot se apagó solo: se acabó el saldo de la IA' : '🔴 El bot está apagado';
    $('bot-detail').textContent = on ? (bot.openToAll === true ? 'Les contesta a todos los clientes por WhatsApp.'
        : `Está en prueba: solo les contesta a Juan, a Vanesa y al grupo de prueba (${people(testers().length)}).`)
        : noCredit ? `Se apagó ${when} · Contesten ustedes por WhatsApp. Recarga el saldo y después préndelo aquí.`
            : [`Lo apagó ${who || 'alguien'} ${when}`.trim(), OFF_REASONS[bot.offReason],
                'Contesten ustedes por WhatsApp.'].filter(Boolean).join(' · ');
    $('bot-toggle').textContent = switching ? 'Guardando…' : on ? 'Apagar el bot' : 'Prender el bot';
    $('bot-toggle').disabled = $('bot-confirm').disabled = switching;
    $('bot-bar').hidden = false;
}

function closeBotForm() {
    $('bot-form').hidden = true;
}

$('bot-toggle').addEventListener('click', () => {
    const on = botIsOn();
    $('bot-form-title').textContent = on ? '¿Apagar el bot?' : '¿Prender el bot?';
    $('bot-form-text').textContent = on
        ? 'Deja de contestarles a todos los clientes. Ustedes tienen que responder desde WhatsApp.'
        : 'Vuelve a contestarles a los clientes que escriban desde ahora. No responde lo que llegó mientras estaba apagado.';
    $('bot-reasons').hidden = !on;
    $('bot-confirm').textContent = on ? 'Sí, apagarlo' : 'Sí, prenderlo';
    $('bot-confirm').className = `chat-btn ${on ? 'chat-btn-danger' : 'chat-btn-main'}`;
    $('bot-form').hidden = false;
    $('bot-confirm').focus();
});
$('bot-cancel').addEventListener('click', () => {
    closeBotForm();
    $('bot-toggle').focus();
});
$('bot-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (switching) return;
    const enabled = !botIsOn();
    const reason = new FormData($('bot-form')).get('bot-reason');
    switching = true;
    showError('');
    renderBot();
    try {
        await botSwitch(enabled ? { enabled } : { enabled, reason });
        if (root.isConnected) closeBotForm();
    } catch (error) {
        console.error('No se pudo cambiar el bot', error);
        if (root.isConnected) {
            showError(error.code === 'functions/permission-denied' ? error.message
                : `No se pudo ${enabled ? 'prender' : 'apagar'} el bot. Revisa el internet e intenta otra vez.`);
        }
    } finally {
        switching = false;
        renderBot();
    }
});

// ── Grupo de prueba ──────────────────────────────────────────────────────────
// whatsappBot/settings: `testers` (a quién le contesta) y `openToAll`. Lo cambia solo un
// admin, con la Cloud Function whatsappTrial; los demás lo ven.
const isAdmin = window.currentUserRole === 'admin';
let trialBusy = false;

const testers = () => (Array.isArray(bot?.testers) ? bot.testers : []);
const people = (n) => `${n} ${n === 1 ? 'persona' : 'personas'}`;

function trialError(text) {
    $('trial-error').textContent = text;
    $('trial-error').hidden = !text;
}

function renderTrial() {
    if (!root.isConnected || !bot) return;
    const open = bot.openToAll === true;
    const list = testers();
    $('trial-summary').textContent = open ? 'El bot está abierto a todos los clientes'
        : `Grupo de prueba · ${people(list.length)}`;
    $('trial-hint').textContent = open
        ? 'La lista no se usa mientras esté abierto. Si vuelves a la prueba, solo les contesta a estas personas.'
        : 'El bot solo les contesta a estas personas, a Juan y a Vanesa. A los demás clientes los atienden ustedes. Los pedidos que haga el grupo por el chat son de prueba: no se preparan ni salen en Ver pedidos.';
    $('trial-form').hidden = $('trial-open-box').hidden = !isAdmin;
    $('trial-list').innerHTML = list.length === 0 ? '<p class="chats-empty">Todavía no hay nadie en el grupo.</p>'
        : list.map(t => `<div class="trial-person">
            <span><strong>${escapeHtml(t.name)}</strong> · ${escapeHtml(phoneText(String(t.waId).replace(/^57/, '')))}</span>
            ${isAdmin ? `<button type="button" class="chat-btn" data-remove="${escapeHtml(t.waId)}" aria-label="Quitar a ${escapeHtml(t.name)}">Quitar</button>` : ''}
        </div>`).join('');
    $('trial-open-text').textContent = open ? '¿Quieres volver a probar solo con el grupo?'
        : 'Cuando el bot esté listo, ábrelo a todos los clientes. No hay que agregarlos uno por uno.';
    $('trial-open').textContent = open ? 'Volver a la prueba' : 'Abrir a todos los clientes';
    $('trial').querySelectorAll('button').forEach(b => { b.disabled = trialBusy; });
    $('trial').hidden = false;
}

async function changeTrial(data) {
    if (trialBusy) return false;
    trialBusy = true;
    trialError('');
    renderTrial();
    try {
        await trialAction(data);
        return true;
    } catch (error) {
        console.error('No se pudo cambiar el grupo de prueba', error);
        const known = ['functions/invalid-argument', 'functions/already-exists', 'functions/resource-exhausted',
            'functions/permission-denied'].includes(error.code);
        if (root.isConnected) trialError(known ? error.message : 'No se pudo guardar. Revisa el internet e intenta otra vez.');
        return false;
    } finally {
        trialBusy = false;
        renderTrial();
    }
}

$('trial-form').addEventListener('input', () => trialError(''));
$('trial-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = $('trial-name').value.trim();
    const phone = $('trial-phone').value.replace(/\D/g, '').replace(/^57(?=\d{10}$)/, '');
    if (!name) {
        trialError('Escribe el nombre.');
        $('trial-name').focus();
        return;
    }
    if (!/^3\d{9}$/.test(phone)) {
        trialError('El celular debe tener 10 números y empezar por 3.');
        $('trial-phone').focus();
        return;
    }
    if (await changeTrial({ action: 'add', name, phone }) && root.isConnected) {
        $('trial-form').reset();
        $('trial-name').focus();
    }
});
$('trial-list').addEventListener('click', (event) => {
    const waId = event.target.closest('[data-remove]')?.dataset.remove;
    if (waId) changeTrial({ action: 'remove', waId });
});
$('trial-open').addEventListener('click', () => {
    const open = bot.openToAll === true;
    $('trial-confirm-title').textContent = open ? '¿Volver a la prueba?' : '¿Abrir el bot a todos los clientes?';
    $('trial-confirm-text').textContent = open
        ? 'El bot deja de contestarles a los clientes: solo les contesta a Juan, a Vanesa y al grupo de prueba.'
        : 'Desde ya les contesta a todos los que escriban al WhatsApp de la heladería. Los pedidos del grupo de prueba también pasan a ser de verdad.';
    $('trial-yes').textContent = open ? 'Sí, volver a la prueba' : 'Sí, abrirlo a todos';
    $('trial-confirm').hidden = false;
    $('trial-yes').focus();
});
$('trial-back').addEventListener('click', () => {
    $('trial-confirm').hidden = true;
    $('trial-open').focus();
});
$('trial-yes').addEventListener('click', async () => {
    await changeTrial({ action: 'open', open: bot.openToAll !== true });
    if (root.isConnected) $('trial-confirm').hidden = true;
});

// ── Grupos ───────────────────────────────────────────────────────────────────
const millis = (t) => t?.toMillis?.() ?? 0;

function groups() {
    const now = Date.now();
    const result = { attention: [...attention.values()], silent: [], bot: [], closed: [] };
    for (const chat of recent.values()) {
        if (chat.status === 'attention') continue;
        const quiet = now - Math.max(millis(chat.lastBotAt), millis(chat.lastCustomerAt));
        if (now - millis(chat.updatedAt) > RECENT_MS) continue;
        if (chat.closed) {
            result.closed.push(chat);
            continue;
        }
        const silent = chat.waitingFor && quiet >= SILENT_AFTER_MS && quiet < SILENT_UNTIL_MS;
        (silent ? result.silent : result.bot).push(chat);
    }
    // El que más lleva esperando va primero; los del bot, el más reciente.
    result.attention.sort((a, b) => millis(a.attentionAt) - millis(b.attentionAt));
    result.silent.sort((a, b) => millis(a.lastBotAt) - millis(b.lastBotAt));
    result.bot.sort((a, b) => millis(b.lastCustomerAt) - millis(a.lastCustomerAt));
    result.closed.sort((a, b) => millis(b.closedAt) - millis(a.closedAt));
    return result;
}

// ── Textos ───────────────────────────────────────────────────────────────────
function ago(t) {
    const min = Math.floor((Date.now() - millis(t)) / MINUTE);
    if (!millis(t)) return '';
    if (min < 1) return 'hace un momento';
    if (min < 60) return `hace ${min} min`;
    const hours = Math.floor(min / 60);
    if (hours < 24) return `hace ${hours} h${min % 60 ? ` ${min % 60} min` : ''}`;
    const days = Math.floor(hours / 24);
    return `hace ${days} ${days === 1 ? 'día' : 'días'}`;
}

function phoneText(phone) {
    const p = String(phone ?? '');
    return /^\d{10}$/.test(p) ? `${p.slice(0, 3)} ${p.slice(3, 6)} ${p.slice(6)}` : p;
}

const chatName = (chat) => chat.name || 'Cliente';

// "CANCELAR PEDIDO" → "Cancelar pedido"
const sentence = (text) => {
    const t = String(text ?? '');
    return t === t.toUpperCase() ? t.charAt(0) + t.slice(1).toLowerCase() : t;
};

function orderText(chat) {
    const total = toNumber(chat.total);
    return [
        chat.orderNumber ? `Pedido ${chat.testOrder ? 'de PRUEBA ' : ''}#${chat.orderNumber}` : '',
        total > 0 ? `$${total.toLocaleString('es-CO')}` : '',
    ].filter(Boolean).join(' · ');
}

// ── Lista ────────────────────────────────────────────────────────────────────
function rowHtml(chat, group) {
    const badge = {
        attention: ['chats-red', sentence(chat.reasonText || 'Atender chat')],
        silent: ['chats-amber', WAITING_LABELS[chat.waitingFor] ?? 'Sin respuesta'],
    }[group];
    const more = toNumber(chat.messagesWaiting);
    const lines = {
        attention: [
            chat.summary,
            `Esperando ${ago(chat.attentionAt)}` + (more > 0 ? ` · escribió ${more} ${more === 1 ? 'vez' : 'veces'} más` : ''),
        ],
        silent: [orderText(chat), `Sin respuesta ${ago(chat.lastBotAt)}`],
        closed: [orderText(chat), `Lo quitó ${String(chat.closedBy ?? '').split('@')[0]} ${ago(chat.closedAt)}`],
        bot: [orderText(chat), chat.lastText ? `“${chat.lastText}”` : '', `Último mensaje ${ago(chat.lastCustomerAt)}`],
    }[group].filter(Boolean);
    const id = escapeHtml(chat.waId);
    const busy = working.has(chat.waId) ? 'disabled' : '';
    const action = group === 'attention'
        ? `<button type="button" class="chat-btn chat-btn-main" data-action="attended" data-id="${id}" ${busy}>Ya lo atendí</button>`
        : `<button type="button" class="chat-btn" data-action="take" data-id="${id}" ${busy}>Atender yo</button>`;
    const close = group === 'silent' || group === 'bot'
        ? `<button type="button" class="chat-btn" data-action="close" data-id="${id}" ${busy} title="Sacarlo de la lista. Vuelve a salir si el cliente escribe.">Quitar</button>`
        : '';
    return `<div class="chat-row">
        <div class="chat-row-main">
            <p class="chat-row-name">${escapeHtml(chatName(chat))} · ${escapeHtml(phoneText(chat.phone))}
                ${badge ? `<span class="chat-badge ${badge[0]}">${escapeHtml(badge[1])}</span>` : ''}</p>
            ${lines.map((l, i) => `<p class="${i === lines.length - 1 ? 'chat-row-time' : ''}">${escapeHtml(l)}</p>`).join('')}
        </div>
        <div class="chat-row-buttons">
            <button type="button" class="chat-btn" data-action="open" data-id="${id}">Ver chat</button>
            ${close}
            ${action}
        </div>
    </div>`;
}

const EMPTY = {
    attention: 'Nadie está esperando. 🎉',
    silent: 'Nadie ha dejado de responder.',
    bot: 'No hay chats del bot por ahora.',
    closed: 'No hay chats quitados.',
};

const lastHtml = {};

function render() {
    if (!root.isConnected || !loaded.attention || !loaded.recent) return;
    const all = groups();
    for (const [group, chats] of Object.entries(all)) {
        $(`count-${group}`).textContent = chats.length;
        const html = chats.length === 0 ? `<p class="chats-empty">${EMPTY[group]}</p>`
            : chats.map(c => rowHtml(c, group)).join('');
        // Solo se cambia si hay algo distinto, para no quitar un botón mientras lo tocan.
        if (html !== lastHtml[group]) $(`list-${group}`).innerHTML = lastHtml[group] = html;
    }
    $('chats-closed').hidden = all.closed.length === 0;
    renderModalAction();
}

const findChat = (waId) => attention.get(waId) ?? recent.get(waId);

// ── Botones ──────────────────────────────────────────────────────────────────
async function runAction(waId, action, extra = {}) {
    if (working.has(waId)) return false;
    working.add(waId);
    showError('');
    showNotice('');
    render();
    let warning = '';
    try {
        for (let attempt = 1; ; attempt++) {
            try {
                warning = (await chatAction({ waId, action, ...extra })).data?.warning ?? '';
                break;
            } catch (error) {
                if (error.code !== 'functions/aborted' || attempt > BUSY_RETRIES) throw error;
                await new Promise(resolve => setTimeout(resolve, BUSY_WAIT_MS));
            }
        }
        if (openChat === waId && action === 'attended') closeModal();
        if (warning && root.isConnected) {
            showNotice(`${chatName(findChat(waId) ?? {})}: ${warning}`);
            root.scrollIntoView();
        }
        return true;
    } catch (error) {
        console.error('No se pudo cambiar el chat', error);
        const known = ['functions/aborted', 'functions/permission-denied', 'functions/not-found',
            'functions/failed-precondition'].includes(error.code);
        if (root.isConnected) {
            closeModal();
            root.scrollIntoView();
            showError(known ? error.message : 'No se pudo guardar. Revisa el internet e intenta otra vez.');
        }
        return false;
    } finally {
        working.delete(waId);
        render();
    }
}

root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const { action, id } = button.dataset;
    if (action === 'open') openModal(id);
    else if (action === 'attended') attend(id);
    else runAction(id, action);
});

// ── Popup con la conversación ────────────────────────────────────────────────
function messageHtml(m) {
    const time = millis(m.at) ? new Date(millis(m.at)).toLocaleString('es-CO',
        { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
    let text = String(m.text ?? '');
    if (m.direction === 'in' && m.type === 'audio') text = '🎤 Nota de voz';
    if (m.direction === 'system') {
        if (text.startsWith('Error:')) text = 'El bot tuvo una falla y pasó el chat a una persona';
        else if (text.startsWith('Escalado:')) text = 'El bot pasó el chat a una persona';
        else if (text.startsWith('Nota de voz:')) text = `🎤 Dijo: ${text.slice(12).trim()}`;
    }
    const kind = { in: 'in', out: 'out' }[m.direction] ?? 'system';
    return `<div class="chat-msg chat-msg-${kind}">${escapeHtml(text)}<small>${escapeHtml(time)}</small></div>`;
}

function openModal(waId) {
    const chat = findChat(waId);
    if (!chat) return;
    closeModal();
    openChat = waId;
    $('chat-modal-name').textContent = chatName(chat);
    $('chat-modal-phone').textContent = phoneText(chat.phone);
    $('chat-modal-wa').href = `https://wa.me/${encodeURIComponent(waId)}`;
    const box = $('chat-modal-messages');
    box.innerHTML = '<p class="chats-empty">Cargando…</p>';
    $('chat-modal').hidden = false;
    $('chat-order-note').value = '';
    showOrderForm(false);
    renderModalAction();
    $('chat-modal-close').focus();

    const log = collection(db, 'whatsappConversations', waId, 'log');
    stopMessages = onSnapshot(query(log, orderBy('at'), limitToLast(MAX_MESSAGES)), (snap) => {
        // Las respuestas de un mismo turno tienen la misma hora: `seq` las ordena.
        const messages = snap.docs.map(d => d.data({ serverTimestamps: 'estimate' }))
            .sort((a, b) => millis(a.at) - millis(b.at) || toNumber(a.seq) - toNumber(b.seq));
        const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
        const first = !box.querySelector('.chat-msg');
        box.innerHTML = messages.map(messageHtml).join('') || '<p class="chats-empty">Sin mensajes.</p>';
        if (first || atEnd) box.scrollTop = box.scrollHeight;
    }, (error) => {
        console.error('No se pudo leer la conversación', error);
        box.innerHTML = '<p class="chats-empty">No se pudo cargar la conversación.</p>';
    });
}

function renderModalAction() {
    const chat = openChat && findChat(openChat);
    if (!chat) return;
    const button = $('chat-modal-action');
    const waiting = chat.status === 'attention';
    button.textContent = waiting ? 'Ya lo atendí' : 'Atender yo';
    button.disabled = working.has(openChat);
    $('chat-order-open').disabled = $('chat-order-send').disabled = working.has(openChat);
    button.onclick = () => (waiting ? attend(chat.waId) : runAction(chat.waId, 'take'));
}

// "Ya lo atendí". Si el cliente quería recoger el pedido, primero se pregunta en qué
// quedaron: de eso depende que se le cobre el domicilio.
function attend(waId) {
    if (!findChat(waId)?.pickupAsked) return runAction(waId, 'attended');
    if (openChat !== waId) openModal(waId);
    showOrderForm(false);
    $('chat-modal-footer').hidden = true;
    $('chat-pickup').hidden = false;
    $('chat-pickup-yes').focus();
}

$('chat-pickup-back').addEventListener('click', () => showOrderForm(false));
$('chat-pickup-yes').addEventListener('click', () => runAction(openChat, 'attended', { pickup: true }));
$('chat-pickup-no').addEventListener('click', () => runAction(openChat, 'attended', { pickup: false }));

// "Que el bot tome el pedido": una nota de lo que hablaron y el bot le escribe al cliente.
function showOrderForm(show) {
    const chat = findChat(openChat);
    $('chat-order-form').hidden = !show;
    $('chat-pickup').hidden = true;
    $('chat-modal-footer').hidden = show;
    if (!show) return;
    $('chat-order-hint').textContent = chat?.orderNumber
        ? `Ojo: este cliente ya tiene el pedido #${chat.orderNumber}. El bot le va a tomar otro aparte.`
        : 'El bot le escribe de una, pide solo lo que falte y crea el pedido cuando el cliente confirme.';
    $('chat-order-pickup').checked = chat?.pickupAsked === true;
    $('chat-order-note').focus();
}

$('chat-order-open').addEventListener('click', () => showOrderForm(true));
$('chat-order-cancel').addEventListener('click', () => showOrderForm(false));
$('chat-order-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const waId = openChat;
    const note = $('chat-order-note').value.trim();
    if (!waId || !note) return;
    // El chat queda abierto para ver lo que le escribe el bot.
    if (await runAction(waId, 'order', { note, pickup: $('chat-order-pickup').checked }) && openChat === waId) {
        $('chat-order-note').value = '';
        showOrderForm(false);
    }
});

function closeModal() {
    stopMessages?.();
    stopMessages = null;
    openChat = null;
    $('chat-modal').hidden = true;
}

$('chat-modal-close').addEventListener('click', closeModal);
$('chat-modal').addEventListener('click', (event) => {
    if (event.target === $('chat-modal')) closeModal();
});
const onKeydown = (event) => {
    if (event.key === 'Escape' && openChat) closeModal();
};
document.addEventListener('keydown', onKeydown);
cleanups.push(() => document.removeEventListener('keydown', onKeydown));
