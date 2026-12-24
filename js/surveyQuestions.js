// Preguntas de 0 a 10 de la encuesta del WhatsApp con IA. Las usan la página que llena la
// persona (encuesta.js) y los resultados del dashboard (aiSurveys.js). Las claves son las
// mismas de la Cloud Function whatsappSurvey (SCORES en survey.ts).
export const QUESTIONS = [
    { key: 'facil', label: 'Fácil', text: '¿Qué tan fácil fue hacer el pedido?', ends: ['0 nada fácil', '10 muy fácil'] },
    { key: 'humana', label: 'Humana', text: '¿Qué tan humana sentiste la IA?', ends: ['0 nada humana', '10 muy humana'] },
    { key: 'robot', label: 'Robot', note: 'Menos es mejor', text: '¿Qué tan robot sentiste la IA?', ends: ['0 nada robot', '10 muy robot'] },
    { key: 'recomienda', label: 'Recomienda', text: '¿Recomiendas que más personas usen nuestros domicilios con IA?', ends: ['0 no lo recomiendo', '10 sí, totalmente'] },
];

export const GENERAL = {
    key: 'general', label: 'Puntuación general', text: 'En general, ¿qué puntuación le das a la IA de nuestro WhatsApp?',
    ends: ['0 no la apruebo', '10 la apruebo totalmente'],
};
