import { auth } from "./firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import { getTraining, getProgress, saveProgress, markVideoWatched, PASS_SCORE } from "./trainingData.js";

const params = new URLSearchParams(location.search);
const categoryKey   = params.get('cat');
const categoryTitle = params.get('title') || 'Categoría';

// ── Referencias al DOM ───────────────────────────────────────────────────────
const backBtn        = document.getElementById('tr-back-btn');
const errorBackBtn    = document.getElementById('tr-error-back-btn');
const titleEl         = document.getElementById('tr-category-title');

const loadingState    = document.getElementById('tr-loading-state');
const errorState      = document.getElementById('tr-error-state');
const videoView        = document.getElementById('tr-video-view');
const examView          = document.getElementById('tr-exam-view');
const resultView         = document.getElementById('tr-result-view');

const passedBanner     = document.getElementById('tr-passed-banner');
const bestScoreEl      = document.getElementById('tr-best-score');
const rewatchBanner     = document.getElementById('tr-rewatch-banner');

const videosListEl        = document.getElementById('tr-videos-list');
const videoStatusIcon    = document.getElementById('tr-video-status-icon');
const videoStatusText    = document.getElementById('tr-video-status-text');
const startExamBtn        = document.getElementById('tr-start-exam-btn');

const examProgressBar    = document.getElementById('tr-exam-progress-bar');
const examCounter         = document.getElementById('tr-exam-counter');
const questionTextEl      = document.getElementById('tr-question-text');
const optionsEl            = document.getElementById('tr-options');
const prevBtn              = document.getElementById('tr-exam-prev-btn');
const nextBtn              = document.getElementById('tr-exam-next-btn');

const resultIcon    = document.getElementById('tr-result-icon');
const resultTitle   = document.getElementById('tr-result-title');
const resultScore   = document.getElementById('tr-result-score');
const resultMessage = document.getElementById('tr-result-message');
const resultBtn      = document.getElementById('tr-result-btn');

titleEl.textContent = categoryTitle;

function goBack() {
    if (history.length > 1) history.back();
    else window.location.href = 'dashboard.html';
}
backBtn.addEventListener('click', goBack);
errorBackBtn.addEventListener('click', goBack);

// ── Estado de los videos (una categoría puede tener varios) ────────────────────
// videoStates: videoId -> { maxTimeReached, unlocked, el, badgeEl }
let videoStates = new Map();
let userEmail   = null;

function updateOverallStatus() {
    const total   = videoStates.size;
    const watched = [...videoStates.values()].filter(s => s.unlocked).length;

    const allWatched = total > 0 && watched === total;

    if (allWatched) {
        videoStatusIcon.textContent = '✅';
        videoStatusText.textContent = 'Viste todos los videos completos. Ya puedes presentar el examen.';
        startExamBtn.disabled = false;
        startExamBtn.textContent = '📝 Presentar Examen';
        rewatchBanner.style.display = 'none';
    } else {
        videoStatusIcon.textContent = '▶️';
        videoStatusText.textContent = total > 1
            ? `Viste ${watched} de ${total} videos completos. Míralos todos para desbloquear el examen.`
            : 'Mira el video completo para poder presentar el examen.';
        startExamBtn.disabled = true;
        startExamBtn.textContent = '🔒 Ver todos los videos para desbloquear el examen';
    }
}

function unlockVideo(videoId, persist = true) {
    const state = videoStates.get(videoId);
    if (!state || state.unlocked) return;
    state.unlocked = true;
    if (state.badgeEl) {
        state.badgeEl.textContent = '✅ Visto completo';
        state.badgeEl.classList.add('watched');
    }
    if (persist && userEmail) {
        markVideoWatched(userEmail, categoryKey, videoId).catch(err =>
            console.error('Error guardando avance del video:', err)
        );
    }
    updateOverallStatus();
}

