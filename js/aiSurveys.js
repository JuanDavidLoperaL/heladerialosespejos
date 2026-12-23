import { db } from "./firebase.js";
import { escapeHtml, toNumber } from "./safeHtml.js";
import { QUESTIONS, GENERAL } from "./surveyQuestions.js";
import { collection, onSnapshot } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

// Encuestas IA: respuestas del grupo que prueba el WhatsApp con IA (whatsappSurveys, las
// escribe la Cloud Function whatsappSurvey).
const root = document.getElementById('surveys-root');
const $ = (id) => root.querySelector(`#${id}`);
const millis = (t) => t?.toMillis?.() ?? 0;

const oneDecimal = (n) => n.toLocaleString('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const stop = onSnapshot(collection(db, 'whatsappSurveys'), (snap) => {
    render(snap.docs.map(d => d.data({ serverTimestamps: 'estimate' })));
}, (error) => {
    console.error('No se pudieron leer las encuestas', error);
    $('surveys-count').hidden = true;
    $('surveys-error').textContent = 'No se pudieron cargar las encuestas. Recarga la página; si sigue igual, avísale al administrador.';
    $('surveys-error').hidden = false;
});

// El dashboard reemplaza el contenido al cambiar de sección: ahí se suelta el listener.
const observer = new MutationObserver(() => {
    if (root.isConnected) return;
    observer.disconnect();
    stop();
});
observer.observe(document.getElementById('content-frame') ?? document.body, { childList: true });

function averageHtml({ key, label, note }, answers, main) {
    const average = answers.reduce((sum, a) => sum + toNumber(a.scores?.[key]), 0) / answers.length;
    return `<div class="surveys-average${main ? ' surveys-average-main chats-green' : ''}"><span>${label}</span>
        <strong>${oneDecimal(average)}${main ? '<small> de 10</small>' : ''}</strong>${note ? `<small>${note}</small>` : ''}</div>`;
}

function answerHtml(a) {
    const when = new Date(millis(a.answeredAt)).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    const comment = (title, text) => `<p><strong>${title}</strong> ${text ? `<span class="surveys-comment">${escapeHtml(text)}</span>` : '<span class="chat-row-time">No escribió nada</span>'}</p>`;
    return `<div class="chat-row"><div class="chat-row-main surveys-answer">
        <p class="chat-row-name">${escapeHtml(a.name)}
            <span class="chat-badge chats-green">General: ${toNumber(a.scores?.general)}</span></p>
        <p class="chat-row-time">Pedido #${escapeHtml(a.orderNumber)}${a.test ? ' (de prueba)' : ''} · ${escapeHtml(when)}</p>
        <p>${QUESTIONS.map(q => `${q.label} ${toNumber(a.scores?.[q.key])}`).join(' · ')}</p>
        ${comment('Le gustó:', a.liked)}
        ${comment('Por mejorar:', a.improve)}
    </div></div>`;
}

function render(surveys) {
    if (!root.isConnected) return;
    const answers = surveys.filter(s => s.answeredAt).sort((a, b) => millis(b.answeredAt) - millis(a.answeredAt));
    const waiting = surveys.filter(s => !s.answeredAt).sort((a, b) => millis(b.sentAt) - millis(a.sentAt));
    const names = [...new Set(waiting.map(s => s.testerName || `+${s.waId}`))];
    $('surveys-count').textContent = surveys.length === 0
        ? 'Todavía no se ha mandado ninguna encuesta.'
        : `Respondidas: ${answers.length} de ${surveys.length}.` + (names.length ? ` Falta que respondan: ${names.join(', ')}.` : '');
    $('surveys-averages').hidden = answers.length === 0;
    $('surveys-averages').innerHTML = answers.length === 0 ? ''
        : averageHtml(GENERAL, answers, true) + QUESTIONS.map(q => averageHtml(q, answers)).join('');
    $('surveys-list').innerHTML = answers.map(answerHtml).join('');
}
