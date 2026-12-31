import { auth, db } from "./firebase.js";
import { signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";
import { collection, onSnapshot, query, where } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { loadStaffEntry, refreshVerification } from "./staffAccess.js";

const toggleBtn = document.getElementById('toggle-sidebar');
const sidebar = document.querySelector('.sidebar');
const contentFrame = document.getElementById('content-frame');
const btnPedidos = document.getElementById('btn-pedidos');
const btnAnaliticas = document.getElementById('btn-analiticas');
const logoutBtn = document.getElementById('logout-btn');
const btnHowToDoIt = document.getElementById('btn-howtodoit');
const btnPayrollManagement = document.getElementById('btn-payroll-management');
const btnCompletedOrders     = document.getElementById('btn-completed-orders');
const btnFinancialReporting  = document.getElementById('btn-financial-reporting');
const btnInProcessOrders     = document.getElementById('btn-in-process-orders');
const btnReglamento          = document.getElementById('btn-reglamento');
const btnFlyer               = document.getElementById('btn-flyer');
const btnEquipo              = document.getElementById('btn-equipo');
const btnRifa                = document.getElementById('btn-rifa');
const btnTrainingManagement  = document.getElementById('btn-training-management');
const btnAiChats             = document.getElementById('btn-ai-chats');
const btnAiSurveys           = document.getElementById('btn-ai-surveys');
const btnSettings            = document.getElementById('btn-settings');
const btnPos                 = document.getElementById('btn-pos');

// Punto de venta (POS) del punto principal: sitio aparte (repo privado heladeria-pos, Firebase
// Hosting). Lo abren la caja (manager, reporter) y los admin; las tablets entran directo allá.
const POS_URL = 'https://heladerialosespejos-pos.web.app/caja';
const POS_ROLES = ['admin', 'manager', 'reporter'];

// ── Rol del usuario (lista del personal, ver staffAccess.js) ──────────────────
let currentEntry = null;   // { role, defaultPunto } del usuario con sesión

function getRole() {
    return currentEntry?.role ?? 'default';
}

// Páginas bloqueadas por rol (admin = sin restricciones)
// reporter: accede a financialReporting pero sin ver el resumen del mes (lo controla financialReporting.js)
// flyer: solo admin gestiona la publicidad del sitio
const RESTRICTED_PAGES = {
    admin:    [],
    manager:  ["analiticas", "payrollManagement", "flyer", "trainingManagement"],
    reporter: ["analiticas", "payrollManagement", "flyer", "trainingManagement"],
    default:  ["analiticas", "payrollManagement", "financialReporting", "flyer", "trainingManagement"],
};

// Roles de lista blanca: solo pueden acceder a las páginas explícitamente listadas aquí.
// Para darle más acceso a un rol, solo agrega la key de la página (ver objeto `pages`) al arreglo.
const ALLOWED_PAGES = {
    basic: ["howtodoit", "reglamento", "rifa"],
    // Solo Analíticas: no ve pedidos, nómina, finanzas ni el POS.
    analytics: ["analiticas"],
};

// Nombre del rol para mostrar quién inició sesión (junto a "Cerrar sesión").
const ROLE_LABELS = {
    admin: 'Admin', manager: 'Manager', reporter: 'Reportero', default: 'Empleado',
    basic: 'Básico', analytics: 'Analíticas',
};

// Páginas exclusivas de admin, sin importar qué roles se agreguen en el futuro.
const ADMIN_ONLY_PAGES = ["equipo", "settings"];

function canAccess(role, page) {
    if (ADMIN_ONLY_PAGES.includes(page)) {
        return role === 'admin';
    }
    if (ALLOWED_PAGES[role]) {
        return ALLOWED_PAGES[role].includes(page);
    }
    return !(RESTRICTED_PAGES[role] ?? RESTRICTED_PAGES.default).includes(page);
}

const pages = {
    pedidos: { html: 'productOrderV2.html', js: 'js/productOrderV2.js' },
    analiticas: { html: 'analyticsV2.html', js: 'js/analyticsV2.js' },
    howtodoit: { html: 'howToDoIt.html', js: 'js/howToDoIt.js' },
    payrollManagement: { html: 'payrollManagement.html', js: 'js/Payrollmanagement.js' },
    completedOrders    : { html: 'completed-orders.html',    js: 'js/completed-orders.js'    },
    financialReporting : { html: 'financialReporting.html',  js: 'js/financialReporting.js'  },
    inProcessOrders    : { html: 'in-process-orders.html',    js: 'js/in-process-orders.js'   },
    reglamento         : { html: 'reglamentoInterno.html',    js: 'js/reglamentoInterno.js'   },
    flyer              : { html: 'flyerManagement.html',      js: 'js/flyerManagement.js'     },
    equipo             : { html: 'teamManagement.html',       js: 'js/teamManagement.js'      },
    aiChats            : { html: 'aiChats.html',              js: 'js/aiChats.js'             },
    aiSurveys          : { html: 'aiSurveys.html',            js: 'js/aiSurveys.js'           },
    rifa               : { html: 'raffle.html',               js: 'js/raffle.js'              },
    trainingManagement : { html: 'trainingManagement.html',   js: 'js/trainingManagement.js'  },
    settings           : { html: 'settings.html',             js: 'js/settings.js'            }
};

let currentScript = null;

async function loadPage(page) {
    const user = auth.currentUser;
    const role = getRole();

    if (!canAccess(role, page)) {
        contentFrame.innerHTML = `
            <p style="padding:20px;color:red;">
                No tienes permisos para acceder a esta sección.
            </p>
        `;
        return;
    }

    const { html, js } = pages[page];

    try {
        const response = await fetch(`${html}?t=${Date.now()}`);
        const text = await response.text();
        const parser = new DOMParser();
        const doc = parser.parseFromString(text, 'text/html');
        contentFrame.innerHTML = doc.body.innerHTML;
    } catch (error) {
        console.error('Error cargando página:', error);
        contentFrame.innerHTML = '<p style="padding:20px;color:red;">Error al cargar la página.</p>';
        return;
    }

    if (currentScript) currentScript.remove();

    const script = document.createElement('script');
    script.type = 'module';
    script.src = `${js}?t=${Date.now()}`;
    document.body.appendChild(script);
    currentScript = script;
}

function setActive(btn) {
    document.querySelectorAll('.menu-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
}

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        window.location.href = 'login.html';
        return;
    }

    const entry = user.isAnonymous ? null : await loadStaffEntry(db, user.email);

    // Sin entrada en la lista del personal (o con rol "none") no hay acceso al panel.
    // "pos" es la cuenta de una tablet del punto principal: solo entra al POS.
    if (!entry || entry.role === 'none' || entry.role === 'pos') {
        await signOut(auth);
        window.location.href = 'login.html?noAccess=1';
        return;
    }
    currentEntry = entry;

    const role  = entry.role ?? 'default';
    document.body.style.visibility = 'visible';

    // Cuenta sin verificar: las reglas no le muestran pedidos ni datos hasta que un admin la
    // verifique en Equipo (no se envía ningún correo).
    if (!(await refreshVerification(user))) {
        showUnverifiedBanner(role === 'admin');
    }

    window.currentUserRole         = role;          // disponible para los módulos cargados dinámicamente
    window.currentUserDefaultPunto = entry?.defaultPunto ?? 'principal';

    configureMenuByRole(role);
    if (canAccess(role, 'aiChats')) watchWaitingChats();
    showSessionUser(user, role);

    const initialPage = firstAccessiblePage(role);
    loadPage(initialPage);
    setActive(PAGE_BUTTONS[initialPage]);
});