function lockAllVideos() {
    videoStates.forEach((state, videoId) => {
        state.unlocked = false;
        state.maxTimeReached = 0;
        if (state.el) state.el.currentTime = 0;
        if (state.badgeEl) {
            state.badgeEl.textContent = '▶️ Pendiente';
            state.badgeEl.classList.remove('watched');
        }
    });
    updateOverallStatus();
    if (userEmail) {
        saveProgress(userEmail, categoryKey, { watchedVideoIds: [] }).catch(err =>
            console.error('Error reiniciando avance de videos:', err)
        );
    }
}

function renderVideos(videos, alreadyWatchedIds) {
    videoStates = new Map();

    videosListEl.innerHTML = videos.map((v, i) => `
        <div class="tr-video-block">
            <div class="tr-video-block-header">
                <span class="tr-video-block-title">${i + 1}. ${v.label || 'Video'}</span>
                <span class="tr-video-block-status" id="tr-video-badge-${v.id}"></span>
            </div>
            <div class="tr-video-wrap">
                <video id="tr-video-${v.id}" playsinline controls controlsList="nodownload noplaybackrate" preload="metadata" src="${v.url}"></video>
            </div>
        </div>
    `).join('');

    videos.forEach(v => {
        const el      = document.getElementById(`tr-video-${v.id}`);
        const badgeEl = document.getElementById(`tr-video-badge-${v.id}`);
        const unlocked = alreadyWatchedIds.includes(v.id);

        videoStates.set(v.id, { maxTimeReached: 0, unlocked, el, badgeEl });

        badgeEl.textContent = unlocked ? '✅ Visto completo' : '▶️ Pendiente';
        badgeEl.classList.toggle('watched', unlocked);

        el.addEventListener('timeupdate', () => {
            const state = videoStates.get(v.id);
            if (!state || state.unlocked) return;
            state.maxTimeReached = Math.max(state.maxTimeReached, el.currentTime);
            if (el.duration && state.maxTimeReached >= el.duration - 0.5) unlockVideo(v.id);
        });

        el.addEventListener('ended', () => unlockVideo(v.id));

        // Evita adelantar el video arrastrando la barra más allá de lo ya visto.
        el.addEventListener('seeking', () => {
            const state = videoStates.get(v.id);
            if (!state || state.unlocked) return;
            if (el.currentTime > state.maxTimeReached + 1) {
                el.currentTime = state.maxTimeReached;
            }
        });
    });

    updateOverallStatus();
}

startExamBtn.addEventListener('click', () => {
    if (startExamBtn.disabled) return;
    startExamGrid();
});

// ── Examen ────────────────────────────────────────────────────────────────────
let examQuestions = []; // [{ question, options: [{text, correct}], selected }]
let currentQuestionIndex = 0;

function shuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

function buildExamQuestions(rawQuestions) {
    const shuffledQuestions = shuffle(rawQuestions);
    return shuffledQuestions.map(q => ({
        question: q.question,
        options: shuffle(q.options.map((text, i) => ({ text, correct: i === q.correctIndex }))),
        selected: null
    }));
}

function startExamGrid() {
    examQuestions = buildExamQuestions(currentTraining.questions);
    currentQuestionIndex = 0;
    videoView.style.display = 'none';
    examView.style.display  = 'block';
    renderQuestion();
}

function renderQuestion() {
    const total = examQuestions.length;
    const q = examQuestions[currentQuestionIndex];

    examProgressBar.style.width = `${((currentQuestionIndex + 1) / total) * 100}%`;
    examCounter.textContent = `Pregunta ${currentQuestionIndex + 1} de ${total}`;
    questionTextEl.textContent = q.question;

    const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
    optionsEl.innerHTML = q.options.map((opt, i) => `
        <div class="tr-option ${q.selected === i ? 'selected' : ''}" data-index="${i}">
            <div class="tr-option-letter">${letters[i] || i + 1}</div>
            <div>${opt.text}</div>
        </div>
    `).join('');

    optionsEl.querySelectorAll('.tr-option').forEach(el => {
        el.addEventListener('click', () => {
            q.selected = parseInt(el.dataset.index, 10);
            renderQuestion();
        });
    });

    prevBtn.style.visibility = currentQuestionIndex === 0 ? 'hidden' : 'visible';
    nextBtn.disabled = q.selected === null;
    nextBtn.textContent = currentQuestionIndex === total - 1 ? 'Finalizar' : 'Siguiente';
}

