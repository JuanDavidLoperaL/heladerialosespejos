import { auth } from "./firebase.js";
import { loadCatalogWithCache } from "./catalog.js";
import { getTraining, getProgress } from "./trainingData.js";

// ─── Datos ─────────────────────────────────────────────────────────────────────
// Para agregar un nuevo paso: agrega un objeto { title, text } al array steps.
// Para agregar una nueva sección: agrega un objeto al array SECTIONS.
// Los números se generan automáticamente.
// La sección con type: 'categories' (Preparar Productos) no usa steps: su contenido
// se arma solo, a partir de las categorías del menú y de lo que haya en Entrenamiento.

const SECTIONS = [
    {
        id: 'preparar-productos',
        navLabel: '🍨 Preparar Productos',
        title: '🍨 Preparar Productos',
        description: 'Aprende a preparar cada categoría del menú: mira el video completo y luego presenta el examen.',
        type: 'categories',
        note: {
            icon: '🎓',
            text: '<strong>Cómo funciona:</strong> entra a una categoría, mira el video de principio a fin (debes verlo completo para poder presentar el examen) y luego responde el examen. Necesitas <strong>85% o más</strong> para aprobar. Si no lo logras, debes volver a ver el video completo antes de reintentar.'
        }
    },
    {
        id: 'impresora',
        navLabel: '🖨️ Configurar Impresora',
        title: '🖨️ Configurar la Impresora',
        description: 'Cómo conectar la impresora térmica Epson TM-m30III para imprimir tickets de pedidos.',
        note: {
            icon: '💡',
            text: '<strong>Recuerda:</strong> QZ Tray debe estar abierto cada vez que vayas a imprimir. Si el ticket no sale, lo primero es verificar que QZ Tray esté corriendo en la barra de estado.'
        },
        steps: [
            {
                title: 'Descargar el Driver de la epson',
                text: 'Ve al link <code>https://epson.com/Support/sl/s</code>, busca el modelo que necesitas, en nuestro caso la tm-m30III <code>https://epson.com/Support/Point-of-Sale/Thermal-Printers/Epson-TM-m30III-Series/s/SPT_C31CK51001</code>, y descarga el driver correspondiente a tu sistema operativo. Instálalo siguiendo las instrucciones del asistente.'
            },
            {
                title: 'Imprimir desde iPhone o Android',
                text: 'Debes descargar el SDK de epson para tu sistema iOS <code>https://download-center.epson.com/softwares/?device_id=TM-m30III&os=IOS&language=es&region=CO</code> o usa el pod <code>pod ePOS2</code>.'
            },
            {
                title: 'Descargar e instalar QZ Tray',
                text: 'Ve a <code>qz.io</code>, descarga QZ Tray e instálalo en el computador conectado a la impresora. Es el puente entre el navegador y la impresora.'
            },
            {
                title: 'Abrir QZ Tray',
                text: 'Busca QZ Tray en tus aplicaciones y ábrelo. Aparecerá un ícono en la barra de estado (Mac) o en la bandeja del sistema (Windows). Debe estar corriendo siempre que vayas a imprimir.'
            },
            {
                title: 'Conectar la impresora',
                text: 'Conecta la Epson TM-m30III por USB o por WiFi a la misma red del computador. Enciéndela y verifica que el LED de conexión esté estable.'
            },
            {
                title: 'Verificar que el computador reconoce la impresora',
                text: 'En Mac ve a <code>Preferencias del Sistema → Impresoras y Escáneres</code>. Debes ver la Epson TM-m30III en la lista. Si no aparece, presiona <code>+</code> para agregarla.'
            },
            {
                title: 'Probar desde el dashboard',
                text: 'Con QZ Tray abierto, ve a un pedido activo y presiona <strong>🖨 Imprimir</strong>. La primera vez QZ Tray puede pedir permiso para conectarse al sitio — acepta siempre.'
            },
            {
                title: 'Si hay varias impresoras en la lista',
                text: 'Ve a <code>Preferencias del Sistema → Impresoras y Escáneres</code>, selecciona las que no uses y presiona <code>−</code> para eliminarlas. El dashboard usa la primera impresora disponible que no sea una IP.'
            }
        ]
    }
];

// ─── Render ────────────────────────────────────────────────────────────────────

function buildNav() {
    const nav = document.querySelector('.howto-nav');
    SECTIONS.forEach((section, index) => {
        const a = document.createElement('a');
        a.href = '#';
        a.dataset.section = section.id;
        a.textContent = section.navLabel;
        if (index === 0) a.classList.add('active');
        nav.appendChild(a);
    });
}

