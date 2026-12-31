import { escapeHtml } from "./safeHtml.js";

// Categorías de gasto disponibles en todo el sistema (financialReporting.js las usa para
// clasificar cada gasto al registrarlo; analyticsV2.js las usa para agrupar el
// desglose de gastos por categoría).
export const GASTO_CATEGORIAS = [
    'Nómina', 
    'Frutas',
    'Helados',
    'Lacteos',
    'Aseo',
    'Comidas y Bebidas',
    'Ahorros',
    'Papelería y oficina',
    'Materia prima',
    'Empaques y desechables',
    'Publicidad y marketing',
    'Mantenimiento y reparaciones',
    'Transporte y domicilios',
    'Impuestos y contabilidad',
    'Dotación y uniformes',
    'Seguros',
    'Tecnología y software',
    'Servicios públicos',
    'Arriendo',
    'Otros'
];
export const GASTO_CATEGORIA_DEFAULT = 'Otros';

// Métodos de pago que puede elegir el cliente (script.js) y que el personal puede
// corregir en "Ver pedidos" y "Pedidos en proceso". En "Pedidos completados" es solo lectura.
export const PAYMENT_METHODS = ['Efectivo', 'Transferencia'];

// <select> con los métodos de pago. Si el pedido trae un valor que no está en la lista
// (pedidos viejos o "—"), se muestra igual para no cambiarlo sin querer.
export function paymentMethodSelectHTML(current) {
    const options = PAYMENT_METHODS.includes(current) ? PAYMENT_METHODS : [current, ...PAYMENT_METHODS];
    return `<select class="payment-method-select">${options
        .map(m => `<option value="${escapeHtml(m)}" ${m === current ? 'selected' : ''}>${escapeHtml(m)}</option>`)
        .join('')}</select>`;
}


export function todayString() {
    return new Intl.DateTimeFormat('es-CO', {
        timeZone: 'America/Bogota',
        day:   '2-digit',
        month: '2-digit',
        year:  'numeric'
    }).format(new Date()).split('/').reverse().join('-');
}

export function formatDate(date) {
    return new Intl.DateTimeFormat('es-CO', {
        timeZone: 'America/Bogota',
        day:    '2-digit',
        month:  '2-digit',
        year:   'numeric',
        hour:   '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true
    }).format(date);
}

export function timeString() {
    return new Intl.DateTimeFormat('es-CO', {
        timeZone: 'America/Bogota',
        hour:   '2-digit',
        minute: '2-digit',
        hour12: true
    }).format(new Date());
}

// Cierre de fin de año: sin pedidos desde el 31 de diciembre; se quita solo el 2 de enero de
// 2027. El servidor también los rechaza (firestore.rules y holidayBreak.ts de functions).
export function isOnBreak(now = Date.now()) {
    return now >= Date.parse('2026-12-31T16:30:00-05:00') && now < Date.parse('2027-01-02T00:00:00-05:00');
}

export function isBeforeOpening() {
    const hour = parseInt(
        new Intl.DateTimeFormat('es-CO', {
            timeZone: 'America/Bogota',
            hour:   '2-digit',
            hour12: false
        }).format(new Date()),
        10
    );
    return hour < 12;
}

export function isAfterClosing() {
    const parts = new Intl.DateTimeFormat('es-CO', {
        timeZone: 'America/Bogota',
        hour:   '2-digit',
        minute: '2-digit',
        hour12: false
    }).formatToParts(new Date());
    const hour   = parseInt(parts.find(p => p.type === 'hour').value,   10);
    const minute = parseInt(parts.find(p => p.type === 'minute').value, 10);
    return hour > 19 || (hour === 19 && minute >= 40);
}

export function isValidColombianPhone(phone) {
    const regex = /^(?:\+57)?[ -]?(3[0-9]{2}|60[1-8])[ -]?[0-9]{3}[ -]?[0-9]{4}$/;
    return regex.test(phone);
}

export function showFeedback(message, type) {
    const existing = document.querySelector('.order-feedback');
    if (existing) existing.remove();

    const feedback = document.createElement('div');
    feedback.className = `order-feedback ${type}`;
    feedback.textContent = message;
    document.body.appendChild(feedback);

    setTimeout(() => {
        if (document.body.contains(feedback)) document.body.removeChild(feedback);
    }, 3000);
}