prevBtn.addEventListener('click', () => {
    if (currentQuestionIndex > 0) {
        currentQuestionIndex--;
        renderQuestion();
    }
});

nextBtn.addEventListener('click', () => {
    if (examQuestions[currentQuestionIndex].selected === null) return;

    if (currentQuestionIndex < examQuestions.length - 1) {
        currentQuestionIndex++;
        renderQuestion();
    } else {
        finishExam();
    }
});

async function finishExam() {
    const total   = examQuestions.length;
    const correct = examQuestions.filter(q => q.options[q.selected]?.correct).length;
    const scorePct = Math.round((correct / total) * 100);
    const passed    = (correct / total) >= PASS_SCORE;

    examView.style.display = 'none';
    resultView.style.display = 'block';

    resultScore.textContent = `${scorePct}%`;

    if (passed) {
        resultIcon.textContent = '🎉';
        resultTitle.textContent = '¡Aprobaste!';
        resultMessage.textContent = 'Muy bien. Ya quedó registrado que aprobaste esta categoría.';
        resultBtn.textContent = '← Volver a Preparar Productos';
        resultBtn.onclick = goBack;
    } else {
        const plural = videoStates.size > 1 ? 'los videos completos' : 'el video completo';
        resultIcon.textContent = '😕';
        resultTitle.textContent = `No alcanzaste el ${Math.round(PASS_SCORE * 100)}%`;
        resultMessage.textContent = `Para volver a presentar el examen, primero debes ver ${plural} otra vez.`;
        resultBtn.textContent = '🔁 Ver los videos de nuevo';
        resultBtn.onclick = () => {
            resultView.style.display = 'none';
            videoView.style.display = 'block';
            lockAllVideos();
            rewatchBanner.style.display = 'block';
        };
    }

    if (userEmail) {
        try {
            const prev = await getProgress(userEmail, categoryKey);
            await saveProgress(userEmail, categoryKey, {
                watchedVideoIds: passed ? prev.watchedVideoIds : [], // si reprueba, debe volver a ver todos los videos
                examPassed: passed || !!prev.examPassed,
                bestScore: Math.max(scorePct, prev.bestScore || 0),
                attempts: (prev.attempts || 0) + 1
            });
        } catch (err) {
            console.error('Error guardando el resultado del examen:', err);
        }
    }
}

// ── Carga inicial ───────────────────────────────────────────────────────────────
let currentTraining = null;

async function init(user) {
    userEmail = user.email;

    if (!categoryKey) {
        loadingState.style.display = 'none';
        errorState.style.display = 'block';
        return;
    }

    try {
        currentTraining = await getTraining(categoryKey);
    } catch (e) {
        console.error('Error cargando entrenamiento:', e);
    }

    const videos = currentTraining?.videos || [];
    if (!currentTraining || videos.length === 0 || !(currentTraining.questions || []).length) {
        loadingState.style.display = 'none';
        errorState.style.display = 'block';
        return;
    }

    let progress = { watchedVideoIds: [], examPassed: false, bestScore: 0, attempts: 0 };
    try {
        progress = await getProgress(userEmail, categoryKey);
    } catch (e) {
        console.error('Error cargando avance del usuario:', e);
    }

    if (progress.examPassed) {
        passedBanner.style.display = 'block';
        bestScoreEl.textContent = Math.round(progress.bestScore || 0);
    }

    renderVideos(videos, progress.watchedVideoIds || []);

    const allWatched = videos.every(v => (progress.watchedVideoIds || []).includes(v.id));
    if (!allWatched && (progress.attempts || 0) > 0) {
        rewatchBanner.style.display = 'block';
    }

    loadingState.style.display = 'none';
    videoView.style.display = 'block';
}

onAuthStateChanged(auth, (user) => {
    if (!user) {
        window.location.href = 'login.html';
        return;
    }
    init(user);
});
