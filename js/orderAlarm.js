// Alarma general de Ver pedidos: suena cuando hay pedidos LISTOS (el cliente ya dijo
// con cuánto paga o ya mandó el comprobante) que llevan ALARM_MINUTES sin imprimir.
// Es una sola alarma para todos. "Apagar" la calla y vuelve a contar ALARM_MINUTES; si
// entonces sigue habiendo alguno, suena otra vez. Nunca bloquea ningún botón.
//
// dashboard.js vuelve a cargar productOrderV2.js cada vez que se abre la sección, pero este
// módulo se carga una sola vez: por eso la alarma sigue viva (y nunca doble) aunque estén
// en otra sección, donde sale como una barra fija arriba mientras suena.
//
// Siempre está encendida: nadie tiene que activarla. Solo un admin la apaga (y la vuelve a
// prender) para todos los computadores en Configuración, que guarda config/orderAlarm. Si
// ese documento no existe o no se puede leer, queda encendida.

import { db } from "./firebase.js";
import { doc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

export const ALARM_MINUTES = 6;
const MINUTE = 60 * 1000;
// Un pedido olvidado no se queda sonando toda la noche con el local cerrado.
const FORGOTTEN_MINUTES = 120;
const RING_EVERY = 2500;
const READY_KEY = 'orderAlarmReady';
const SILENCED_KEY = 'orderAlarmSilencedAt';

// ─── Reglas (sin pantalla, para poder probarlas) ──────────────────────────────

const millis = (value) => {
    const ms = value?.toMillis?.() ?? (value ? new Date(value).getTime() : NaN);
    return Number.isFinite(ms) ? ms : null;
};

// ¿Ya está todo lo del pago? Mixto necesita las dos cosas.
export function isReady(order) {
    const method = String(order.paymentMethod ?? '').toLowerCase();
    const mixed = method.startsWith('mixto');
    const { paysWith, receipt } = order.paymentCheck ?? {};
    const cashOk = paysWith === 0 || Number(paysWith) > 0;
    const receiptOk = receipt === 'recibido' || receipt === 'validado';
    if ((mixed || method.startsWith('efectivo')) && !cashOk) return false;
    if ((mixed || method.startsWith('transferencia')) && !receiptOk) return false;
    return true;
}

// Desde cuándo está listo cada pedido: { número: ms, o 0 si todavía falta el pago }.
// Si lo vimos sin pago y ahora lo tiene, cuenta desde este momento. Si ya venía listo al
// abrir la página, desde que llegó el comprobante o desde que entró el pedido.
export function readyTimes(orders, before, now) {
    const after = {};
    for (const order of orders) {
        const id = order.orderNumber;
        if (!isReady(order)) after[id] = 0;
        else if (before[id] > 0) after[id] = before[id];
        else if (before[id] === 0) after[id] = now;
        else {
            const since = millis(order.paymentCheck?.receiptAt) ?? millis(order.createdAt) ?? now;
            after[id] = Math.min(since, now);
        }
    }
    return after;
}

export function lateOrders(ready, now) {
    return Object.keys(ready).filter((id) => {
        const minutes = (now - ready[id]) / MINUTE;
        return ready[id] > 0 && minutes >= ALARM_MINUTES && minutes < FORGOTTEN_MINUTES;
    }).sort((a, b) => ready[a] - ready[b]);
}

// Encendida, salvo que un admin la haya apagado.
export const isEnabled = (settings) => settings?.enabled !== false;

// Milisegundos que faltan para que pueda volver a sonar después de "Apagar".
export function quietLeft(silencedAt, now) {
    if (!silencedAt || silencedAt > now) return 0;
    return Math.max(0, silencedAt + ALARM_MINUTES * MINUTE - now);
}

// ─── Memoria de este computador (aguanta recargar la página) ──────────────────

function load(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}

function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* sin almacenamiento */ }
}

// ─── Sonido: campana de mostrador, dos toques ─────────────────────────────────

let audio = null;
let output = null;
let lastRing = 0;

function unlockSound() {
    try {
        if (!audio) {
            audio = new (window.AudioContext || window.webkitAudioContext)();
            output = audio.createDynamicsCompressor();   // fuerte pero sin distorsionar
            output.connect(audio.destination);
            audio.onstatechange = () => paint();
        }
        if (audio.state !== 'running') audio.resume().catch(() => {});
    } catch (error) {
        console.error('La alarma no puede sonar en este navegador', error);
    }
}

const canSound = () => audio?.state === 'running';

