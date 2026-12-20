# Spanish glossary

The interface is written in English in the code; `web/i18n/es/<zone>.ts` holds the Spanish
(`web/i18n.ts` reads it). One term, one translation, in every zone.

## Voice

- Spanish of Spain, informal "tú" ("Abre", "Pulsa", never "Abra", "Haga clic").
- Full sentences, the plain word, no calques. Buttons: the infinitive ("Guardar", "Abrir
  terminal"); menu items the same. Messages and empty states: a full sentence, "tú".
- Sentence case as in English: only the first word and proper nouns take a capital.
- Keep the English punctuation the code shows (colons, the middle dot `·`, `…`); Spanish
  quotes «» only where the English has quotes in running text.
- Same placeholders as the English, any order: `{n} agents waiting` → `{n} agentes esperando`.
- Numbers, dates and units come formatted from the code; never rewrite them in the dictionary.

## Stays in English

- Trade terms: commit, branch, PR, pull request, hook, worktree, diff, merge, rebase, push,
  pull, stash, prompt, token, log, script, tag.
- The app's own names: Agentic OS, Deck (Decks), Canvas, Mesa, Crew, Poneglyph, Log Pose.
- Harnesses, models and providers: Claude, Codex, Grok, Antigravity, FreeHand, Gemini, GPT,
  Opus, Sonnet, Haiku, Fable, Shell, Git, Jira, GitHub, Gmail, Outlook, Google, Tailscale.
- The host machine's name: Mac.
- Unit symbols the code writes: ms, s, min, h, d, KiB, MiB, GiB.
- Keyboard keys and shortcuts: Esc, Enter, ⌘K, Shift.
- Effort levels as the harness names them: low, medium, high, xhigh, max.
- What the server or a provider returns: Jira status names and fields, GitHub states, file
  names, paths, branch names, error codes.

A name that stays English is not wrapped in `t()`: it needs no entry. When the static scan
reports it (`label="Codex"`), it goes in the zone's `allow` list with the reason "proper name".

## Shared words

A key lives in one zone. When a second zone needs the same English text, the duplicate check
in `web/i18n.test.ts` fails and the lead moves the entry to `es/common.ts`; until then a
member keeps it in its own zone.

## Terms

| English | Spanish | Note |
|---|---|---|
| agent | agente | |
| subagent | subagente | |
| answer (noun) | respuesta | |
| baseline | referencia | the figure a change is measured against |
| answer (verb) | responder | |
| app | app | |
| archive | archivar | |
| ask (a question card) | pregunta | |
| block (of a Deck) | bloque | |
| board | tablero | |
| cancel | cancelar | |
| changes | cambios | |
| check (noun) | comprobación | |
| close | cerrar | |
| composer | redactor | the box where you write to an agent |
| connect / disconnect | conectar / desconectar | |
| consultation | consulta | read-only agent run |
| control | control | |
| copy / paste | copiar / pegar | |
| cost | coste | never "costo" |
| day / week / month | día / semana / mes | |
| delete | borrar | for "remove", see remove |
| dictation | dictado | |
| done | hecho | |
| effort | esfuerzo | model effort level |
| environment (env) | entorno | |
| error | error | |
| expand / collapse | ampliar / contraer | |
| file / folder | fichero / carpeta | never "archivo" |
| filter | filtrar / filtro | |
| gauge | indicador | |
| health | salud | page name |
| history | historial | |
| idle | inactivo | |
| image | imagen | feminine: "Todas" for "All" images (`ctx: "images"`) |
| journal | diario | |
| level | nivel | |
| loading | cargando | |
| mail | correo | |
| meeting | reunión | |
| message | mensaje | |
| model | modelo | |
| new | nuevo / nueva | agree with the noun; use `ctx` when the noun is not in the text |
| note | nota | feminine |
| objective | objetivo | |
| observe | observar | page name: "Observar" |
| open | abrir | |
| outside | fuera de | |
| page | página | |
| pain | molestia | an item of /observe's pain register |
| period | periodo | |
| permission | permiso | |
| phone | móvil | never "celular" |
| project | proyecto | |
| quota | cuota | |
| read (verb) | leer | |
| reader | lector | the agent conversation reader |
| refresh / reload | actualizar / recargar | |
| remove | quitar | "eliminar" when it destroys data |
| rename | renombrar | |
| restart | reiniciar | |
| retry | reintentar | |
| review | revisión / revisar | |
| route | ruta | |
| run (noun) | ejecución | |
| run (verb) | ejecutar | |
| running | en marcha | agent or terminal state |
| save | guardar | |
| search | buscar / búsqueda | |
| session | sesión | |
| settings | ajustes | |
| skill | skill | trade term |
| slash command | comando de barra | |
| spend | gasto / gastar | |
| start / stop | iniciar / detener | "parar" for agents that are working |
| stopped | detenido | |
| system | sistema | |
| task | tarea | |
| terminal | terminal | masculine: "el terminal" |
| ticket | ticket | trade term |
| tile | panel | a tile of the Deck or Canvas |
| today | hoy | page name: "Hoy" |
| usage | consumo | page name: "Consumo" |
| verdict | veredicto | |
| view | vista | |
| waiting | esperando | "Espera tu decisión" when it waits on the user |
| window (quota) | ventana | "5-hour window" → "ventana de 5 horas" |
| workspace | espacio de trabajo | |
