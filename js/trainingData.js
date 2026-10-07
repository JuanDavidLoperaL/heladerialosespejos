// ─── Datos compartidos de Entrenamiento (videos + examen por categoría) ────────
// Usado por: howToDoIt.js (listado de categorías), training.html (ver videos + examen)
// y trainingManagement.js (panel de administración para subir videos/preguntas).
//
// Una categoría puede tener varios videos (training.videos = [{ id, url, label }]).
// El examen es sobre la categoría completa, no sobre un video en particular:
// para desbloquearlo hay que haber visto el 100% de CADA video de la categoría.

import { db, storage } from "./firebase.js";
import { doc, getDoc, setDoc, arrayUnion } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { ref, uploadBytesResumable, getDownloadURL, deleteObject } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-storage.js";

export const PASS_SCORE = 0.85; // 85% mínimo para aprobar el examen

// Misma convención de llave que usa catalog.js (titleToKey) para que las categorías
// de entrenamiento coincidan siempre con las categorías reales del menú.
export function titleToKey(title) {
    return title
        .toLowerCase()
        .normalize('NFD').replace(/\p{Mn}/gu, '')
        .trim()
        .replace(/\s+/g, '_');
}

export function newVideoId() {
    return `v${Date.now()}${Math.floor(Math.random() * 1000)}`;
}

function trainingDocRef(categoryKey) {
    return doc(db, 'training', categoryKey);
}

function progressDocRef(userEmail, categoryKey) {
    return doc(db, 'trainingProgress', `${userEmail}__${categoryKey}`);
}

export async function getTraining(categoryKey) {
    const snap = await getDoc(trainingDocRef(categoryKey));
    return snap.exists() ? snap.data() : null;
}

// data: { videos: [{ id, url, label }], questions: [...] }
export async function saveTraining(categoryKey, data) {
    await setDoc(trainingDocRef(categoryKey), {
        ...data,
        updatedAt: new Date().toISOString()
    });
}

// onProgress(percent: 0-100) se llama mientras se sube, para poder mostrarle el avance al admin.
export function uploadTrainingVideo(categoryKey, videoId, file, onProgress) {
    const storageRef = ref(storage, `training/${categoryKey}/${videoId}.mp4`);
    const task = uploadBytesResumable(storageRef, file);

    return new Promise((resolve, reject) => {
        task.on('state_changed',
            (snapshot) => {
                if (onProgress) {
                    const pct = snapshot.totalBytes ? (snapshot.bytesTransferred / snapshot.totalBytes) * 100 : 0;
                    onProgress(pct);
                }
            },
            reject,
            async () => {
                try {
                    resolve(await getDownloadURL(task.snapshot.ref));
                } catch (e) {
                    reject(e);
                }
            }
        );
    });
}

export async function deleteTrainingVideoFile(categoryKey, videoId) {
    try {
        await deleteObject(ref(storage, `training/${categoryKey}/${videoId}.mp4`));
    } catch (e) {
        if (e.code !== 'storage/object-not-found') throw e;
    }
}

export async function getProgress(userEmail, categoryKey) {
    const snap = await getDoc(progressDocRef(userEmail, categoryKey));
    if (snap.exists()) return snap.data();
    return { watchedVideoIds: [], examPassed: false, attempts: 0, bestScore: 0 };
}

export async function saveProgress(userEmail, categoryKey, data) {
    await setDoc(progressDocRef(userEmail, categoryKey), {
        userEmail,
        categoryKey,
        ...data,
        updatedAt: new Date().toISOString()
    }, { merge: true });
}

// Marca un video puntual como visto al 100% (agrega su id sin duplicar ni pisar los demás).
export async function markVideoWatched(userEmail, categoryKey, videoId) {
    await setDoc(progressDocRef(userEmail, categoryKey), {
        userEmail,
        categoryKey,
        watchedVideoIds: arrayUnion(videoId),
        updatedAt: new Date().toISOString()
    }, { merge: true });
}