function tone(frequency, delay, length, volume) {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    const start = audio.currentTime + delay;
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(volume, start + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    oscillator.connect(gain).connect(output);
    oscillator.start(start);
    oscillator.stop(start + length + 0.02);
}

function ringBell() {
    if (!canSound()) return;
    for (const delay of [0, 0.35]) {
        tone(1320, delay, 1.5, 0.8);
        tone(1320 * 2.76, delay, 0.7, 0.28);
        tone(1320 * 5.4, delay, 0.3, 0.12);
    }
}

// ─── Barra ────────────────────────────────────────────────────────────────────

let ready = {};
let enabled = true;
let ringing = false;
let bar = null;

function buildBar() {
    bar = document.createElement('div');
    bar.className = 'order-alarm';
    bar.innerHTML = `
        <span class="order-alarm-icon" aria-hidden="true"></span>
        <div class="order-alarm-text">
            <strong aria-live="assertive"></strong>
            <span></span>
        </div>
        <button type="button">Apagar</button>`;
    bar.querySelector('button').addEventListener('click', () => {
        save(SILENCED_KEY, Date.now());
        tick();
    });
}

const setText = (element, text) => { if (element.textContent !== text) element.textContent = text; };
const minutesText = (n) => `${n} ${n === 1 ? 'minuto' : 'minutos'}`;

function paint() {
    if (!bar) return;
    const now = Date.now();
    const late = lateOrders(ready, now);
    const quiet = quietLeft(load(SILENCED_KEY, 0), now);

    let icon = '🔔', title, detail;
    if (ringing) {
        title = late.length === 1 ? 'Hay 1 pedido listo sin imprimir' : `Hay ${late.length} pedidos listos sin imprimir`;
        detail = `${late.map((id) => `#${id}`).join(', ')} · ${canSound() ? `más de ${ALARM_MINUTES} minutos esperando` : 'toca la pantalla para que suene'}`;
    } else if (!enabled) {
        icon = '🔕';
        title = 'Alarma desactivada';
        detail = 'Un administrador la apagó en Configuración';
    } else if (!canSound()) {
        title = 'Alarma activa';
        detail = 'Toca cualquier parte de la pantalla para que el navegador la deje sonar';
    } else if (quiet > 0) {
        title = 'Alarma apagada por ahora';
        detail = `Vuelve a revisar en ${minutesText(Math.ceil(quiet / MINUTE))}`;
    } else {
        title = 'Alarma activa';
        detail = `Suena si un pedido listo pasa ${ALARM_MINUTES} minutos sin imprimir`;
    }
    setText(bar.querySelector('.order-alarm-icon'), icon);
    setText(bar.querySelector('strong'), title);
    setText(bar.querySelector('.order-alarm-text span'), detail);
    bar.querySelector('button').hidden = !ringing;
    bar.classList.toggle('ringing', ringing);
    bar.classList.toggle('muted', !ringing && (!enabled || !canSound()));

    // En Ver pedidos va en su sitio; en otra sección solo aparece mientras suena.
    const slot = document.getElementById('order-alarm');
    const home = slot ?? (ringing ? document.body : null);
    bar.classList.toggle('floating', !slot);
    if (!home) bar.remove();
    else if (bar.parentElement !== home) home.append(bar);

    document.querySelectorAll('.ticket[data-id]').forEach((ticket) => {
        const since = ready[ticket.dataset.id];
        ticket.classList.toggle('late', enabled && late.includes(ticket.dataset.id));
        const chip = ticket.querySelector('.ready-chip');
        if (!chip) return;
        chip.hidden = !(since > 0);
        const minutes = Math.floor((now - since) / MINUTE);
        setText(chip, !(since > 0) ? '' : minutes < 1 ? 'Listo para imprimir' : `Listo hace ${minutes} min`);
    });
}

function tick() {
    const now = Date.now();
    ringing = enabled && lateOrders(ready, now).length > 0 && quietLeft(load(SILENCED_KEY, 0), now) === 0;
    if (!ringing) lastRing = 0;
    paint();
    // performance.now: el ritmo de la campana no depende del reloj del computador.
    if (ringing && (!lastRing || performance.now() - lastRing >= RING_EVERY)) {
        lastRing = performance.now();
        ringBell();
    }
}

function start() {
    buildBar();
    unlockSound();
    // El navegador solo deja sonar después de un toque: sirve cualquiera en la página.
    for (const event of ['pointerdown', 'keydown']) {
        document.addEventListener(event, () => { if (!canSound()) unlockSound(); });
    }
    onSnapshot(doc(db, 'config', 'orderAlarm'), (snap) => {
        enabled = isEnabled(snap.data());
        tick();
    }, (error) => console.error('No se pudo leer la configuración de la alarma: queda encendida', error));
    setInterval(tick, 500);
}

// Lo llama Ver pedidos cada vez que pinta la lista.
export function updateOrderAlarm(orders) {
    if (!bar) start();
    ready = readyTimes(orders, load(READY_KEY, {}), Date.now());
    save(READY_KEY, ready);
    tick();
}

// Botón "Probar sonido" de Configuración.
export function testAlarmSound() {
    unlockSound();
    audio?.resume().then(ringBell).catch(() => {});
}