// Mapa página → botón del menú (define también el orden de "primera página accesible")
const PAGE_BUTTONS = {
    pedidos:            btnPedidos,
    inProcessOrders:    btnInProcessOrders,
    completedOrders:    btnCompletedOrders,
    aiChats:            btnAiChats,
    aiSurveys:          btnAiSurveys,
    payrollManagement:  btnPayrollManagement,
    analiticas:         btnAnaliticas,
    financialReporting: btnFinancialReporting,
    howtodoit:          btnHowToDoIt,
    reglamento:         btnReglamento,
    rifa:               btnRifa,
    flyer:              btnFlyer,
    equipo:             btnEquipo,
    trainingManagement: btnTrainingManagement,
    settings:           btnSettings,
};

// Quién inició sesión en este equipo: nombre (o correo) y rol, arriba de "Cerrar sesión".
function showSessionUser(user, role) {
    const box = document.getElementById('session-user');
    if (!box) return;
    const name = (user.displayName || '').trim();
    const email = user.email || '';
    box.querySelector('[data-name]').textContent = name || email;
    box.querySelector('[data-detail]').textContent = name ? `${email} · ${ROLE_LABELS[role] ?? role}` : (ROLE_LABELS[role] ?? role);
    box.title = `${name || email} (${ROLE_LABELS[role] ?? role})`;
    box.hidden = false;
}

function configureMenuByRole(role) {
    Object.entries(PAGE_BUTTONS).forEach(([page, btn]) => {
        btn.style.display = canAccess(role, page) ? 'block' : 'none';
    });
    btnPos.style.display = POS_ROLES.includes(role) ? 'block' : 'none';
}

