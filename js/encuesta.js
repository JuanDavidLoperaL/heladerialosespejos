import { app } from "./firebase.js";
import { QUESTIONS, GENERAL } from "./surveyQuestions.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-functions.js";

// Encuesta para quienes prueban el WhatsApp con IA. El enlace que manda el bot trae después
// del "#" una clave que sirve para una sola respuesta (Cloud Function whatsappSurvey).
const survey = httpsCallable(getFunctions(app, 'us-central1'), 'whatsappSurvey');
const token = location.hash.slice(1);
const $ = (id) => document.getElementById(id);
const form = $('survey-form');
const all = [...QUESTIONS, GENERAL];

const THANKS = '¡Muchas gracias! 💙 Ya nos llegó tu respuesta.';
const ALREADY = 'Ya habías respondido esta encuesta. ¡Muchas gracias! 💙';
const BAD_LINK = 'Este enlace no es válido. Ábrelo otra vez desde el mensaje de WhatsApp.';

function showStatus(text) {
    form.hidden = true;
    $('survey-status').textContent = text;
    $('survey-status').hidden = false;
    window.scrollTo(0, 0);
}

function showError(text) {
    $('survey-error').textContent = text;
    $('survey-error').hidden = !text;
}

const scaleHtml = ({ key, text, ends }) => `<fieldset id="q-${key}">
    <legend>${text}</legend>
    <div class="survey-scale">${Array.from({ length: 11 }, (_, n) =>
        `<label><input type="radio" name="${key}" value="${n}"><span>${n}</span></label>`).join('')}</div>
    <div class="survey-ends"><span>${ends[0]}</span><span>${ends[1]}</span></div>
</fieldset>`;

$('survey-scores').innerHTML = QUESTIONS.map(scaleHtml).join('');
$('survey-general').innerHTML = scaleHtml(GENERAL);
form.addEventListener('input', () => showError(''));

form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = $('survey-name').value.trim();
    if (!name) {
        showError('Escribe tu nombre.');
        $('survey-name').focus();
        return;
    }
    const data = new FormData(form);
    const missing = all.find(q => data.get(q.key) === null);
    if (missing) {
        showError(`Te falta calificar: ${missing.text}`);
        $(`q-${missing.key}`).querySelector('input').focus();
        return;
    }
    const button = $('survey-send');
    button.disabled = true;
    button.textContent = 'Enviando…';
    try {
        await survey({
            token,
            answer: {
                name,
                scores: Object.fromEntries(all.map(q => [q.key, Number(data.get(q.key))])),
                liked: $('survey-liked').value,
                improve: $('survey-improve').value,
            },
        });
        showStatus(THANKS);
    } catch (error) {
        console.error('No se pudo enviar la encuesta', error);
        if (error.code === 'functions/already-exists') showStatus(ALREADY);
        else showError('No se pudo enviar. Revisa el internet e intenta otra vez: lo que escribiste sigue aquí.');
    } finally {
        button.disabled = false;
        button.textContent = 'Enviar';
    }
});

async function start() {
    if (!/^[a-f0-9]{32}$/.test(token)) {
        showStatus(BAD_LINK);
        return;
    }
    try {
        const { orderNumber, answered } = (await survey({ token })).data;
        if (answered) {
            showStatus(ALREADY);
            return;
        }
        $('survey-order').value = orderNumber;
        $('survey-status').hidden = true;
        form.hidden = false;
    } catch (error) {
        console.error('No se pudo abrir la encuesta', error);
        showStatus(error.code === 'functions/not-found' ? BAD_LINK
            : 'No se pudo abrir la encuesta. Revisa el internet y recarga la página.');
    }
}
start();
