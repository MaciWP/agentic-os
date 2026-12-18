import type { Dictionary } from "../../i18n.ts";

// Spanish for the shell zone (web/i18n/zones/shell.json): English text as it is in the code → Spanish
// of Spain, informal "tú", terms as in web/i18n/GLOSSARY.md. A key with a context is written
// "English\u0004context".
export const SHELL: Dictionary = {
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
};
