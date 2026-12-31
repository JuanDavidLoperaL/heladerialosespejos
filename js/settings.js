// Configuración (solo admin): prende o apaga la alarma de Ver pedidos en todos los
// computadores. Vive en config/orderAlarm; las reglas solo dejan escribirla al admin.
import { db, auth } from "./firebase.js";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { isEnabled, testAlarmSound } from "./orderAlarm.js";
import { logError } from "./logger.js";
import { formatDate } from "./utils.js";

const alarmDoc = doc(db, 'config', 'orderAlarm');
const alarmSwitch = document.getElementById('alarm-switch');
const status = document.getElementById('alarm-status');

function paint(settings) {
    const on = isEnabled(settings);
    alarmSwitch.setAttribute('aria-checked', String(on));
    alarmSwitch.disabled = false;
    status.classList.toggle('off', !on);
    const when = settings?.updatedAt?.toDate?.() ?? settings?.updatedAt;
    status.textContent = (on ? 'Encendida' : 'Apagada')
        + (settings?.updatedBy ? ` · la cambió ${settings.updatedBy}${when ? ` (${formatDate(when)})` : ''}` : '');
}

async function refresh() {
    try {
        paint((await getDoc(alarmDoc)).data());
    } catch (error) {
        logError('settings', error);
        status.textContent = 'No se pudo leer la configuración. La alarma sigue encendida.';
    }
}

alarmSwitch.addEventListener('click', async () => {
    const enabled = alarmSwitch.getAttribute('aria-checked') !== 'true';
    alarmSwitch.disabled = true;
    try {
        await setDoc(alarmDoc, { enabled, updatedBy: auth.currentUser.email, updatedAt: serverTimestamp() });
        await refresh();
    } catch (error) {
        logError('settings', error);
        alarmSwitch.disabled = false;
        alert('No se pudo guardar el cambio. Intenta de nuevo.');
    }
});

document.getElementById('alarm-test').addEventListener('click', testAlarmSound);

refresh();
