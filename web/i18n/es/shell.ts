import type { Dictionary } from "../../i18n.ts";

// Spanish for the shell zone (web/i18n/zones/shell.json): English text as it is in the code → Spanish
// of Spain, informal "tú", terms as in web/i18n/GLOSSARY.md. A key with a context is written
// "English\u0004context".
export const SHELL: Dictionary = {
  "Loading terminals…": "Cargando terminales…",
  "Could not read the terminals: none listed.":
    "No se han podido leer los terminales: no se lista ninguno.",
  "Loading projects…": "Cargando proyectos…",
  "Could not read the projects: none listed.":
    "No se han podido leer los proyectos: no se lista ninguno.",
  "Jira is not responding: no tickets.": "Jira no responde: no hay tickets.",
  "Jira not connected: no tickets.": "Jira no está conectado: no hay tickets.",
  "GitHub is not responding: no PRs.": "GitHub no responde: no hay PRs.",
  "GitHub not connected: no PRs.": "GitHub no está conectado: no hay PRs.",
  "GitHub incomplete: {errors}": "GitHub incompleto: {errors}",
  "Launch an agent…": "Lanzar un agente…",
  "Search ({keys})": "Buscar ({keys})",
  "Move {what} to…": "Mover {what} a…",
  Or: "O también",
  "Launch an agent for it": "Lanzar un agente para esto",
  "Copy context": "Copiar el contexto",
  "To paste it anywhere": "Para pegarlo donde quieras",
  "Open the PR on GitHub": "Abrir la PR en GitHub",
  "Open the ticket": "Abrir el ticket",
  "Move {what} to a terminal": "Mover {what} a un terminal",
  "What to do with {what}": "Qué hacer con {what}",
  "Choose the terminal": "Elige el terminal",
  "Choose what to do": "Elige qué hacer",
  "Search pages, terminals, projects, tickets or PRs":
    "Buscar páginas, terminales, proyectos, tickets o PRs",
  "{what} (Esc goes back)": "{what} (Esc vuelve atrás)",
  "Go to a page, terminal, project, ticket or PR…":
    "Ir a una página, terminal, proyecto, ticket o PR…",
  "Nothing matches “{query}”.": "Nada coincide con «{query}».",
  "↑↓ move · Enter choose · Esc back": "↑↓ mover · Intro elegir · Esc atrás",
  "↑↓ move · Enter choose · Esc close": "↑↓ mover · Intro elegir · Esc cerrar",
  Pages: "Páginas",
  "Pull requests": "Pull requests",
  "Open deck": "Deck abierto",
  "Jira returned an error": "Jira ha devuelto un error",
  "The environments provider failed": "Ha fallado el proveedor de entornos",
  "An external service returned an error": "Un servicio externo ha devuelto un error",
  "Google needs to be connected": "Hay que conectar Google",
  "Jira needs to be reconnected": "Hay que volver a conectar Jira",
  "Could not load the data": "No se han podido cargar los datos",
  "Request ID: {id}": "ID de la petición: {id}",
  "Connect Google": "Conectar Google",
  "Reconnect it from the Mac": "Vuelve a conectarlo desde el Mac",
  "Could not refresh; what you see may be out of date":
    "No se ha podido actualizar; lo que ves puede estar desfasado",
  "{provider} is turned off in this profile.": "{provider} está desactivado en este perfil.",
  soon: "pronto",
  "{what} failed": "Ha fallado {what}",
  "Asking you": "Te pregunta",
  Loading: "Cargando",
  "No connection to the server: what you see may be out of date. It reconnects on its own.":
    "Sin conexión con el servidor: lo que ves puede estar desactualizado. Se reconecta solo.",
  connected: "conectado",
  "missing credentials": "faltan credenciales",
  "Status unavailable": "Estado no disponible",
  Connect: "Conectar",
  "The crews could not be read": "No se han podido leer las crews",
  "{n} running · crews unknown": "{n} en marcha · crews sin leer",
  terminals: "terminales",
  "in crews": "en crews",
  "Limit reached: close one to open another": "Límite alcanzado: cierra uno para abrir otro",
  Search: "Buscar",
  "Collapse {label}": "Plegar {label}",
  "Expand {label}": "Desplegar {label}",
  "This link does not open here; copy the address to open it elsewhere.":
    "Este enlace no se abre aquí; copia la dirección para abrirlo en otro sitio.",
  "Keyboard shortcuts": "Atajos de teclado",
  "Command palette (search pages, decks, tickets, PRs)":
    "Paleta de comandos (buscar páginas, decks, tickets, PRs)",
  "Switch Deck (3D stack)": "Cambiar de Deck (baraja 3D)",
  "Jump to next waiting agent": "Ir al siguiente agente que te espera",
  "System: subscriptions, CPU, memory and restart":
    "Sistema: suscripciones, CPU, memoria y reinicio",
  "Capture screen into active terminal": "Capturar pantalla en el terminal activo",
  "Find in terminal": "Buscar en el terminal",
  "Notes: search, next/previous note, edit": "Notas: buscar, nota siguiente/anterior, editar",
};
