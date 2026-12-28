import { db } from "./firebase.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { loadCatalogWithCache } from "./catalog.js";
import { getTraining, getProgress, saveProgress, saveTraining, uploadTrainingVideo, deleteTrainingVideoFile, newVideoId } from "./trainingData.js";

// ── Preguntas borrador (genéricas, NO vienen del contenido real del video) ─────
// Sirven como punto de partida para que el admin las corrija antes de publicar.
const DRAFT_QUESTIONS = {
    helado: [
        {
            question: '¿Qué se debe hacer con la cuchara para bolear antes de sacar cada bola de helado?',
            options: [
                'Enjuagarla en agua limpia y fría',
                'Golpearla contra el mesón',
                'Guardarla en el congelador entre cliente y cliente',
                'No es necesario hacer nada'
            ],
            correctIndex: 0
        },
        {
            question: '¿Por qué es importante formar bolas de tamaño parejo?',
            options: [
                'Para que el pedido se vea igual sin importar quién lo prepare, y sea justo en cantidad para el cliente',
                'Porque así el helado se derrite más rápido',
                'Es solo por estética, el tamaño real no importa',
                'Para usar siempre menos helado del que pide el cliente'
            ],
            correctIndex: 0
        },
        {
            question: 'Antes de tocar el helado o los envases, ¿qué debes hacer?',
            options: [
                'Lavarte las manos y usar los implementos de higiene indicados',
                'Nada, se puede tocar directamente',
                'Solo lavarte las manos si se ven sucias',
                'Usar la misma cuchara para todos los sabores sin lavarla'
            ],
            correctIndex: 0
        },
        {
            question: 'Si se te cae un pedazo de helado en el mesón mientras preparas la bola, ¿qué debes hacer?',
            options: [
                'Desecharlo y limpiar el mesón; nunca volver a usar ese helado',
                'Volver a ponerlo en el envase del helado',
                'Dárselo igual al cliente',
                'Dejarlo ahí y seguir trabajando'
            ],
            correctIndex: 0
        },
        {
            question: '¿Qué debes revisar del envase de helado antes de empezar a bolear?',
            options: [
                'Que esté bien identificado con el sabor correcto y en buen estado',
                'Solo la fecha, nada más',
                'No es necesario revisar nada',
                'Que esté completamente lleno'
            ],
            correctIndex: 0
        }
    ]
};

// ── Referencias al DOM ────────────────────────────────────────────────────────
const categorySelect     = document.getElementById('tm-category-select');
const contentCard         = document.getElementById('tm-content-card');

const videosList             = document.getElementById('tm-videos-list');
const videoLabelInput        = document.getElementById('tm-video-label-input');
const videoInput            = document.getElementById('tm-video-input');
const uploadVideoBtn         = document.getElementById('tm-upload-video-btn');

const draftBtn               = document.getElementById('tm-draft-questions-btn');
const draftWarning            = document.getElementById('tm-draft-warning');
const questionsList            = document.getElementById('tm-questions-list');
const addQuestionBtn            = document.getElementById('tm-add-question-btn');
const saveQuestionsBtn           = document.getElementById('tm-save-questions-btn');
const previewLink                 = document.getElementById('tm-preview-link');

// ── Toast / modal de estado (mismas clases que flyerManagement) ────────────────
function showToast(msg, type = 'success') {
    const t = document.getElementById('tm-toast');
    if (!t) return;
    t.textContent = msg;
    t.className = `fly-toast fly-visible fly-${type}`;
    clearTimeout(t._tid);
    t._tid = setTimeout(() => { t.className = 'fly-toast'; }, 3200);
}

function showStatus(state, message, showProgress = false) {
    const overlay      = document.getElementById('tm-status-modal');
    const icon         = document.getElementById('tm-status-icon');
    const text         = document.getElementById('tm-status-text');
    const closeBtn      = document.getElementById('tm-status-close-btn');
    const progressWrap   = document.getElementById('tm-upload-progress');
    if (!overlay) return;
    const icons = { loading: '⏳', success: '✅', error: '❌' };
    icon.textContent = icons[state] || '';
    text.textContent = message;
    closeBtn.style.display = state === 'loading' ? 'none' : 'block';
    progressWrap.style.display = showProgress ? 'block' : 'none';
    if (showProgress) setUploadProgress(0);
    overlay.style.display = 'flex';
}