function buildSections() {
    const content = document.querySelector('.howto-content');
    SECTIONS.forEach((section, index) => {
        const isCategories = section.type === 'categories';

        const bodyHTML = isCategories
            ? `<div class="category-summary" id="category-summary-${section.id}"></div>
               <div class="category-grid" id="category-grid-${section.id}"><p class="category-grid-loading">Cargando categorías...</p></div>`
            : `<div class="steps">${(section.steps || []).map((step, i) => `
                <div class="step">
                    <div class="step-num">${i + 1}</div>
                    <div>
                        <div class="step-title">${step.title}</div>
                        <div class="step-text">${step.text}</div>
                    </div>
                </div>
            `).join('')}</div>`;

        const noteHTML = section.note ? `
            <div class="note">
                <span class="note-icon">${section.note.icon}</span>
                <div>${section.note.text}</div>
            </div>
        ` : '';

        const el = document.createElement('section');
        el.className = 'howto-section' + (index === 0 ? ' active' : '');
        el.id = `section-${section.id}`;
        el.innerHTML = `
            <div class="section-header">
                <h2>${section.title}</h2>
                <p>${section.description}</p>
            </div>
            ${bodyHTML}
            ${noteHTML}
        `;
        content.appendChild(el);
    });
}

function bindNav() {
    const navLinks = document.querySelectorAll('.howto-nav a');
    const sections = document.querySelectorAll('.howto-section');

    navLinks.forEach(link => {
        link.addEventListener('click', (e) => {
            e.preventDefault();
            const target = link.dataset.section;

            navLinks.forEach(l => l.classList.remove('active'));
            sections.forEach(s => s.classList.remove('active'));

            link.classList.add('active');
            document.getElementById(`section-${target}`).classList.add('active');
        });
    });
}

// ─── Grid de categorías (Preparar Productos) ────────────────────────────────────

function statusFor(available, progress, allVideosWatched) {
    if (!available) return { key: 'soon', label: '🕓 Próximamente' };
    if (progress?.examPassed) return { key: 'passed', label: `✅ Aprobado (${Math.round(progress.bestScore || 0)}%)` };
    if (allVideosWatched) return { key: 'pending', label: '📝 Falta el examen' };
    return { key: 'pending', label: '⏳ Pendiente' };
}

async function renderCategoryGrids() {
    const gridSections = SECTIONS.filter(s => s.type === 'categories');
    if (gridSections.length === 0) return;

    const userEmail = auth.currentUser?.email || null;

    let categoryData = {};
    try {
        ({ categoryData } = await loadCatalogWithCache());
    } catch (e) {
        console.error('Error cargando categorías para Preparar Productos:', e);
    }

    const categories = Object.entries(categoryData)
        .filter(([, cat]) => cat.title);

    for (const section of gridSections) {
        const grid = document.getElementById(`category-grid-${section.id}`);
        const summary = document.getElementById(`category-summary-${section.id}`);
        if (!grid) continue;

        if (categories.length === 0) {
            grid.innerHTML = '<p class="category-grid-loading">No hay categorías disponibles por el momento.</p>';
            continue;
        }

        // Por cada categoría: si tiene contenido de entrenamiento y, si la tiene, el avance del usuario actual.
        const details = await Promise.all(categories.map(async ([key]) => {
            const training = await getTraining(key).catch(() => null);
            const videos = training?.videos || [];
            const available = videos.length > 0;
            const progress = (available && userEmail) ? await getProgress(userEmail, key).catch(() => null) : null;
            const allVideosWatched = available && videos.every(v => progress?.watchedVideoIds?.includes(v.id));
            return { available, progress, allVideosWatched };
        }));

        if (summary) {
            const availableCount = details.filter(d => d.available).length;
            const passedCount = details.filter(d => d.available && d.progress?.examPassed).length;
            summary.innerHTML = availableCount > 0
                ? `<div class="category-summary-bar"><strong>${passedCount} de ${availableCount}</strong> categorías aprobadas</div>`
                : '';
        }

        grid.innerHTML = categories.map(([key, cat], i) => {
            const { available, progress, allVideosWatched } = details[i];
            const status = statusFor(available, progress, allVideosWatched);
            const cardTag = available ? 'a' : 'div';
            const hrefAttr = available ? `href="training.html?cat=${encodeURIComponent(key)}&title=${encodeURIComponent(cat.title)}"` : '';
            return `
                <${cardTag} class="category-card ${available ? 'available' : 'soon'}" ${hrefAttr}>
                    <div class="category-card-title">${cat.title}</div>
                    <div class="category-card-badge badge-${status.key}">${status.label}</div>
                </${cardTag}>
            `;
        }).join('');
    }
}

// ─── Init ──────────────────────────────────────────────────────────────────────

buildNav();
buildSections();
bindNav();
renderCategoryGrids();
