import type { Dictionary } from "../../i18n.ts";

// Spanish for the usage zone: English text as it is in the code → Spanish of Spain, informal "tú".
// Terms follow web/i18n/GLOSSARY.md. A key with a context is written "English\u0004context".
export const USAGE: Dictionary = {
  "{tokens} tok.": "{tokens} tok.",
  "No hooks in this period.": "Ningún hook en este periodo.",
  ok: "bien",
  blocks: "bloqueos",
  fails: "fallos",
  Hooks: "Hooks",
  "runs, blocks and failures": "ejecuciones, bloqueos y fallos",
  "which hook to fix, or remove if it blocks without adding anything":
    "qué hook arreglar, o quitar si bloquea sin aportar nada",
  Hook: "Hook",
  Ok: "Bien",
  Blocks: "Bloqueos",
  Fails: "Fallos",
  "Times out": "Agota el tiempo",
  Average: "Media",
  Total: "Total",
  "{n} loads": "{n} cargas",
  Skills: "Skills",
  "loads, and the spend of the work using them": "cargas, y el gasto del trabajo que las usa",
  "No skills in this period.": "Ninguna skill en este periodo.",
  Skill: "Skill",
  Loads: "Cargas",
  Cost: "Coste",
  Tokens: "Tokens",
  Subagents: "Subagentes",
  "what gets delegated, and its cost": "lo que se delega, y su coste",
  "No subagents in this period.": "Ningún subagente en este periodo.",
  Type: "Tipo",
  Started: "Iniciados",
  "Model asked": "Modelo pedido",
  Commands: "Comandos",
  "commands you type": "comandos que escribes",
  Command: "Comando",
  Tools: "Herramientas",
  "tools the agents call": "herramientas que llaman los agentes",
  Tool: "Herramienta",
  "MCP servers": "Servidores MCP",
  "MCP servers in use": "servidores MCP en uso",
  "Nothing in this period.": "Nada en este periodo.",
  "Against the same number of days just before": "Frente al mismo número de días justo antes",
  "new": "nuevo",
  Times: "Veces",
  inherits: "hereda",
  "Main session": "Sesión principal",
  Advisor: "Advisor",
  "Over 100K": "Más de 100K",
  "With a single day there is no curve to tell: the timeline says when it was spent. Pick 7 days or more to see how it grows.":
    "Con un solo día no hay curva que contar: la línea de tiempo dice cuándo se gastó. Elige 7 días o más para ver cómo crece.",
  "Week of {date}": "Semana del {date}",
  "per week · max {max}": "por semana · máx. {max}",
  "per day · max {max}": "por día · máx. {max}",
  "cumulative · {total}": "acumulado · {total}",
  "Per week": "Por semana",
  "Per day": "Por día",
  "{who} · {amount} · ended {moment}": "{who} · {amount} · terminó {moment}",
  "Spend in this period": "Gasto en este periodo",
  "if it spikes, the Log Pose meter does not hold it back":
    "si se dispara, el medidor de Log Pose no lo frena",
  "{share} of the period ·": "{share} del periodo ·",
  "{calls}, {amount} each": "{calls}, {amount} cada una",
  "no calls": "sin llamadas",
  "in {with} of {all} Claude sessions": "en {with} de {all} sesiones de Claude",
  "Spend at high effort": "Gasto con esfuerzo alto",
  "No data": "Sin datos",
  "if high or above eats the spend, review the effort matrix":
    "si high o más se come el gasto, revisa la matriz de esfuerzo",
  "of Claude calls with a recorded level": "de las llamadas de Claude con nivel registrado",
  "; {calls} no level": "; {calls} sin nivel",
  "Cache savings": "Ahorro de caché",
  "if it drops suddenly, something breaks the cache and the spend rises":
    "si cae de golpe, algo rompe la caché y el gasto sube",
  "{share} of tokens are read from cache, which is cheaper":
    "{share} de los tokens se leen de caché, que es más barata",
  "Spend by effort level": "Gasto por nivel de esfuerzo",
  "Claude's calls by the level they ran at": "Llamadas de Claude según el nivel con que corrieron",
  "if high or above eats the spend, lower the default level or the Log Pose matrix":
    "si high o más se come el gasto, baja el nivel por defecto o la matriz de Log Pose",
  "No Claude calls in this period.": "Ninguna llamada de Claude en este periodo.",
  "no level": "sin nivel",
  Level: "Nivel",
  Calls: "Llamadas",
  Spend: "Gasto",
  "Per call": "Por llamada",
  "{count} call": "{count} llamada",
  "{count} calls": "{count} llamadas",
  "no goal: no Log Pose run in this period": "sin objetivo: Log Pose no corrió en este periodo",
  "the hook's": "la del hook",
  Coverage: "Cobertura",
  "Advisor share": "Parte del advisor",
  "Opus level fixes": "Correcciones del nivel de Opus",
  "Effort hit rate": "Acierto de esfuerzo",
  "Gauge followed": "Indicador seguido",
  "Gauge well set": "Indicador bien puesto",
  "Dictation fixes": "Correcciones de dictado",
  "Hit rate": "Tasa de acierto",
  "Missed skills": "Skills omitidas",
  "Notes on time": "Notas a tiempo",
  "Router failures": "Fallos del router",
  "Cache breaks": "Roturas de caché",
  "Hook failures": "Fallos de hooks",
  "falls short": "se queda corto",
  "on target": "acierta",
  overshoots: "se pasa",
  "Weekly judge: Sonnet reads each prompt without seeing the level or gauge the mod set":
    "Juez semanal: Sonnet lee cada prompt sin ver el nivel ni el indicador que puso el mod",
  "Run it from the Mac: it spends on a Sonnet call":
    "Lánzalo desde el Mac: gasta una llamada a Sonnet",
  "This server cannot call Claude": "Este servidor no puede llamar a Claude",
  "Judging…": "Juzgando…",
  Repeat: "Repetir",
  "Judge this period": "Juzgar este periodo",
  "{part} of {whole} turns in this period have a verdict.":
    "{part} de {whole} turnos de este periodo tienen veredicto.",
  "Each Monday it judges only the previous week; the button judges this period.":
    "Cada lunes juzga solo la semana anterior; el botón juzga este periodo.",
  "The Monday pass is off; the button judges this period.":
    "La pasada del lunes está apagada; el botón juzga este periodo.",
  "Judging {from} to {to}: {part} of {whole} turns.":
    "Juzgando del {from} al {to}: {part} de {whole} turnos.",
  "Last pass on {when} ({trigger}), {from} to {to}: {part} of {whole} turns, {usd}.":
    "Última pasada el {when} ({trigger}), del {from} al {to}: {part} de {whole} turnos, {usd}.",
  automatic: "automática",
  manual: "manual",
  " Stopped at the $5 cap.": " Parada en el tope de 5 $.",
  " Failed: {error}.": " Falló: {error}.",
  "no reason given": "sin motivo",
  " {count} turns not judged: their transcript has no prompt.":
    " {count} turnos sin juzgar: su transcripción no tiene prompt.",
  "{level} · {fit}: {part} of {whole}": "{level} · {fit}: {part} de {whole}",
  "{part} of {whole} · {share}": "{part} de {whole} · {share}",
  "Effort fit": "Ajuste del esfuerzo",
  "Effort fit · the mod's level against the judge's":
    "Ajuste del esfuerzo · el nivel del mod frente al del juez",
  "No judge verdicts in this period.": "Ningún veredicto del juez en este periodo.",
  "With your level fixed ({floor}), the level that ran is on target {share}: it falls short in {under} turns and overshoots in {over}.":
    "Con tu nivel fijado ({floor}), el nivel que se ejecutó acierta un {share}: se queda corto en {under} turnos y se pasa en {over}.",
  "The level that ran is on target {share}: it falls short in {under} turns and overshoots in {over}.":
    "El nivel que se ejecutó acierta un {share}: se queda corto en {under} turnos y se pasa en {over}.",
  "The turn furthest from the judge": "El turno más lejos del juez",
  "The {count} turns furthest from the judge": "Los {count} turnos más alejados del juez",
  "{when} · mod {chosen} · ran {applied} · judge {judged}":
    "{when} · mod {chosen} · ejecutado {applied} · juez {judged}",
  "Signals by level": "Señales por nivel",
  "Signals by level that ran · leads with no AI, the judge decides":
    "Señales por nivel ejecutado · pistas sin IA, decide el juez",
  "No turns in this period.": "Ningún turno en este periodo.",
  Turns: "Turnos",
  "median model calls per turn": "mediana de llamadas al modelo por turno",
  "Average cost": "Coste medio",
  Short: "Se queda corto",
  Over: "Se pasa",
  "Short?: low or medium with {under} steps or more, or Opus raised the level. Over?: high or above with {over} steps or fewer and {tools} tool at most. Cost at Opus price, with no advisor or subagents.":
    "¿Se queda corto?: low o medium con {under} pasos o más, u Opus subió el nivel. ¿Se pasa?: high o superior con {over} pasos o menos y {tools} herramienta como mucho. Coste a precio de Opus, sin advisor ni subagentes.",
  "do not call it": "no llamarlo",
  "only when stuck or before a risky step": "solo al atascarse o antes de un paso arriesgado",
  "once before calling it done": "una vez antes de darlo por hecho",
  "before the plan, when stuck and before finishing":
    "antes del plan, al atascarse y antes de terminar",
  "Advisor gauge fit": "Ajuste del indicador del advisor",
  "Advisor gauge fit · calls per turn against what the gauge asks":
    "Ajuste del indicador del advisor · llamadas por turno frente a lo que pide el indicador",
  "Gauge against the advisor": "Indicador frente al advisor",
  "No turns with a gauge in this period.": "Ningún turno con indicador en este periodo.",
  Gauge: "Indicador",
  "gauge {n}": "indicador {n}",
  Meets: "Cumple",
  "Gauge well set: no judge verdicts in this period.":
    "Indicador bien puesto: ningún veredicto del juez en este periodo.",
  "The judge would set the same gauge in {part} of {whole} turns; a higher one in {under} and a lower one in {over}.":
    "El juez pondría el mismo indicador en {part} de {whole} turnos; uno más alto en {under} y uno más bajo en {over}.",
  Dictation: "Dictado",
  "Dictation · fixes to what the microphone mishears":
    "Dictado · correcciones de lo que el micrófono entiende mal",
  "{count} fixes in {part} of {whole} classified prompts.":
    "{count} correcciones en {part} de {whole} prompts clasificados.",
  "No prompt in this period carries the heard → fixed pairs: the mod stores them since its version 0.3.2.":
    "Ningún prompt de este periodo lleva los pares oído → corregido: el mod los guarda desde su versión 0.3.2.",
  "{count} prompts carry the pairs, and none with a fix.":
    "{count} prompts llevan los pares, y ninguno con una corrección.",
  "Most repeated fixes": "Correcciones más repetidas",
  "The judge has not seen any fixes in this period yet.":
    "El juez aún no ha visto ninguna corrección en este periodo.",
  "The judge accepts {part} of {whole} fixes.": "El juez acepta {part} de {whole} correcciones.",
  " {count} words were left unfixed: {words}.": " {count} palabras quedaron sin corregir: {words}.",
  "What it is for: {why}": "Para qué sirve: {why}",
  General: "General",
  "Spend and tickets": "Gasto y tickets",
  Models: "Modelos",
  "Router and skills": "Router y skills",
  Tooling: "Herramientas",
  Inventory: "Inventario",
  "Usage topics": "Temas de consumo",
  "on goal": "en objetivo",
  watch: "vigilar",
  "off goal": "fuera de objetivo",
  "goal {goal} · no data": "objetivo {goal} · sin datos",
  "· goal {goal}": "· objetivo {goal}",
  "View as chart": "Ver como gráfico",
  "View as table": "Ver como tabla",
  "See less": "Ver menos",
  "See all ({rows})": "Ver todo ({rows})",
  "{n} failure": "{n} fallo",
  "{n} failures": "{n} fallos",
  "{n} goal off": "{n} objetivo incumplido",
  "{n} goals off": "{n} objetivos incumplidos",
  "{tokens} tokens": "{tokens} tokens",
  "Still reading {source}…": "Aún leyendo {source}…",
  easy: "fácil",
  normal: "normal",
  hard: "difícil",
  continuation: "continuación",
  "Latency (median)": "Latencia (mediana)",
  "the sooner it arrives, the more turns read it": "cuanto antes llega, más turnos la leen",
  "Arrives on time": "Llega a tiempo",
  "the hook, if a tool ran after its note; the mod, by construction: it holds the prompt until it has an answer, and its failures go under “No answer or error”":
    "el hook, si corrió una herramienta después de su nota; el mod, por construcción: retiene el prompt hasta tener respuesta, y sus fallos van en «Sin respuesta o error»",
  "Skill hits": "Aciertos de skills",
  "suggestions that get loaded": "sugerencias que se cargan",
  Missed: "Omitidas",
  "skills loaded without being suggested": "skills cargadas sin que se sugirieran",
  "No answer or error": "Sin respuesta o error",
  "prompts left without help": "prompts que se quedan sin ayuda",
  "Calls at high or above": "Llamadas en high o más",
  "cheaper, but not better by itself": "más barato, pero no mejor por sí solo",
  "Cost per prompt": "Coste por prompt",
  "what the help costs": "lo que cuesta la ayuda",
  "= same": "= igual",
  "{n} pp": "{n} pp",
  better: "mejor",
  worse: "peor",
  "picks each turn’s effort and the advisor gauge":
    "elige el esfuerzo de cada turno y el indicador del advisor",
  "Log Pose has not read any prompt yet: the router still runs on the hook.":
    "Log Pose aún no ha leído ningún prompt: el router sigue corriendo en el hook.",
  "Small sample": "Muestra pequeña",
  "{count} classified prompts in this period: with fewer than {min}, a single prompt moves the percentages by several points.":
    "{count} prompts clasificados en este periodo: con menos de {min}, un solo prompt mueve los porcentajes varios puntos.",
  "Could not read the whole Log Pose log": "No se pudo leer el log de Log Pose entero",
  "{count} unreadable lines. ": "{count} líneas ilegibles. ",
  "Log Pose in this period": "Log Pose en este periodo",
  "if it rises, the effort matrix is wrong": "si sube, la matriz de esfuerzo está mal",
  "{count} changes with its tool, out of {whole} prompts":
    "{count} cambios con su herramienta, de {whole} prompts",
  "if it drops, review the effort matrix": "si baja, revisa la matriz de esfuerzo",
  "no judge verdicts in this period": "ningún veredicto del juez en este periodo",
  "{part} of {whole} turns · falls short in {under} · overshoots in {over}":
    "{part} de {whole} turnos · se queda corto en {under} · se pasa en {over}",
  "if it drops, change the gauge text": "si baja, cambia el texto del indicador",
  "{part} of {whole} turns with a gauge called the advisor as many times as it asked":
    "{part} de {whole} turnos con indicador llamaron al advisor tantas veces como pedía",
  "if it drops, review the gauge rule": "si baja, revisa la regla del indicador",
  "{part} of {whole} classified turns": "{part} de {whole} turnos clasificados",
  "if it drops, review the glossary": "si baja, revisa el glosario",
  "no judged fixes in this period": "ninguna corrección juzgada en este periodo",
  "{part} of {whole} fixes · {missed} words left unfixed":
    "{part} de {whole} correcciones · {missed} palabras sin corregir",
  "Before and after: the hook from {from} to {to}, the four weeks before Log Pose was turned on, against Log Pose in this period":
    "Antes y después: el hook del {from} al {to}, las cuatro semanas antes de activar Log Pose, frente a Log Pose en este periodo",
  "Hook against Log Pose": "Hook frente a Log Pose",
  "No data.": "Sin datos.",
  Metric: "Métrica",
  Change: "Cambio",
  "Hook: {hook} prompts · Log Pose: {mod}. The mod's cost comes from its tokens at Sonnet's price: the log does not carry it, and the part not read from cache is charged as a write, so it errs high{unpriced}. The hook's comes from the prompts that logged it ({logged} of {hook}). Calls per level are the main session's, with no subagents or advisor.":
    "Hook: {hook} prompts · Log Pose: {mod}. El coste del mod sale de sus tokens a precio de Sonnet: el log no lo lleva, y la parte no leída de caché se cobra como escritura, así que se equivoca por arriba{unpriced}. El del hook sale de los prompts que lo registraron ({logged} de {hook}). Las llamadas por nivel son las de la sesión principal, sin subagentes ni advisor.",
  "; {count} calls have no price": "; {count} llamadas no tienen precio",
  "prompts at low or medium, the cheap levels": "prompts en low o medium, los niveles baratos",
  "prompts at high or above, for the hard ones": "prompts en high o más, para los difíciles",
  "{part} of {whole}": "{part} de {whole}",
  "turns that called the advisor as many times as the gauge asked":
    "turnos que llamaron al advisor tantas veces como pidió el indicador",
  "to classify {count} prompts": "por clasificar {count} prompts",
  "level corrections by Opus": "correcciones de nivel de Opus",
  "prompts at steer: a warning only, no level change":
    "prompts en steer: solo un aviso, sin cambio de nivel",
  "turns below the right level: a judge pass is missing":
    "turnos por debajo del nivel correcto: falta una pasada del juez",
  "turns below the level the judge would set": "turnos por debajo del nivel que pondría el juez",
  "Why Opus corrects the level": "Por qué Opus corrige el nivel",
  "Log Pose balance": "Balance de Log Pose",
  "Balance of the period · what it gives against what it costs":
    "Balance del periodo · lo que aporta frente a lo que cuesta",
  Gives: "Aporta",
  Costs: "Cuesta",
  "Your fixed level ({level}) raised {part} of {whole} prompts: you set it in settings.json, apart from the mod, so it counts as neither a hit nor a miss.":
    "Tu nivel fijado ({level}) subió {part} de {whole} prompts: lo pones tú en settings.json, aparte del mod, así que no cuenta ni como acierto ni como fallo.",
  "Levels by difficulty": "Niveles por dificultad",
  "Levels it decides · by how hard the prompt is":
    "Niveles que decide · según lo difícil que es el prompt",
  "No prompts in this period.": "Ningún prompt en este periodo.",
  "{difficulty} · {level}: {part} of {whole}": "{difficulty} · {level}: {part} de {whole}",
  "Continuation: prompts that follow the previous task and inherit its level without being classified.":
    "Continuación: prompts que siguen la tarea anterior y heredan su nivel sin clasificarse.",
  "who spends on each, its price elsewhere, its effort level":
    "quién gasta en cada uno, su precio en otro modelo, su nivel de esfuerzo",
  "Who uses each model": "Quién usa cada modelo",
  "the session, its subagents or the advisor": "la sesión, sus subagentes o el advisor",
  "if subagents or the advisor weigh too much, the cut is there":
    "si los subagentes o el advisor pesan demasiado, el recorte está ahí",
  "No calls in this period.": "Ninguna llamada en este periodo.",
  Model: "Modelo",
  "On another model": "En otro modelo",
  "estimate: the same tokens at another model’s price":
    "estimación: los mismos tokens al precio de otro modelo",
  "how much changing the default model would save":
    "cuánto ahorraría cambiar el modelo por defecto",
  "Actual: {amount}": "Real: {amount}",
  "With {model}: {amount}": "Con {model}: {amount}",
  "At the price of": "Al precio de",
  "{actual} actual → {as} ({sign}{share}). Another model would not spend the same tokens.":
    "{actual} real → {as} ({sign}{share}). Otro modelo no gastaría los mismos tokens.",
  actual: "real",
  "at the other price": "al otro precio",
  "Jira needs to reconnect": "Jira necesita reconectarse",
  "Jira is not responding": "Jira no responde",
  "Reconnect Jira": "Reconectar Jira",
  "Tickets show only their key, with no title or status.":
    "Los tickets solo muestran su clave, sin título ni estado.",
  "Jira is not configured": "Jira no está configurado",
  "Tickets show only their key.": "Los tickets solo muestran su clave.",
  "{amount} API equivalent · ": "{amount} equivalente en API · ",
  " · transcripts read {when}, {files} Claude, Codex and Grok files":
    " · transcripciones leídas {when}, {files} ficheros de Claude, Codex y Grok",
  "No prices": "Sin precios",
  "No model in this period has a price in data/config.json, so the figures are in tokens, and{share} of them are cache reads. With prices, everything switches to cost.":
    "Ningún modelo de este periodo tiene precio en data/config.json, así que las cifras van en tokens, y {share} de ellos son lecturas de caché. Con precios, todo pasa a coste.",
  "Equivalent API cost": "Coste equivalente en la API",
  "Using the prices under pricing in data/config.json; a subscription is not billed per token. Tokens include the cache.":
    "Con los precios de pricing en data/config.json; una suscripción no se factura por token. Los tokens incluyen la caché.",
  "No price, left out of the cost:": "Sin precio, fuera del coste:",
  ". Rows with * carry some of their tokens.": ". Las filas con * llevan parte de sus tokens.",
  "Could not read {n} files": "No se pudieron leer {n} ficheros",
  "What they contain is missing from the figures.": "Lo que contienen falta en las cifras.",
  "the agent transcripts, router logs and Log Pose logs for this period":
    "las transcripciones de los agentes, los logs del router y los de Log Pose de este periodo",
  Usage: "Consumo",
  "share of spend with a skill": "parte del gasto con una skill",
  "pick one to see its whole story": "elige uno para ver toda su historia",
  "if a ticket spikes, open its story and see what made it dearer":
    "si un ticket se dispara, abre su historia y mira qué lo encareció",
  "Where these figures come from": "De dónde salen estas cifras",
  "Could not read a router log": "No se pudo leer un log del router",
  "until {moment}": "hasta {moment}",
  "Previous period": "Periodo anterior",
  "{harness} {percent} % of the quota": "{harness} {percent} % de la cuota",
  Other: "Otros",
  "no folder": "sin carpeta",
  "With ticket": "Con ticket",
  "No ticket": "Sin ticket",
  Origin: "Origen",
  Project: "Proyecto",
  Harness: "Harness",
  US$: "US$",
  "M\u0004Monday": "L",
  "T\u0004Tuesday": "M",
  "W\u0004Wednesday": "X",
  "T\u0004Thursday": "J",
  "F\u0004Friday": "V",
  "S\u0004Saturday": "S",
  "S\u0004Sunday": "D",
  "the week of Claude’s quota": "la semana de la cuota de Claude",
  "the quota week, from the last saved sample":
    "la semana de cuota, desde la última muestra guardada",
  "Monday to Monday: there is no quota reading": "de lunes a lunes: no hay lectura de cuota",
  "the calendar month": "el mes natural",
  Period: "Periodo",
  Month: "Mes",
  "Previous week": "Semana anterior",
  "Previous month": "Mes anterior",
  "Next week": "Semana siguiente",
  "Next month": "Mes siguiente",
  "Back to the current week": "Volver a la semana actual",
  "Back to the current month": "Volver al mes actual",
  "Back to current": "Volver a la actual",
  "Scope and harness": "Alcance y harness",
  Filters: "Filtros",
  Scope: "Alcance",
  "Unit and color by": "Unidad y color por",
  "View: ": "Vista: ",
  Unit: "Unidad",
  "Color by": "Color por",
  "Quota week": "Semana de cuota",
  "in progress": "en curso",
  closed: "cerrado",
  "the agent transcripts for this quota week":
    "las transcripciones de los agentes de esta semana de cuota",
  "the agent transcripts for this month": "las transcripciones de los agentes de este mes",
  "The week in figures": "La semana en cifras",
  "The month in figures": "El mes en cifras",
  "Spent so far": "Gastado hasta ahora",
  Spent: "Gastado",
  "no data from the previous period": "sin datos del periodo anterior",
  "{amount} in the same stretch before": "{amount} en el mismo tramo anterior",
  "Against the same stretch of the previous period": "Frente al mismo tramo del periodo anterior",
  "no price: {tokens} tokens": "sin precio: {tokens} tokens",
  Pace: "Ritmo",
  "Projection at close": "Proyección al cierre",
  "no projection for a single series": "sin proyección para una sola serie",
  "too few hours to project": "muy pocas horas para proyectar",
  "following the shape of your previous {weeks} weeks, between {low} and {high}; the previous one ended at {end}":
    "siguiendo la forma de tus {weeks} semanas anteriores, entre {low} y {high}; el anterior acabó en {end}",
  "at the pace of the last 24 h: there are not yet 2 previous weeks with spend; the previous one ended at {end}":
    "al ritmo de las últimas 24 h: aún no hay 2 semanas anteriores con gasto; el anterior acabó en {end}",
  "whole, to compare": "entero, para comparar",
  "previous period": "periodo anterior",
  "projection and its margin": "proyección y su margen",
  projection: "proyección",
  "Nothing spent in this period with these filters.":
    "Nada gastado en este periodo con estos filtros.",
  "Spend by series": "Gasto por serie",
  Series: "Serie",
  Amount: "Importe",
  Share: "Parte",
  "Cumulative spend by hour": "Gasto acumulado por hora",
  "{anchor} · this Mac only": "{anchor} · solo este Mac",
  "· only {series}": "· solo {series}",
  "Where it comes from · pick one to see it alone": "De dónde sale · elige uno para verlo solo",
  "Where it comes from": "De dónde sale",
  "Nothing spent with these filters.": "Nada gastado con estos filtros.",
  "And {count} more: {amount}.": "Y {count} más: {amount}.",
  "See the story of {key}": "Ver la historia de {key}",
  "in its last {hours} h": "en sus últimas {hours} h",
  "in the last {hours} h": "en las últimas {hours} h",
  "in the last {hours} h; normal at these hours, {rate}/h":
    "en las últimas {hours} h; lo normal a estas horas, {rate}/h",
  "Against the same hours of the week in the previous weeks":
    "Frente a las mismas horas de la semana en las semanas anteriores",
  "No quota samples in this period: the server stores them every 5 minutes since it restarted on this version.":
    "Ninguna muestra de cuota en este periodo: el servidor las guarda cada 5 minutos desde que se reinició con esta versión.",
  "Plan quota": "Cuota del plan",
  "Spend is this Mac's; the quota is the whole account's (claude.ai, the phone, the PC)":
    "El gasto es el de este Mac; la cuota es la de toda la cuenta (claude.ai, el móvil, el PC)",
  "· ≈ {amount} on this Mac per 1 %": "· ≈ {amount} en este Mac por cada 1 %",
  "no session in this period carries its own counter yet":
    "ninguna sesión de este periodo lleva aún su propio contador",
  "if it drops, ingestion loses calls and all spend falls short":
    "si baja, la ingesta pierde llamadas y todo el gasto se queda corto",
  "Our cost for each session against the counter Claude Code writes in its transcript":
    "Nuestro coste de cada sesión frente al contador que Claude Code escribe en su transcripción",
  "{count} sessions on this Mac · outside the transcript {amount}":
    "{count} sesiones en este Mac · fuera de la transcripción {amount}",
  "{count} with a late counter, separate": "{count} con un contador tardío, aparte",
  "In the transcript {inside} · outside {outside}":
    "En la transcripción {inside} · fuera {outside}",
  "When you spend · local day and hour": "Cuándo gastas · día y hora locales",
  "a correction is told apart only by a judge reading the prompt, and none runs yet":
    "una corrección solo se distingue si un juez lee el prompt, y todavía no corre ninguno",
  "Poneglyph's run log covers no whole week yet":
    "el registro de ejecuciones de Poneglyph aún no cubre ninguna semana entera",
  "Sessions you work in": "Sesiones en las que trabajas",
  Sessions: "Sesiones",
  "outside temporary folders, 10 calls or more: headless runs left out":
    "fuera de carpetas temporales, 10 llamadas o más: sin las ejecuciones headless",
  "outside temporary folders; its own sessions and consultations alike":
    "fuera de carpetas temporales; sus propias sesiones y las consultas por igual",
  "outside temporary folders; Grok's own usage records are partial":
    "fuera de carpetas temporales; los registros de uso de Grok son parciales",
  "Sessions started in Codex": "Sesiones iniciadas en Codex",
  "Started by another tool": "Iniciadas por otra herramienta",
  "outside temporary folders; the second line, those Claude Code or codex exec started":
    "fuera de carpetas temporales; la segunda línea, las que iniciaron Claude Code o codex exec",
  "Time one hook run takes, p95 ms": "Tiempo de una ejecución de hook, p95 ms",
  "Grok's own record of each run of Poneglyph's hooks: spawn and wait included":
    "registro propio de Grok de cada ejecución de los hooks de Poneglyph: arranque y espera incluidos",
  "from Poneglyph's run log: the hook's own process, from start to exit; async hooks left out":
    "del registro de ejecuciones de Poneglyph: el proceso del hook, de inicio a salida; sin los hooks asíncronos",
  "Hook runs that failed": "Ejecuciones de hooks que fallaron",
  "of Poneglyph's hook runs Grok records":
    "de las ejecuciones de hooks de Poneglyph que registra Grok",
  "of the runs in Poneglyph's run log": "de las ejecuciones del registro de Poneglyph",
  "{n} sessions in the latest week": "{n} sesiones en la última semana",
  "the ingest has read no {name} call yet": "la ingesta aún no ha leído ninguna llamada de {name}",
  "No {name} sessions read yet": "Aún no se ha leído ninguna sesión de {name}",
  "Sessions where you typed a slash command": "Sesiones en las que escribiste un comando de barra",
  "of the sessions you work in": "de las sesiones en las que trabajas",
  "Sessions that loaded a skill": "Sesiones que cargaron una skill",
  "of the sessions you work in; a skill's text joins the context once loaded":
    "de las sesiones en las que trabajas; el texto de una skill entra en el contexto al cargarla",
  "Spend inside a skill": "Gasto dentro de una skill",
  "of the priced spend of the sessions you work in: calls made while a skill ran":
    "del gasto con precio de tus sesiones: llamadas hechas mientras corría una skill",
  "Tool calls a hook blocked": "Llamadas a herramientas que bloqueó un hook",
  "of the tool calls, subagents included; any hook's block: the transcript names the event, not the script":
    "de las llamadas a herramientas, subagentes incluidos; el bloqueo de cualquier hook: la transcripción nombra el evento, no el script",
  "Instruction files loaded, KB per session": "Ficheros de instrucciones cargados, KB por sesión",
  "CLAUDE.md and the rules each session loaded, from Poneglyph's run log":
    "CLAUDE.md y las reglas que cargó cada sesión, del registro de ejecuciones de Poneglyph",
  "Text hooks add, bytes per prompt": "Texto que añaden los hooks, bytes por prompt",
  "what Claude's transcripts record each hook added, over the prompts typed":
    "lo que las transcripciones de Claude registran que añadió cada hook, sobre los prompts escritos",
  "Skill text loaded, KB per session": "Texto de skills cargado, KB por sesión",
  "the bodies of the skills loaded, subagents included":
    "el cuerpo de las skills cargadas, subagentes incluidos",
  "CLAUDE.md rule checks kept": "Comprobaciones de reglas de CLAUDE.md cumplidas",
  "of the checks that applied to the turns judged: Poneglyph's compliance rules, ported":
    "de las comprobaciones que aplicaban a los turnos juzgados: las reglas de cumplimiento de Poneglyph, portadas",
  "Output style rule checks kept": "Comprobaciones del estilo de salida cumplidas",
  "of the checks that applied to the turns judged: Opus, Sonnet and Haiku turns that ended":
    "de las comprobaciones que aplicaban a los turnos juzgados: turnos de Opus, Sonnet y Haiku que terminaron",
  "Reminders turn-nudges gave, per 100 prompts":
    "Recordatorios que dio turn-nudges, por cada 100 prompts",
  "a duty the turn skipped: the router answer, an English note, harness-config, a question as text":
    "un deber que el turno se saltó: la respuesta al router, una nota en inglés, harness-config, una pregunta como texto",
  "Hook runs that failed or timed out": "Ejecuciones de hooks que fallaron o agotaron el tiempo",
  "of the runs of the {n} hooks settings.json runs: from the run log in a week it covers whole, else where the transcript records the run":
    "de las ejecuciones de los {n} hooks que lanza settings.json: del registro en una semana que cubre entera; si no, donde la transcripción registra la ejecución",
  "What you do": "Lo que haces",
  "you change these": "esto lo cambias tú",
  "; {share} with a slash command": "; {share} con un comando de barra",
  "Prompts that correct the agent": "Prompts que corrigen al agente",
  "What it adds to the context": "Lo que añade al contexto",
  "Hooks add {bytes} bytes per prompt": "Los hooks añaden {bytes} bytes por prompt",
  "; {share} of the sessions loaded a skill": "; {share} de las sesiones cargaron una skill",
  "No prompt in these weeks.": "Ningún prompt en estas semanas.",
  "What it spends": "Lo que gasta",
  "{share} of the spend ran inside a skill.": "{share} del gasto corrió dentro de una skill.",
  "No priced spend in these weeks.": "Ningún gasto con precio en estas semanas.",
  "The added context, in dollars": "El contexto añadido, en dólares",
  "its size is read in bytes; pricing it needs tokens, which no file records for it":
    "su tamaño se lee en bytes; ponerle precio necesita tokens, y ningún fichero los registra",
  "How it runs": "Cómo corre",
  "Poneglyph's hooks": "Los hooks de Poneglyph",
  "{share} of tool calls blocked by a hook":
    "{share} de las llamadas a herramientas bloqueadas por un hook",
  "; {share} of the recorded hook runs failed":
    "; {share} de las ejecuciones de hooks registradas fallaron",
  "No tool calls in these weeks.": "Ninguna llamada a herramientas en estas semanas.",
  "Time one hook run takes, p95": "Tiempo de una ejecución de hook, p95",
  "What comes out": "Lo que sale",
  "the agent under Poneglyph": "el agente con Poneglyph",
  "{style} of the style checks and {doctrine} of the CLAUDE.md checks kept.":
    "Se cumplieron {style} de las comprobaciones de estilo y {doctrine} de las de CLAUDE.md.",
  none: "ninguna",
  "No turn judged in these weeks.": "Ningún turno juzgado en estas semanas.",
  "Reminders turn-nudges gave": "Recordatorios que dio turn-nudges",
  "Turns taken without a correction": "Turnos sin corrección",
  "Codex's rollouts": "los rollouts de Codex",
  "Grok's session files": "los ficheros de sesión de Grok",
  "nothing reads {what} from {files} yet": "nada lee todavía {what} en {files}",
  "Slash commands typed": "Comandos de barra escritos",
  them: "los comandos",
  "Not measurable.": "No se puede medir.",
  "Always-loaded rules, tokens": "Reglas siempre cargadas, tokens",
  "the rules it loaded": "las reglas que cargó",
  "Text hooks add per prompt, tokens": "Texto que añaden los hooks por prompt, tokens",
  "hook output": "la salida de los hooks",
  "Skills loaded": "Skills cargadas",
  "skill loads": "las cargas de skills",
  "which skill a call ran under": "con qué skill corrió una llamada",
  "One hook run takes up to {ms} ms (p95)": "Una ejecución de hook tarda hasta {ms} ms (p95)",
  "; {share} of the runs failed": "; {share} de las ejecuciones fallaron",
  "No hook run recorded yet.": "Aún no hay ninguna ejecución de hook registrada.",
  "Timed-out hook runs": "Ejecuciones de hooks que agotaron el tiempo",
  "a hook Codex kills writes no line to the run log":
    "un hook que Codex mata no escribe ninguna línea en el registro",
  "Grok's record says only whether a run succeeded":
    "el registro de Grok solo dice si una ejecución salió bien",
  "Hook runs": "Ejecuciones de hooks",
  "no run recorded for this harness yet":
    "aún no hay ninguna ejecución registrada para este harness",
  "Turns that keep the style rules": "Turnos que cumplen las reglas de estilo",
  turns: "los turnos",
  "Cost and effect, week by week": "Coste y efecto, semana a semana",
  "last 7 quota weeks · hollow point: week in progress · dashed line: a change":
    "últimas 7 semanas de cuota · punto hueco: semana en curso · línea discontinua: un cambio",
  "the agent transcripts and the hook settings of the last 7 quota weeks":
    "las transcripciones de los agentes y la configuración de hooks de las últimas 7 semanas de cuota",
  "No failures": "Sin fallos",
  "every model has a price in the configuration": "cada modelo tiene precio en la configuración",
  "Health in this period": "Salud en este periodo",
  "which hook to fix": "qué hook arreglar",
  "{runs} runs · {blocks} blocks ({share})": "{runs} ejecuciones · {blocks} bloqueos ({share})",
  "{total} in total · {perSession} per session": "{total} en total · {perSession} por sesión",
  "Router answers": "Respuestas del router",
  "if it rises, go back to the hook or review the classifying model":
    "si sube, vuelve al hook o revisa el modelo que clasifica",
  "no answer or error · {late} late · {errors} errors of {runs}":
    "sin respuesta o error · {late} tarde · {errors} errores de {runs}",
  "median {p50} · p90 {p90}": "mediana {p50} · p90 {p90}",
  "no router data in this period": "sin datos del router en este periodo",
  "two in a row switch Log Pose to notify only (steer)":
    "dos seguidas pasan Log Pose a solo avisar (steer)",
  "in {changes} level changes · {steer} prompts in steer":
    "en {changes} cambios de nivel · {steer} prompts en steer",
  "no Log Pose in this period": "sin Log Pose en este periodo",
  "No price": "Sin precio",
  "a model with no price leaves its spend out of the cost":
    "un modelo sin precio deja su gasto fuera del coste",
  Unreadable: "Ilegibles",
  "what is not read is missing from every figure": "lo que no se lee falta en todas las cifras",
  "{transcripts} transcripts · {router} router lines · {pose} from Log Pose":
    "{transcripts} transcripciones · {router} líneas del router · {pose} de Log Pose",
  "Skill reach": "Alcance de las skills",
  "if it drops, the skills do not cover the daily work":
    "si cae, las skills no cubren el trabajo diario",
  "of usage, with a skill active": "del uso, con una skill activa",
  "few distinct ones point to skills nobody loads: check the Inventory to see which":
    "pocas distintas apuntan a skills que nadie carga: mira el inventario para ver cuáles",
  "per session · {loads} loads · {distinct} distinct":
    "por sesión · {loads} cargas · {distinct} distintas",
  "{count} failure": "{count} fallo",
  "{count} failures": "{count} fallos",
  " or ": " ni ",
  "Not split by {by}; amounts in {unit}.": "Sin desglose por {by}; importes en {unit}.",
  "Not split by {by}.": "Sin desglose por {by}.",
  "Amounts in {unit} only.": "Importes solo en {unit}.",
  "input {input} · cache read {cacheRead} · cache write {cacheWrite} · output {output}":
    "entrada {input} · lectura de caché {cacheRead} · escritura de caché {cacheWrite} · salida {output}",
  "Skill router": "Router de skills",
  "reads each prompt, suggests skills, fixes the dictation":
    "lee cada prompt, sugiere skills, corrige el dictado",
  "The router has not read any prompt in this period.":
    "El router no ha leído ningún prompt en este periodo.",
  "Judged on Log Pose's own: {part} of {whole}": "Juzgado sobre las de Log Pose: {part} de {whole}",
  "The router in this period": "El router en este periodo",
  "if it drops, review the rubric or the skill catalog":
    "si baja, revisa la rúbrica o el catálogo de skills",
  "{part} of {whole} suggestions were loaded before the next prompt":
    "{part} de {whole} sugerencias se cargaron antes del siguiente prompt",
  "{count} the model had already loaded on its own":
    "{count} ya las había cargado el modelo por su cuenta",
  "which skills to add to the catalog or to its memory":
    "qué skills añadir al catálogo o a su memoria",
  "{part} of {whole} skills loaded in a turn it read, without suggesting them":
    "{part} de {whole} skills cargadas en un turno que leyó, sin sugerirlas",
  "Leaves out {skills}: Log Pose asks for them before a tool call, so no router suggests them":
    "Deja fuera {skills}: Log Pose las pide antes de una llamada a herramienta, así que ningún router las sugiere",
  " and ": " y ",
  "a note that arrives late is read by no one": "una nota que llega tarde no la lee nadie",
  "{part} of {whole} notes arrived while the turn was live: the hook's, with a tool call after them; Log Pose's, by answering before the turn starts":
    "{part} de {whole} notas llegaron con el turno en marcha: las del hook, con una llamada a herramienta después; las de Log Pose, al responder antes de que empiece el turno",
  "Suggested → loaded": "Sugeridas → cargadas",
  "suggestions and whether the session loaded them": "sugerencias y si la sesión las cargó",
  "which skill to rewrite or remove from the router catalog":
    "qué skill reescribir o quitar del catálogo del router",
  "No suggestions in this period.": "Ninguna sugerencia en este periodo.",
  Suggested: "Sugeridas",
  Loaded: "Cargadas",
  "loaded by the session, never suggested": "cargadas por la sesión, nunca sugeridas",
  "which skill to add to the router catalog or to its memory":
    "qué skill añadir al catálogo del router o a su memoria",
  "None: every loaded skill was suggested.": "Ninguna: se sugirieron todas las skills cargadas.",
  "Week by week": "Semana a semana",
  "hit rate and notes on time, Monday to Sunday":
    "tasa de acierto y notas a tiempo, de lunes a domingo",
  "see whether a router or Log Pose change improved or worsened the figures":
    "ver si un cambio en el router o en Log Pose mejoró o empeoró las cifras",
  "No weeks with the router.": "Ninguna semana con el router.",
  Prompts: "Prompts",
  "With Log Pose": "Con Log Pose",
  "On time": "A tiempo",
  "A suggestion counts if the session loads it within the next 30 minutes, before the next prompt.":
    "Una sugerencia cuenta si la sesión la carga en los 30 minutos siguientes, antes del siguiente prompt.",
  "{count} prompts with no identifiable session, left out of the hit rate. ":
    "{count} prompts sin sesión identificable, fuera de la tasa de acierto. ",
  "If the router fails or is slow, see Tooling.":
    "Si el router falla o va lento, mira Herramientas.",
  "{part} of {whole} loaded": "{part} de {whole} cargadas",
  "{week} · {series}: {share} ({part} of {whole})":
    "{week} · {series}: {share} ({part} de {whole})",
  "Engine of each week": "Motor de cada semana",
  "{week} · {part} of {whole} prompts with Log Pose":
    "{week} · {part} de {whole} prompts con Log Pose",
  "{count} time the model launched it as a subagent: that spend goes under Subagents. ":
    "{count} vez el modelo la lanzó como subagente: ese gasto va en Subagentes. ",
  "{count} times the model launched it as a subagent: that spend goes under Subagents. ":
    "{count} veces el modelo la lanzó como subagente: ese gasto va en Subagentes. ",
  "no goal: no hook weeks to compare": "sin objetivo: no hay semanas del hook con que comparar",
  "no goal: Log Pose is on time by design": "sin objetivo: Log Pose llega a tiempo por diseño",
  "no goal yet: nothing before Log Pose": "aún sin objetivo: no hay nada antes de Log Pose",
  "no goal yet: needs four judged weeks": "aún sin objetivo: hacen falta cuatro semanas juzgadas",
  "above {label} {base}": "por encima de {label} {base}",
  "below {label} {base}": "por debajo de {label} {base}",
  "All tickets": "Todos los tickets",
  "with and without a ticket": "con y sin ticket",
  "branches or folders with no key": "branches o carpetas sin clave",
  goal: "objetivo",
  "Jira does not know this key": "Jira no conoce esta clave",
  "{share} of the usage of the whole history": "{share} del consumo de toda la historia",
  "{share} of the usage of this period": "{share} del consumo de este periodo",
  "since {date}": "desde el {date}",
  "Open ticket": "Abrir ticket",
  "No sessions in this period.": "Ninguna sesión en este periodo.",
  "Sessions · {count} · {hours} h active": "Sesiones · {count} · {hours} h activas",
  "and {count} smaller": "y {count} más pequeñas",
  "None.": "Ninguno.",
  Efficiency: "Eficiencia",
  "Per active hour": "Por hora activa",
  "average: {value}": "media: {value}",
  "Read from cache": "Leído de caché",
  "trend · with what": "tendencia · con qué",
  "trend · with what · vs. before": "tendencia · con qué · vs. antes",
  "Its whole history, not only this period.": "Toda su historia, no solo este periodo.",
  "{count} ticket": "{count} ticket",
  "{count} tickets": "{count} tickets",
  "above the hook beyond noise": "por encima del hook, más allá del ruido",
  "level with the hook within noise": "a la par del hook, dentro del ruido",
  "below the hook beyond noise": "por debajo del hook, más allá del ruido",
  "has no data this week": "no tiene datos esta semana",
  "Your decisions": "Tus decisiones",
  "Subagents run off Opus as much as before Log Pose or more; the rest has no baseline yet.":
    "Los subagentes corren fuera de Opus tanto como antes de Log Pose o más; el resto aún no tiene referencia.",
  "Subagents run on Opus more than the median week before Log Pose.":
    "Los subagentes corren en Opus más que la semana mediana antes de Log Pose.",
  "Subagents run on Opus more than any week before Log Pose.":
    "Los subagentes corren en Opus más que cualquier semana antes de Log Pose.",
  "Under {min} $ of subagent spend in the latest week: nothing to judge yet.":
    "Menos de {min} $ de gasto de subagentes en la última semana: aún no hay nada que juzgar.",
  "Subagent spend off Opus": "Gasto de subagentes fuera de Opus",
  "off Opus": "fuera de Opus",
  "green ≥ 50.2 % · amber ≥ 43.9 % · hollow = under {min} $ of subagent spend, no verdict":
    "verde ≥ 50,2 % · ámbar ≥ 43,9 % · hueco = menos de {min} $ de gasto de subagentes, sin veredicto",
  "Turns your session floor raised": "Turnos que subió el mínimo de tu sesión",
  raised: "subidos",
  "no baseline: the floor only exists with Log Pose":
    "sin referencia: el mínimo solo existe con Log Pose",
  "Delegation: subagent share of spend": "Delegación: parte del gasto en subagentes",
  subagents: "subagentes",
  "no verdict: more delegation is not better by itself":
    "sin veredicto: delegar más no es mejor por sí solo",
  "Log Pose calibration": "Calibración de Log Pose",
  "the mod's rules": "las reglas del mod",
  "Nothing to compare before Log Pose; the judge gets a baseline at four judged weeks.":
    "No hay nada que comparar antes de Log Pose; el juez tiene referencia con cuatro semanas juzgadas.",
  "Effort well set": "Esfuerzo bien puesto",
  "the judge agrees": "el juez está de acuerdo",
  "judge's verdict · latest week: {judged} of {turns} turns judged":
    "veredicto del juez · última semana: {judged} de {turns} turnos juzgados",
  "judge's verdict · no week judged yet": "veredicto del juez · aún no hay ninguna semana juzgada",
  "judge's verdict · latest week: set higher than the judge's in {over}, lower in {under}":
    "veredicto del juez · última semana: más alto que el del juez en {over}, más bajo en {under}",
  followed: "seguido",
  "Main agent at high or above": "Agente principal en high o más",
  "high or above": "high o más",
  "xhigh or above": "xhigh o más",
  "share of calls · no band: calls cluster in turns":
    "parte de las llamadas · sin banda: las llamadas se agrupan por turnos",
  " · 10 Oct: high → medium, cause not found": " · 10 oct: high → medium, causa no encontrada",
  "Advisor spend": "Gasto del advisor",
  "shared: Log Pose's gauge and you": "compartido: el indicador de Log Pose y tú",
  "Within the range of the weeks before Log Pose.":
    "Dentro del rango de las semanas antes de Log Pose.",
  "Above the median week before Log Pose, within the worst.":
    "Por encima de la semana mediana antes de Log Pose, dentro de la peor.",
  "Above every week before Log Pose.": "Por encima de todas las semanas antes de Log Pose.",
  "No priced spend in the latest week.": "Ningún gasto con precio en la última semana.",
  "Outside gauge turns it is {share}, in the old range: the rise is on gauge turns.":
    "Fuera de los turnos del indicador es {share}, en el rango anterior: la subida está en los turnos del indicador.",
  "Outside gauge turns it is {share}, also above the old range.":
    "Fuera de los turnos del indicador es {share}, también por encima del rango anterior.",
  "Advisor share of spend": "Parte del gasto en el advisor",
  "all advisor spend": "todo el gasto del advisor",
  "on gauge turns (Log Pose)": "en turnos del indicador (Log Pose)",
  "green ≤ 9.2 % · amber ≤ 11.5 % · from the 4 weeks before Log Pose":
    "verde ≤ 9,2 % · ámbar ≤ 11,5 % · de las 4 semanas antes de Log Pose",
  "Skill routing: Log Pose against the hook": "Enrutado de skills: Log Pose frente al hook",
  "Poneglyph's router": "el router de Poneglyph",
  "No hook weeks to compare with.": "No hay semanas del hook con que comparar.",
  "Hit rate {hit}; missed skills {missed}.": "Tasa de acierto {hit}; skills omitidas {missed}.",
  hook: "hook",
  "hook {base}": "hook {base}",
  "green when the band is above the hook's last four weeks":
    "verde cuando la banda está por encima de las cuatro últimas semanas del hook",
  "Missed skills, without the two phase-hint skills":
    "Skills omitidas, sin las dos skills de pista de fase",
  "with the phase-hint skills": "con las skills de pista de fase",
  "green when the band is under the hook's last four weeks":
    "verde cuando la banda está por debajo de las cuatro últimas semanas del hook",
  "no verdict: Log Pose answers before the turn starts, so it is always on time":
    "sin veredicto: Log Pose responde antes de que empiece el turno, así que siempre llega a tiempo",
  "no verdict": "sin veredicto",
  "How you use AI, week by week": "Cómo usas la IA, semana a semana",
  "last 7 quota weeks · hollow point: week in progress or too little to judge · dashed line: a change":
    "últimas 7 semanas de cuota · punto hueco: semana en curso o demasiado poco para juzgar · línea discontinua: un cambio",
  "the agent transcripts, router logs and Log Pose logs of the last 7 quota weeks":
    "las transcripciones de los agentes, los logs del router y los de Log Pose de las últimas 7 semanas de cuota",
  "Each figure and verdict reads the latest week with data.":
    "Cada cifra y cada veredicto leen la última semana con datos.",
  "Not measurable": "No medible",
  "not measurable": "no medible",
  "95 % band": "banda del 95 %",
  "{figure} by week: {value} in the latest week":
    "{figure} por semana: {value} en la última semana",
  "{week} week · {series}: {value}{counts}": "semana del {week} · {series}: {value}{counts}",
  " ({part} of {whole})": " ({part} de {whole})",
};