function setUploadProgress(pct) {
    const fill = document.getElementById('tm-upload-progress-fill');
    const pctText = document.getElementById('tm-upload-progress-pct');
    const rounded = Math.max(0, Math.min(100, Math.round(pct)));
    if (fill) fill.style.width = `${rounded}%`;
    if (pctText) pctText.textContent = `${rounded}%`;
}

function hideStatus() {
    const overlay = document.getElementById('tm-status-modal');
    if (overlay) overlay.style.display = 'none';
}

document.getElementById('tm-status-close-btn')?.addEventListener('click', hideStatus);

// ── Estado en memoria de la categoría seleccionada ──────────────────────────────
let selectedKey   = null;
let selectedTitle = '';
let currentVideos = []; // [{ id, url, label }]
let currentQuestions = []; // [{ question, options: [4 strings], correctIndex }]

function renderVideosList() {
    if (currentVideos.length === 0) {
        videosList.innerHTML = '<p class="tm-no-videos">Todavía no hay videos para esta categoría. Agrega el primero abajo.</p>';
        return;
    }

    videosList.innerHTML = currentVideos.map((v, vi) => `
        <div class="tm-video-item">
            <div class="tm-video-item-header">
                <span class="tm-video-item-label">${vi + 1}. ${escapeAttr(v.label || 'Sin nombre')}</span>
                <button type="button" class="tm-remove-question-btn" data-remove-video="${v.id}">🗑 Eliminar</button>
            </div>
            <video src="${v.url}" controls preload="metadata"></video>
        </div>
    `).join('');

    videosList.querySelectorAll('[data-remove-video]').forEach(btn => {
        btn.addEventListener('click', async () => {
            const videoId = btn.dataset.removeVideo;
            if (!confirm('¿Eliminar este video? Las colaboradoras que ya lo vieron no se ven afectadas retroactivamente.')) return;
            btn.disabled = true;
            try {
                await deleteTrainingVideoFile(selectedKey, videoId);
                currentVideos = currentVideos.filter(v => v.id !== videoId);
                await saveTraining(selectedKey, { videos: currentVideos, questions: currentQuestions });
                renderVideosList();
                showToast('Video eliminado.');
                renderTeamProgress();
            } catch (e) {
                console.error('Error eliminando el video:', e);
                showToast('No se pudo eliminar el video.', 'error');
                btn.disabled = false;
            }
        });
    });
}

function renderQuestions() {
    questionsList.innerHTML = currentQuestions.map((q, qi) => `
        <div class="tm-question-card" data-qi="${qi}">
            <div class="tm-question-card-header">
                <strong>Pregunta ${qi + 1}</strong>
                <button type="button" class="tm-remove-question-btn" data-remove="${qi}">🗑 Eliminar</button>
            </div>
            <input type="text" class="tm-question-text-input" data-qtext="${qi}"
                   placeholder="Escribe la pregunta..." value="${escapeAttr(q.question)}">
            ${q.options.map((opt, oi) => `
                <div class="tm-option-row">
                    <input type="radio" name="tm-correct-${qi}" value="${oi}" ${q.correctIndex === oi ? 'checked' : ''} data-correct="${qi}:${oi}">
                    <input type="text" data-option="${qi}:${oi}" placeholder="Opción ${oi + 1}" value="${escapeAttr(opt)}">
                </div>
            `).join('')}
            <div class="tm-option-hint">Marca con el círculo cuál opción es la correcta.</div>
        </div>
    `).join('') || '<p class="field-hint">Todavía no hay preguntas. Agrega la primera con el botón de abajo.</p>';

    questionsList.querySelectorAll('[data-qtext]').forEach(input => {
        input.addEventListener('input', () => {
            currentQuestions[parseInt(input.dataset.qtext, 10)].question = input.value;
        });
    });

    questionsList.querySelectorAll('[data-option]').forEach(input => {
        input.addEventListener('input', () => {
            const [qi, oi] = input.dataset.option.split(':').map(Number);
            currentQuestions[qi].options[oi] = input.value;
        });
    });

    questionsList.querySelectorAll('[data-correct]').forEach(input => {
        input.addEventListener('change', () => {
            const [qi, oi] = input.dataset.correct.split(':').map(Number);
            currentQuestions[qi].correctIndex = oi;
        });
    });

    questionsList.querySelectorAll('[data-remove]').forEach(btn => {
        btn.addEventListener('click', () => {
            currentQuestions.splice(parseInt(btn.dataset.remove, 10), 1);
            renderQuestions();
        });
    });
}

