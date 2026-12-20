import type { Dictionary } from "../../i18n.ts";

// Words several zones share ("Cancel", "Close"), owned by the crew lead. English text as it is in
// the code → Spanish of Spain, informal "tú", terms as in web/i18n/GLOSSARY.md.
// A key with a context is written "English\u0004context".
export const COMMON: Dictionary = {
  Cancel: "Cancelar",
  Changes: "Cambios",
  Close: "Cerrar",
  Delete: "Borrar",
  Discard: "Descartar",
  Dismiss: "Descartar",
  Environment: "Entorno",
  Name: "Nombre",
  "Note text": "Texto de la nota",
  Remove: "Quitar",
  Retry: "Reintentar",
  Review: "Revisar",
  "Review\u0004noun": "Revisión",
  Start: "Iniciar",
  Steps: "Pasos",
  Tickets: "Tickets",
  question: "pregunta",
  "{n} notes": "{n} notas",
  Automatic: "Automático",
  Keep: "Mantener",
  "Open in the Deck": "Abrir en el Deck",
  "Closing…": "Cerrando…",
  "not found": "no encontrado",
  None: "Ninguno",
  Server: "Servidor",
  Week: "Semana",
  "no data": "sin datos",
};