// Número rojo en el menú: chats de WhatsApp que esperan a una persona, visible desde
// cualquier sección.
let stopWaitingChats = null;

function watchWaitingChats() {
    const badge = document.getElementById('ai-chats-badge');
    stopWaitingChats?.();
    stopWaitingChats = onSnapshot(query(collection(db, 'whatsappPanel'), where('status', '==', 'attention')), (snap) => {
        badge.textContent = snap.size;
        badge.title = `${snap.size} ${snap.size === 1 ? 'chat requiere' : 'chats requieren'} atención`;
        badge.hidden = snap.empty;
    }, (error) => {
        console.error('No se pudo leer cuántos chats esperan atención', error);
        badge.hidden = true;
    });
}

function firstAccessiblePage(role) {
    return Object.keys(PAGE_BUTTONS).find(page => canAccess(role, page)) ?? 'pedidos';
}

btnPedidos.addEventListener('click', () => {
    loadPage('pedidos');
    setActive(btnPedidos);
});

btnAnaliticas.addEventListener('click', () => {
    loadPage('analiticas');
    setActive(btnAnaliticas);
});

btnHowToDoIt.addEventListener('click', () => {
    loadPage('howtodoit');
    setActive(btnHowToDoIt);
});
btnPayrollManagement.addEventListener('click', () => {
    loadPage('payrollManagement');
    setActive(btnPayrollManagement);
});
btnCompletedOrders.addEventListener('click', () => {
    loadPage('completedOrders');
    setActive(btnCompletedOrders);
});

btnInProcessOrders.addEventListener('click', () => {
    loadPage('inProcessOrders');
    setActive(btnInProcessOrders);
});

btnFinancialReporting.addEventListener('click', () => {
    loadPage('financialReporting');
    setActive(btnFinancialReporting);
});

btnReglamento.addEventListener('click', () => {
    loadPage('reglamento');
    setActive(btnReglamento);
});

btnFlyer.addEventListener('click', () => {
    loadPage('flyer');
    setActive(btnFlyer);
});

btnEquipo.addEventListener('click', () => {
    loadPage('equipo');
    setActive(btnEquipo);
});

// No carga una página aquí: abre el POS en otra pestaña (allá se inicia sesión con la misma cuenta).
btnPos.addEventListener('click', () => {
    window.open(POS_URL, '_blank', 'noopener');
});

btnAiChats.addEventListener('click', () => {
    loadPage('aiChats');
    setActive(btnAiChats);
});

btnAiSurveys.addEventListener('click', () => {
    loadPage('aiSurveys');
    setActive(btnAiSurveys);
});

btnRifa.addEventListener('click', () => {
    loadPage('rifa');
    setActive(btnRifa);
});

btnTrainingManagement.addEventListener('click', () => {
    loadPage('trainingManagement');
    setActive(btnTrainingManagement);
});

btnSettings.addEventListener('click', () => {
    loadPage('settings');
    setActive(btnSettings);
});

logoutBtn.addEventListener('click', async () => {
    try {
        await signOut(auth);
        window.location.href = 'login.html';
    } catch (error) {
        console.error('Error al cerrar sesión:', error);
    }
});

// En celular el sidebar es un menú desplegable (ver media query en dashboard.css).
const mobileQuery = window.matchMedia('(max-width: 768px)');

toggleBtn.addEventListener('click', () => {
    sidebar.classList.toggle(mobileQuery.matches ? 'open' : 'collapsed');
});

// Al elegir una sección en celular, cerramos el menú para mostrar el contenido.
document.querySelectorAll('.sidebar .menu-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        if (mobileQuery.matches) sidebar.classList.remove('open');
    });
});
// Aviso fijo arriba cuando la cuenta no está verificada.
function showUnverifiedBanner(isAdmin) {
    const banner = document.createElement('div');
    banner.className = 'unverified-banner';
    banner.textContent = isAdmin
        ? '⚠️ Tu cuenta no está verificada. Entra a Equipo y usa "Verificar cuentas existentes" (incluye la tuya); luego vuelve a iniciar sesión.'
        : '⚠️ Tu cuenta no está verificada, por eso no ves los pedidos. Pide a un administrador que la verifique en Equipo y vuelve a iniciar sesión.';
    banner.style.cssText = 'position:sticky;top:0;z-index:1000;background:#fff3cd;color:#664d03;'
        + 'border-bottom:1px solid #ffe69c;padding:10px 16px;font-size:14px;text-align:center;';
    document.body.prepend(banner);
}