function escapeAttr(str) {
    return (str || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

async function loadCategoryContent(key, title) {
    selectedKey = key;
    selectedTitle = title;
    contentCard.style.display = 'block';
    previewLink.href = `training.html?cat=${encodeURIComponent(key)}&title=${encodeURIComponent(title)}`;

    let training = null;
    try {
        training = await getTraining(key);
    } catch (e) {
        console.error('Error cargando entrenamiento de la categoría:', e);
    }

    currentVideos = (training?.videos || []).map(v => ({ ...v }));
    currentQuestions = (training?.questions || []).map(q => ({ ...q, options: [...q.options] }));

    renderVideosList();
    renderQuestions();
    draftWarning.style.display = 'none';

    const hasDraft = !!DRAFT_QUESTIONS[key];
    draftBtn.style.display = (hasDraft && currentQuestions.length === 0) ? 'inline-block' : 'none';
}

async function populateCategories() {
    try {
        const { categoryData } = await loadCatalogWithCache();
        const entries = Object.entries(categoryData).filter(([, cat]) => cat.title);

        if (entries.length === 0) {
            categorySelect.innerHTML = '<option value="">No hay categorías en el catálogo.</option>';
            return;
        }

        categorySelect.innerHTML = '<option value="">Selecciona...</option>' +
            entries.map(([key, cat]) => `<option value="${key}">${cat.title}</option>`).join('');

    } catch (e) {
        console.error('Error cargando categorías:', e);
        categorySelect.innerHTML = '<option value="">Error al cargar categorías</option>';
    }
}

categorySelect.addEventListener('change', () => {
    const key = categorySelect.value;
    if (!key) {
        contentCard.style.display = 'none';
        return;
    }
    const title = categorySelect.options[categorySelect.selectedIndex].textContent;
    loadCategoryContent(key, title);
});

draftBtn.addEventListener('click', () => {
    const draft = DRAFT_QUESTIONS[selectedKey];
    if (!draft) return;
    currentQuestions = draft.map(q => ({ ...q, options: [...q.options] }));
    draftWarning.style.display = 'block';
    renderQuestions();
});

addQuestionBtn.addEventListener('click', () => {
    currentQuestions.push({ question: '', options: ['', '', '', ''], correctIndex: 0 });
    renderQuestions();
});

uploadVideoBtn.addEventListener('click', async () => {
    if (!selectedKey) return;
    const file = videoInput.files?.[0];
    if (!file) {
        showToast('Selecciona primero un video.', 'error');
        return;
    }
    const label = videoLabelInput.value.trim();
    if (!label) {
        showToast('Escribe un nombre para el video.', 'error');
        return;
    }

    showStatus('loading', 'Subiendo video...', true);
    uploadVideoBtn.disabled = true;

    try {
        const videoId = newVideoId();
        const url = await uploadTrainingVideo(selectedKey, videoId, file, (pct) => {
            setUploadProgress(pct);
            const text = document.getElementById('tm-status-text');
            if (text) text.textContent = pct < 100 ? 'Subiendo video, no cierres esta ventana...' : 'Procesando...';
        });
        currentVideos = [...currentVideos, { id: videoId, url, label }];
        renderVideosList();
        await saveTraining(selectedKey, { videos: currentVideos, questions: currentQuestions });
        videoInput.value = '';
        videoLabelInput.value = '';

        const revokedCount = await revokeApprovalsForNewVideo(selectedKey);
        const revokedMsg = revokedCount > 0
            ? ` Como ya había gente aprobada, se le pidió a ${revokedCount} persona${revokedCount > 1 ? 's' : ''} que vea este video nuevo y repita el examen.`
            : '';
        showStatus('success', `¡Listo! El video se subió y ya quedó guardado. Puedes continuar.${revokedMsg}`);
        renderTeamProgress();
    } catch (e) {
        console.error('Error subiendo el video:', e);
        showStatus('error', `Ocurrió un error al subir el video: ${e.message || e.code || 'error desconocido'}`);
    } finally {
        uploadVideoBtn.disabled = false;
    }
});

// Si se agrega un video a una categoría, quien ya la había aprobado nunca vio ese video:
// le quitamos el "Aprobado" para que lo vea y repita el examen. Los videos que ya vio antes
// se mantienen marcados (solo le falta el nuevo).
async function revokeApprovalsForNewVideo(categoryKey) {
    const emails = await loadTeamMembers();
    let revoked = 0;

    await Promise.all(emails.map(async (email) => {
        const p = await getProgress(email, categoryKey).catch(() => null);
        if (p?.examPassed) {
            revoked++;
            await saveProgress(email, categoryKey, { examPassed: false }).catch(err =>
                console.error(`Error actualizando aprobación de ${email}:`, err)
            );
        }
    }));

    return revoked;
}

saveQuestionsBtn.addEventListener('click', async () => {
    if (!selectedKey) return;

    if (currentQuestions.length === 0) {
        showToast('Agrega al menos una pregunta antes de guardar.', 'error');
        return;
    }

    for (let i = 0; i < currentQuestions.length; i++) {
        const q = currentQuestions[i];
        if (!q.question.trim() || q.options.some(o => !o.trim())) {
            showToast(`Completa el texto y las 4 opciones de la pregunta ${i + 1}.`, 'error');
            return;
        }
    }

    saveQuestionsBtn.disabled = true;
    saveQuestionsBtn.textContent = 'Guardando...';

    try {
        await saveTraining(selectedKey, { videos: currentVideos, questions: currentQuestions });
        showToast('Preguntas guardadas correctamente.');
        renderTeamProgress();
    } catch (e) {
        console.error('Error guardando las preguntas:', e);
        showToast('No se pudieron guardar las preguntas.', 'error');
    } finally {
        saveQuestionsBtn.disabled = false;
        saveQuestionsBtn.textContent = '💾 Guardar preguntas';
    }
});

// ── Progreso del equipo (matriz empleado × categoría) ───────────────────────────
async function loadTeamMembers() {
    try {
        const snap = await getDoc(doc(db, 'config', 'userRoles'));
        const users = snap.data()?.users ?? [];
        return users.map(u => u.email).filter(Boolean).sort();
    } catch (e) {
        console.error('Error cargando la lista de usuarios:', e);
        return [];
    }
}

async function loadTrainedCategories() {
    const { categoryData } = await loadCatalogWithCache();
    const entries = Object.entries(categoryData).filter(([, cat]) => cat.title);

    const trainingByKey = await Promise.all(
        entries.map(([key]) => getTraining(key).catch(() => null))
    );

    return entries
        .map(([key, cat], i) => ({ key, title: cat.title, training: trainingByKey[i] }))
        .filter(c => c.training && (c.training.videos || []).length > 0);
}

async function renderTeamProgress() {
    const wrap = document.getElementById('tm-progress-wrap');
    if (!wrap) return;

    const [emails, trainedCategories] = await Promise.all([loadTeamMembers(), loadTrainedCategories()]);

    if (trainedCategories.length === 0) {
        wrap.innerHTML = '<p class="field-hint">Todavía no hay ninguna categoría con video y preguntas cargadas.</p>';
        return;
    }

    if (emails.length === 0) {
        wrap.innerHTML = '<p class="field-hint">No se encontró la lista de usuarios (config/userRoles).</p>';
        return;
    }

    const progressMatrix = await Promise.all(
        emails.map(email => Promise.all(
            trainedCategories.map(c => getProgress(email, c.key).catch(() => null))
        ))
    );

    const rowsHTML = emails.map((email, ei) => {
        const rowProgress = progressMatrix[ei];
        const passedCount = rowProgress.filter(p => p?.examPassed).length;
        const cells = rowProgress.map(p => {
            const cell = p?.examPassed ? `✅ ${Math.round(p.bestScore || 0)}%` : ((p?.watchedVideoIds || []).length > 0 ? '📝' : '⏳');
            return `<td>${cell}</td>`;
        }).join('');
        return `
            <tr>
                <td class="tm-progress-email">${email}</td>
                ${cells}
                <td class="tm-progress-total">${passedCount}/${trainedCategories.length}</td>
            </tr>
        `;
    }).join('');

    wrap.innerHTML = `
        <div class="tm-progress-scroll">
            <table class="tm-progress-table">
                <thead>
                    <tr>
                        <th>Empleado</th>
                        ${trainedCategories.map(c => `<th>${c.title}</th>`).join('')}
                        <th>Total</th>
                    </tr>
                </thead>
                <tbody>${rowsHTML}</tbody>
            </table>
        </div>
    `;
}

populateCategories();
renderTeamProgress();
