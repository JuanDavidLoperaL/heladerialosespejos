// Ver pedidos: pedidos por imprimir, estado del pago (devuelta, comprobante), etiqueta
// WhatsApp, enlace al chat del cliente y alarma de pedidos listos (js/orderAlarm.js).
// El estado del pago es SOLO informativo: imprimir nunca se bloquea.
import { db, auth } from "./firebase.js";
import {
    getFirestore, collection, onSnapshot,
    doc, getDoc, setDoc, deleteDoc, updateDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { logError, logWarn, logInfo } from "./logger.js";
import { todayString, formatDate, paymentMethodSelectHTML } from "./utils.js";
import { escapeHtml, toNumber, orderMapsUrl } from "./safeHtml.js";
import { printTicketWIFI } from "./printer.js";
import { updateOrderAlarm } from "./orderAlarm.js";


const USE_MOCK = false;
const DOMICILIARIOS = ['Juan José', 'Sebastian Rico', 'Felipe Yepes', 'Emmanuel Pareja', 'Camilo Mejia', 'Don José'];
const deliveryData = new Map();

function pendingPath(orderNumber) {
    return doc(db, 'productOrder', 'pending', todayString(), orderNumber);
}

function printedPath(orderNumber) {
    return doc(db, 'productOrder', 'printed', todayString(), orderNumber);
}

// ─── Mock ──────────────────────────────────────────────────────────────────────

const mockOrders = [
    {
        orderNumber: '001',
        createdAt: new Date(Date.now() - 25 * 60 * 1000),
        customer: 'Juan Pérez',
        customerAddress: 'Calle 45 #12-34',
        customerNeighborhood: 'Barrio 1',
        customerPhoneNumber: '3001234567',
        paymentMethod: 'Efectivo',
        total: 40000,
        order: [
            {
                productTitle: 'Sunday Especial Fresa',
                flavor: 'Fresas',
                fruit: 'Banano',
                iceCreamFlavor: 'Macadamia',
                ingredients: 'Una bola de helado',
                juice: '',
                notes: 'Sin cereal',
                price: 16000,
                sauces: 'Mora',
                toppings: 'Crispy',
                quantity: 1
            },
            {
                productTitle: 'Jugo Natural',
                flavor: '',
                fruit: '',
                iceCreamFlavor: '',
                ingredients: 'Jugo natural',
                juice: 'Mango',
                notes: '',
                price: 8000,
                sauces: '',
                toppings: '',
                quantity: 3
            }
        ],
        paymentStatus: 'pendiente'
    },
    {
        orderNumber: '002',
        createdAt: new Date(Date.now() - 19 * 60 * 1000),
        customer: 'María López',
        customerAddress: 'Carrera 70 #34-12',
        customerNeighborhood: 'Barrio 1',
        customerPhoneNumber: '3109876543',
        paymentMethod: 'Nequi',
        total: 18000,
        order: [
            {
                productTitle: 'Copa Especial',
                flavor: '',
                fruit: 'Banano',
                iceCreamFlavor: 'Vainilla',
                ingredients: 'Dos bolas de helado',
                juice: '',
                notes: '',
                price: 18000,
                sauces: 'Arequipe',
                toppings: '',
                quantity: 1
            }
        ],
        paymentStatus: 'pendiente'
    }
];

// ─── Normalizar doc Firebase ───────────────────────────────────────────────────

function normalizeFirebaseOrder(docSnap) {
    const d = docSnap.data();
    return {
        orderNumber: docSnap.id,
        createdAt: d.createdAt?.toDate?.() ?? new Date(),
        customer: d.customer ?? '—',
        customerAddress: d.customerAddress ?? '—',
        customerNeighborhood: d.customerNeighborhood ?? '—',
        customerApartmentTower: d.customerApartmentTower ?? '',
        customerApartmentUnit: d.customerApartmentUnit ?? '',
        customerPhoneNumber: d.customerPhoneNumber ?? '—',
        customerLatitude: d.customerLatitude ?? null,
        customerLongitude: d.customerLongitude ?? null,
        paymentMethod: d.paymentMethod ?? '—',
        total: d.total ?? 0,
        // Calculado por el cliente al hacer el pedido (distancia real) — el empleado
        // lo ve prellenado en el campo de domicilio pero lo puede editar libremente.
        valorDomicilio: d.valorDomicilio ?? null,
        pickup: d.pickup === true,   // lo recoge el cliente (bot de WhatsApp)
        order: Array.isArray(d.order) ? d.order : [],
        replacesOrder: d.replacesOrder ?? '',   // el cliente cambió un pedido ya hecho (bot de WhatsApp)
        paymentStatus: d.paymentStatus ?? 'pendiente',
        source: d.source ?? 'web',
        paymentCheck: d.paymentCheck && typeof d.paymentCheck === 'object' ? d.paymentCheck : {}
    };
}

// ─── Estado del pago (solo informativo) ───────────────────────────────────

const cop = (n) => `$${Math.round(Number(n) || 0).toLocaleString('es-CO')}`;
const payDrafts = new Map();   // lo que escriben en "Paga con" mientras llega otro pedido

function paymentNeeds(order) {
    const m = String(order.paymentMethod ?? '').toLowerCase();
    return {
        cash:     m.startsWith('efectivo') || m.startsWith('mixto'),
        transfer: m.startsWith('transferencia') || m.startsWith('mixto'),
        mixed:    m.startsWith('mixto')
    };
}

// Efectivo que paga el cliente: en mixto, la parte en efectivo; si no, el total con domicilio.
function cashDue(order, totalConDomicilio) {
    const pc = order.paymentCheck;
    return paymentNeeds(order).mixed && Number(pc.cashDue) > 0 ? Number(pc.cashDue) : totalConDomicilio;
}

function timeText(value) {
    const date = value?.toDate?.() ?? (value ? new Date(value) : null);
    if (!date || isNaN(date)) return '';
    return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', hour: 'numeric', minute: '2-digit' }).format(date);
}

function paymentBandHTML(order, totalConDomicilio) {
    const need = paymentNeeds(order);
    const pc = order.paymentCheck;
    const parts = [];
    if (need.mixed && (pc.transferDue || pc.cashDue)) {
        parts.push(`<div class="pay-band pay-info">Mixto: ${cop(pc.transferDue)} transferencia + ${cop(pc.cashDue)} efectivo</div>`);
    }
    if (need.cash) {
        const paysWith = pc.paysWith;
        const by = pc.changeBy === 'bot' ? ' <span class="pay-sub">(lo anotó el bot)</span>' : '';
        if (paysWith === 0) {
            parts.push(`<div class="pay-band pay-ok">✅ Lo tiene completo, sin devuelta${by}</div>`);
        } else if (Number(paysWith) > 0) {
            const due = cashDue(order, totalConDomicilio);
            const change = Number(paysWith) - due;
            parts.push(`<div class="pay-band pay-ok">✅ Paga con ${cop(paysWith)} → llevar <strong>${change >= 0 ? cop(change) : 'revisar valor'}</strong>${by}
                <button type="button" class="pay-btn pay-edit-change">Cambiar</button></div>`);
        } else {
            const draft = payDrafts.get(order.orderNumber) ?? '';
            parts.push(`<div class="pay-band pay-wait">⏳ Falta saber la devuelta
                <div class="pay-actions">
                    <input type="number" class="pay-with-input" min="0" placeholder="Paga con $" value="${escapeHtml(draft)}" />
                    <button type="button" class="pay-btn pay-save-change">Guardar</button>
                    <button type="button" class="pay-btn pay-exact">Completos</button>
                </div></div>`);
        }
    }
    if (need.transfer) {
        if (pc.receipt === 'validado') {
            parts.push(`<div class="pay-band pay-ok">✅ Comprobante validado
                <span class="pay-sub">Por ${escapeHtml(pc.validatedBy ?? '')} ${escapeHtml(timeText(pc.validatedAt))}</span></div>`);
        } else {
            const received = pc.receipt === 'recibido';
            const arrived = received && timeText(pc.receiptAt) ? `Llegó ${timeText(pc.receiptAt)}` : '';
            const note = pc.receiptNote ? `"${pc.receiptNote}"` : '';
            const detail = arrived || note
                ? `<span class="pay-sub">${escapeHtml([arrived, note].filter(Boolean).join(' · '))}</span>`
                : '';
            parts.push(`<div class="pay-band ${received ? 'pay-check' : 'pay-wait'}">
                ${received ? '🧾 Comprobante recibido: validar en el banco' : '⏳ Esperando comprobante'}
                ${detail}
                <div class="pay-actions"><button type="button" class="pay-btn pay-validate">✔ Validar</button></div></div>`);
        }
    }
    return parts.join('');
}

// Líneas extra para el ticket impreso (printer.js las agrega bajo "Pago").
function paymentLines(order, totalConDomicilio) {
    const need = paymentNeeds(order);
    const pc = order.paymentCheck;
    const lines = [];
    if (need.mixed && (pc.transferDue || pc.cashDue)) {
        lines.push(`Transf.   : ${cop(pc.transferDue)}`, `Efectivo  : ${cop(pc.cashDue)}`);
    }
    if (need.cash) {
        if (pc.paysWith === 0) lines.push('Paga      : completo');
        else if (Number(pc.paysWith) > 0) {
            const change = Number(pc.paysWith) - cashDue(order, totalConDomicilio);
            lines.push(`Paga con  : ${cop(pc.paysWith)}`);
            if (change >= 0) lines.push(`Devuelta  : ${cop(change)}`);
        }
    }
    if (need.transfer) {
        lines.push(pc.receipt === 'validado' ? 'Comprobante: validado'
            : pc.receipt === 'recibido' ? 'Comprobante: sin validar' : 'Comprobante: pendiente');
    }
    return lines;
}

async function savePaymentCheck(order, fields, button) {
    if (USE_MOCK) {
        Object.assign(order.paymentCheck, Object.fromEntries(
            Object.entries(fields).map(([k, v]) => [k.replace('paymentCheck.', ''), v])));
        renderOrders(currentOrders);
        return;
    }
    if (button) button.disabled = true;
    try {
        await updateDoc(pendingPath(order.orderNumber), fields);
        logInfo("savePaymentCheck", "Estado del pago actualizado", {
            orderNumber: order.orderNumber, fields: Object.keys(fields), by: auth.currentUser?.email ?? null
        });
    } catch (err) {
        logError("savePaymentCheck", "Fallo guardando estado del pago", err);
        alert('No se pudo guardar. Igual puedes imprimir el pedido.');
        if (button) button.disabled = false;
    }
}

function whatsappUrl(phone) {
    let digits = String(phone ?? '').replace(/\D/g, '');
    if (digits.length === 10 && digits.startsWith('3')) digits = `57${digits}`;
    return digits.length >= 11 ? `https://wa.me/${digits}` : null;
}

// ─── Estado global ─────────────────────────────────────────────────────────────

let currentOrders = [];
let pendingCancelOrder = null;
let pendingPrintOrder = null;
let unsubscribe = null;
const processingOrders = new Set();

// ─── DOM ───────────────────────────────────────────────────────────────────────

const ordersContainer = document.getElementById('orders-container');
const noOrders = document.getElementById('no-orders');
const cancelPopup = document.getElementById('cancel-popup');
const printPopup = document.getElementById('print-popup');

// ─── Popups ────────────────────────────────────────────────────────────────────

document.getElementById('dismiss-cancel').addEventListener('click', () => closePopup(cancelPopup));
document.getElementById('dismiss-print').addEventListener('click', () => closePopup(printPopup));

document.getElementById('confirm-cancel').addEventListener('click', async () => {
    if (!pendingCancelOrder) return;
    await cancelOrder(pendingCancelOrder);
    closePopup(cancelPopup);
});

document.getElementById('confirm-print').addEventListener('click', async () => {
    if (!pendingPrintOrder) return;

    const delivery       = deliveryData.get(pendingPrintOrder.orderNumber) || {};
    const valorDomicilio = Number(delivery.valorDomicilio) || 0;

    const totalConDomicilio = pendingPrintOrder.total + valorDomicilio;
    const orderWithDelivery = {
        ...pendingPrintOrder,
        domiciliario:      delivery.domiciliario || '',
        valorDomicilio,
        totalConDomicilio,
        paymentLines:      paymentLines(pendingPrintOrder, totalConDomicilio)
    };

    printTicketWIFI(orderWithDelivery);
    await printOrder(orderWithDelivery);
    closePopup(printPopup);
});

function closePopup(popup) {
    popup.classList.remove('visible');
    pendingCancelOrder = null;
    pendingPrintOrder = null;
}

// ─── Firebase actions ──────────────────────────────────────────────────────────

async function cancelOrder(order) {
    if (USE_MOCK) {
        currentOrders = currentOrders.filter(o => o.orderNumber !== order.orderNumber);
        renderOrders(currentOrders);
        return;
    }
    processingOrders.delete(order.orderNumber);
    await deleteDoc(pendingPath(order.orderNumber));
}

// Imprimir solo pone el pedido en la fila de preparación (colección "printed").
// El estado real (en preparación / en camino / entregado) se controla aparte,
// desde "Pedidos en proceso". La analítica NO se cuenta aquí — se cuenta solo
// al marcar el pedido como entregado, para que uno cancelado nunca se sume.
async function printOrder(order) {
    if (USE_MOCK) {
        currentOrders = currentOrders.filter(o => o.orderNumber !== order.orderNumber);
        renderOrders(currentOrders);
        return;
    }

    processingOrders.delete(order.orderNumber);

    const snap = await getDoc(pendingPath(order.orderNumber));
    if (!snap.exists()) return;

    const valorDomicilio    = order.valorDomicilio    || 0;
    const totalConDomicilio = order.totalConDomicilio ?? order.total;

    await setDoc(printedPath(order.orderNumber), {
        ...snap.data(),
        status:            snap.data().status ?? 'inPreparation',
        domiciliario:      order.domiciliario || '',
        valorDomicilio,
        subtotal:          order.total,          // total de productos sin domicilio
        total:             totalConDomicilio      // total final para el cierre contable
    });
    await deleteDoc(pendingPath(order.orderNumber));

    deliveryData.delete(order.orderNumber);
}

// El listener en tiempo real vuelve a pintar el ticket con el valor guardado.
async function updatePaymentMethod(order, select) {
    const previous = order.paymentMethod;
    const next     = select.value;
    if (next === previous) return;

    if (!confirm(`¿Cambiar el método de pago del pedido #${escapeHtml(order.orderNumber)} de "${previous}" a "${next}"?`)) {
        select.value = previous;
        return;
    }

    if (USE_MOCK) {
        order.paymentMethod = next;
        return;
    }

    select.disabled = true;
    try {
        await updateDoc(pendingPath(order.orderNumber), { paymentMethod: next });
        order.paymentMethod = next;
        logInfo("updatePaymentMethod", "Método de pago cambiado", {
            orderNumber: order.orderNumber,
            from: previous,
            to: next,
            by: auth.currentUser?.email ?? null
        });
    } catch (err) {
        logError("updatePaymentMethod", "Fallo cambiando método de pago", err);
        alert('No se pudo cambiar el método de pago. Intenta de nuevo.');
        select.value = previous;
    } finally {
        select.disabled = false;
    }
}

// ─── Init ──────────────────────────────────────────────────────────────────────

function initOrders() {
    if (USE_MOCK) {
        currentOrders = mockOrders;
        renderOrders(currentOrders);
        return;
    }

    if (unsubscribe) unsubscribe();

    const colRef = collection(db, 'productOrder', 'pending', todayString());
    unsubscribe = onSnapshot(colRef,
        (snapshot) => {
            currentOrders = snapshot.docs.map(normalizeFirebaseOrder);
            renderOrders(currentOrders);
        },
        (error) => {
            logError("initOrders", "Fallo escuchando pedidos en tiempo real", error);
            noOrders.textContent = 'Error al cargar pedidos. Recarga la página.';
            noOrders.style.display = 'block';
        }
    );
}

initOrders();

// ─── Render ────────────────────────────────────────────────────────────────────

function renderOrders(orders) {
    document.querySelectorAll('.ticket').forEach(t => t.remove());

    if (orders.length === 0) {
        updateOrderAlarm(orders);
        noOrders.style.display = 'block';
        noOrders.textContent = 'No hay pedidos activos.';
        return;
    }

    const sorted = [...orders].sort((a, b) => {
        const dateA = a.createdAt instanceof Date ? a.createdAt : new Date(a.createdAt);
        const dateB = b.createdAt instanceof Date ? b.createdAt : new Date(b.createdAt);
        return dateA - dateB;
    });

    noOrders.style.display = 'none';
    sorted.forEach(order => ordersContainer.appendChild(buildTicket(order)));
    checkUrgentOrders();
    updateOrderAlarm(orders);
}

function buildTicket(order) {
    const ticket = document.createElement('div');
    ticket.className = 'ticket';
    if (processingOrders.has(order.orderNumber)) {
        ticket.classList.add('processing');
    }
    ticket.dataset.id = order.orderNumber;
    ticket.dataset.createdAt = order.createdAt instanceof Date
        ? order.createdAt.toISOString()
        : new Date().toISOString();

    const date = formatDate(order.createdAt instanceof Date ? order.createdAt : new Date(order.createdAt));
    const items = Array.isArray(order.order) ? order.order : [];

    // Datos de domicilio: si el empleado ya lo editó, se respeta eso; si no, se
    // prellena con el valor que calculó el cliente por distancia al hacer el pedido.
    const saved = deliveryData.get(order.orderNumber) || {};
    const valorGuardado = saved.valorDomicilio != null
        ? saved.valorDomicilio
        : (order.valorDomicilio != null ? order.valorDomicilio : '');
    const totalConDomicilio = toNumber(order.total) + toNumber(valorGuardado);

    const mapsUrl = orderMapsUrl(order);

    // Generar opciones ANTES del template para evitar backticks anidados
    const opcionesDomiciliario = ['', ...DOMICILIARIOS]
        .map(d => `<option value="${d}" ${saved.domiciliario === d ? 'selected' : ''}>${d || '— Sin asignar —'}</option>`)
        .join('');

    const itemsHTML = items.length > 0
        ? items.map(i => `
        <li>
            <strong>${escapeHtml(i.productTitle)}</strong> — $${Number(i.price).toLocaleString('es-CO')}
            ${i.quantity ? `<br><span class="item-detail"><strong>Cantidad:</strong> ${escapeHtml(i.quantity)}</span>` : ''}
            ${i.ingredients ? `<br><span class="item-detail">🍨 ${escapeHtml(i.ingredients)}</span>` : ''}
            ${i.iceCreamFlavor ? `<br><span class="item-detail">🍦 Helado: ${escapeHtml(i.iceCreamFlavor)}</span>` : ''}
            ${i.flavor ? `<br><span class="item-detail">🍓 Sabor: ${escapeHtml(i.flavor)}</span>` : ''}
            ${i.fruit ? `<br><span class="item-detail">🍌 Fruta: ${escapeHtml(i.fruit)}</span>` : ''}
            ${Array.isArray(i.additions) && i.additions.length ? `<br><span class="item-detail"> Adiciones: ${escapeHtml(i.additions.map(a => a?.name).join(', '))}</span>` : ''}
            ${i.juice ? `<br><span class="item-detail">🥤 Jugo: ${escapeHtml(i.juice)}</span>` : ''}
            ${i.toppings ? `<br><span class="item-detail">🍫 Toppings: ${escapeHtml(i.toppings)}</span>` : ''}
            ${i.sauces ? `<br><span class="item-detail">🍯 Salsa: ${escapeHtml(i.sauces)}</span>` : ''}
            ${i.notes ? `<br><span class="item-detail">📝 Porfavor Retirar: ${escapeHtml(i.notes)}</span>` : ''}
        </li>
    `).join('')
        : '<li>Sin detalle</li>';

    ticket.innerHTML = `
        <div class="ticket-header">
            <span class="ticket-number">🧾 #${escapeHtml(order.orderNumber)}${order.source === 'whatsapp' ? ' <span class="source-tag">WhatsApp</span>' : ''}${order.pickup ? ' <span class="source-tag pickup-tag">🏪 Recoge</span>' : ''}${order.replacesOrder ? ` <span class="replaces-tag">🔁 Reemplaza al #${escapeHtml(order.replacesOrder)}</span>` : ''}</span>
            <span class="ticket-date">${date}</span>
        </div>
        <span class="ready-chip" hidden></span>
        <div class="ticket-row">
            <span class="ticket-label">Cliente</span>
            <span class="ticket-value">${escapeHtml(order.customer)}</span>
        </div>
        <div class="ticket-row">
            <span class="ticket-label">Dirección</span>
            <span class="ticket-value">${order.pickup ? `<strong>${escapeHtml(order.customerAddress)}</strong>`
                : `<a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener">${escapeHtml(order.customerAddress)} 🗺️</a>`}</span>
        </div>
        ${order.customerApartmentTower ? `
        <div class="ticket-row">
            <span class="ticket-label">Torre</span>
            <span class="ticket-value">${escapeHtml(order.customerApartmentTower)}</span>
        </div>` : ''}
        ${order.customerApartmentUnit ? `
        <div class="ticket-row">
            <span class="ticket-label">Apto/Casa</span>
            <span class="ticket-value">${escapeHtml(order.customerApartmentUnit)}</span>
        </div>` : ''}
        <div class="ticket-row">
            <span class="ticket-label">Barrio</span>
            <span class="ticket-value">${escapeHtml(order.customerNeighborhood)}</span>
        </div>
        <div class="ticket-row">
            <span class="ticket-label">Teléfono</span>
            <span class="ticket-value">${escapeHtml(order.customerPhoneNumber)}${whatsappUrl(order.customerPhoneNumber)
                ? ` <a class="wa-link" href="${escapeHtml(whatsappUrl(order.customerPhoneNumber))}" target="_blank" rel="noopener">abrir WhatsApp 💬</a>` : ''}</span>
        </div>
        <div class="ticket-row">
            <span class="ticket-label">Pedido</span>
            <ul class="order-list">${itemsHTML}</ul>
        </div>
        <div class="ticket-row">
            <span class="ticket-label">Subtotal</span>
            <span class="ticket-value">$${Number(order.total).toLocaleString('es-CO')}</span>
        </div>
        <div class="ticket-row">
            <span class="ticket-label">Domiciliario</span>
            <select class="delivery-select">
                ${opcionesDomiciliario}
            </select>
        </div>
        <div class="ticket-row">
            <span class="ticket-label">Domicilio $</span>
            <input type="number" class="delivery-fee" placeholder="0" min="0" value="${escapeHtml(valorGuardado)}" />
        </div>
        <div class="ticket-row ticket-total-row">
            <span class="ticket-label"><strong>TOTAL</strong></span>
            <span class="ticket-value ticket-grand-total"><strong>$${totalConDomicilio.toLocaleString('es-CO')}</strong></span>
        </div>
        <div class="ticket-row">
            <span class="ticket-label">Método de pago</span>
            ${paymentMethodSelectHTML(order.paymentMethod)}
        </div>
        <div class="payment-band-slot">${paymentBandHTML(order, totalConDomicilio)}</div>
        <div class="ticket-actions">
            <button class="btn-cancel-ticket">🗑 Cancelar</button>
            ${processingOrders.has(order.orderNumber)
            ? `<button class="btn-print-ticket">🖨 Imprimir</button>`
            : `<button class="btn-in-progress-ticket">⏳ En Proceso</button>`
            }
        </div>
    `;

    ticket.querySelector('.btn-cancel-ticket').addEventListener('click', () => {
        pendingCancelOrder = order;
        cancelPopup.classList.add('visible');
    });

    const processBtn = ticket.querySelector('.btn-in-progress-ticket');

    if (processBtn) {
        processBtn.addEventListener('click', () => {
            processingOrders.add(order.orderNumber);
            renderOrders(currentOrders);
        });
    }

    const printBtn = ticket.querySelector('.btn-print-ticket');
    if (printBtn) {
        printBtn.addEventListener('click', () => {
            pendingPrintOrder = order;
            printPopup.classList.add('visible');
        });
    }

        // Event listeners para campos de domicilio
    const deliverySelect  = ticket.querySelector('.delivery-select');
    const deliveryFeeInput = ticket.querySelector('.delivery-fee');
    const grandTotalEl    = ticket.querySelector('.ticket-grand-total');

    function updateDelivery() {
        const domiciliario   = deliverySelect.value;
        const valorDomicilio = Number(deliveryFeeInput.value) || 0;
        deliveryData.set(order.orderNumber, { domiciliario, valorDomicilio });
        grandTotalEl.innerHTML = `<strong>$${(toNumber(order.total) + toNumber(valorDomicilio)).toLocaleString('es-CO')}</strong>`;
        renderPaymentBand(toNumber(order.total) + toNumber(valorDomicilio));
    }

    // Franja de pago: avisos y botones; nada de esto toca el botón de imprimir.
    const bandSlot = ticket.querySelector('.payment-band-slot');
    function renderPaymentBand(totalNow) {
        bandSlot.innerHTML = paymentBandHTML(order, totalNow);
        const input = bandSlot.querySelector('.pay-with-input');
        input?.addEventListener('input', () => payDrafts.set(order.orderNumber, input.value));
        bandSlot.querySelector('.pay-save-change')?.addEventListener('click', (e) => {
            const paysWith = Math.round(Number(input.value));
            if (!(paysWith > 0)) { alert('Escribe con cuánto paga, o toca "Completos".'); return; }
            payDrafts.delete(order.orderNumber);
            savePaymentCheck(order, { 'paymentCheck.paysWith': paysWith,
                'paymentCheck.changeBy': auth.currentUser?.email ?? 'personal' }, e.currentTarget);
        });
        bandSlot.querySelector('.pay-exact')?.addEventListener('click', (e) => {
            payDrafts.delete(order.orderNumber);
            savePaymentCheck(order, { 'paymentCheck.paysWith': 0,
                'paymentCheck.changeBy': auth.currentUser?.email ?? 'personal' }, e.currentTarget);
        });
        bandSlot.querySelector('.pay-edit-change')?.addEventListener('click', (e) => {
            savePaymentCheck(order, { 'paymentCheck.paysWith': null }, e.currentTarget);
        });
        bandSlot.querySelector('.pay-validate')?.addEventListener('click', (e) => {
            const email = auth.currentUser?.email;
            if (!email) { alert('Inicia sesión para validar.'); return; }
            if (!confirm(`¿Ya revisaste en el banco que llegó la transferencia del pedido #${order.orderNumber}?\n\nQuedará validado a nombre de ${email}.`)) return;
            savePaymentCheck(order, { 'paymentCheck.receipt': 'validado',
                'paymentCheck.validatedBy': email,
                'paymentCheck.validatedAt': serverTimestamp() }, e.currentTarget);
        });
    }

    deliverySelect.addEventListener('change', updateDelivery);
    ticket.querySelector('.payment-method-select')
        .addEventListener('change', (e) => updatePaymentMethod(order, e.target));
    deliveryFeeInput.addEventListener('input', updateDelivery);

    // Sincroniza deliveryData con lo que se ve en pantalla desde el primer render —
    // si no, un empleado que imprime sin tocar el campo prellenado mandaría $0 de domicilio.
    updateDelivery();

    return ticket;
}

// ─── Urgentes ──────────────────────────────────────────────────────────────────

function checkUrgentOrders() {
    document.querySelectorAll('.ticket').forEach(ticket => {
        const minutesElapsed = (Date.now() - new Date(ticket.dataset.createdAt).getTime()) / 60000;
        ticket.classList.toggle('urgent', minutesElapsed >= 20);
    });
}

setInterval(checkUrgentOrders, 30000);

// ─── Búsqueda ──────────────────────────────────────────────────────────────────

document.getElementById('search-input').addEventListener('input', function () {
    const query = this.value.trim().toLowerCase();

    document.querySelectorAll('.ticket').forEach(ticket => {
        const orderNumber = ticket.querySelector('.ticket-number')?.textContent?.toLowerCase() ?? '';
        ticket.style.display = (!query || orderNumber.includes(query)) ? '' : 'none';
    });

    const hasVisible = [...document.querySelectorAll('.ticket')].some(t => t.style.display !== 'none');
    noOrders.style.display = hasVisible ? 'none' : 'block';
    noOrders.textContent = query
        ? `No se encontró la comanda "${query.toUpperCase()}".`
        : 'No hay pedidos activos.';
});
