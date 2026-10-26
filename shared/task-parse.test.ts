import { describe, expect, test } from "bun:test";
import { parseTask } from "./task-parse.ts";

// Friday 16 October 2026, 10:00 local.
const NOW = new Date(2026, 9, 16, 10, 0);
type Kind = "day" | "time" | "priority" | "about";
const p = (text: string, drop: string[] = []) =>
  parseTask(text, NOW, new Set(drop as Kind[]), "es");
const en = (text: string, drop: string[] = []) => parseTask(text, NOW, new Set(drop as Kind[]));

describe("parseTask in Spanish", () => {
  test("nothing found: the defaults", () => {
    expect(p("Llamar a Ana")).toEqual({
      title: "Llamar a Ana",
      dueOn: null,
      dueHm: null,
      priority: 0,
      about: null,
      chips: [],
    });
  });

  test("mañana 16:00 llamar ! is tomorrow at four, urgent", () => {
    expect(p("mañana 16:00 llamar !")).toMatchObject({
      title: "llamar",
      dueOn: "2026-10-17",
      dueHm: "16:00",
      priority: 1,
    });
  });

  test("the longest day words win, and por la mañana is not tomorrow", () => {
    expect(p("pasado mañana revisar").dueOn).toBe("2026-10-18");
    expect(p("manana revisar").dueOn).toBe("2026-10-17");
    expect(p("revisar por la mañana").dueOn).toBeNull();
    expect(p("hoy enviar").dueOn).toBe("2026-10-16");
  });

  test("a weekday is the next one; today's weekday is a week away", () => {
    expect(p("el lunes demo").dueOn).toBe("2026-10-19");
    expect(p("viernes cierre").dueOn).toBe("2026-10-23");
    expect(p("el miércoles").title).toBe("el miércoles");
    expect(p("informe el miércoles").title).toBe("informe");
  });

  test("a day of the month already gone is next month's; a date with a slash too", () => {
    expect(p("pagar el 20").dueOn).toBe("2026-10-20");
    expect(p("pagar el 3").dueOn).toBe("2026-11-03");
    expect(p("pagar el día 31").dueOn).toBe("2026-10-31");
    expect(p("factura 5/11").dueOn).toBe("2026-11-05");
    expect(p("factura 1/10").dueOn).toBe("2027-10-01");
  });

  test("a las 1–7 is afternoon unless said otherwise; a time alone is today", () => {
    expect(p("llamar a las 4")).toMatchObject({
      dueHm: "16:00",
      dueOn: "2026-10-16",
      title: "llamar",
    });
    expect(p("llamar a las 9")).toMatchObject({ dueHm: "09:00" });
    expect(p("tren a las 6 de la mañana").dueHm).toBe("06:00");
    expect(p("demo a las 5:30").dueHm).toBe("17:30");
    expect(p("demo 9:15").dueHm).toBe("09:15");
    expect(p("demo 16h").dueHm).toBe("16:00");
  });

  test("urgency words stay in the title; no urgente is not urgent", () => {
    expect(p("revisar contrato urgente")).toMatchObject({
      priority: 1,
      title: "revisar contrato urgente",
    });
    expect(p("revisar, no urgente").priority).toBe(0);
    expect(p("importante: firmar").priority).toBe(1);
    expect(p("firmar!")).toMatchObject({ priority: 1, title: "firmar" });
    expect(p("¡Hola! qué tal").priority).toBe(0);
  });

  test("a ticket key is what the task is about and stays in the title", () => {
    expect(p("revisar PR de ABC-123")).toMatchObject({
      about: "ABC-123",
      title: "revisar PR de ABC-123",
    });
    expect(p("revisar abc-123").about).toBeNull();
  });

  test("a removed chip leaves its words in the title and its field empty", () => {
    expect(p("mañana 16:00 llamar", ["day"])).toMatchObject({
      title: "mañana llamar",
      dueOn: "2026-10-16",
      dueHm: "16:00",
    });
    expect(p("llamar mañana", ["day"])).toMatchObject({ title: "llamar mañana", dueOn: null });
  });

  test("chips name what was found, in words", () => {
    expect(p("mañana a las 4 ABC-1 !").chips).toEqual([
      { kind: "day", label: "mañana" },
      { kind: "time", label: "16:00" },
      { kind: "priority", label: "priority" },
      { kind: "about", label: "ABC-1" },
    ]);
    expect(p("el lunes").chips[0]?.label).toBe("lun, 19 oct");
  });
});

describe("parseTask in English", () => {
  test("the day words, longest first", () => {
    expect(en("call Ana tomorrow 4pm !")).toMatchObject({
      title: "call Ana",
      dueOn: "2026-10-17",
      dueHm: "16:00",
      priority: 1,
    });
    expect(en("the day after tomorrow review").dueOn).toBe("2026-10-18");
    expect(en("send it today").dueOn).toBe("2026-10-16");
    expect(en("demo on Monday")).toMatchObject({ dueOn: "2026-10-19", title: "demo" });
    expect(en("Friday release").dueOn).toBe("2026-10-23");
  });

  test("a date is month first; a day of the month needs its ordinal", () => {
    expect(en("invoice 11/5").dueOn).toBe("2026-11-05");
    expect(en("invoice 10/1").dueOn).toBe("2027-10-01");
    expect(en("pay on the 20th").dueOn).toBe("2026-10-20");
    expect(en("pay the 3rd").dueOn).toBe("2026-11-03");
    expect(en("read the 5 tests").dueOn).toBeNull();
  });

  test("am and pm say the half of the day; at 1–7 alone is the afternoon", () => {
    expect(en("call at 4")).toMatchObject({ dueHm: "16:00", dueOn: "2026-10-16", title: "call" });
    expect(en("call at 9").dueHm).toBe("09:00");
    expect(en("train at 6am").dueHm).toBe("06:00");
    expect(en("lunch 12pm").dueHm).toBe("12:00");
    expect(en("deploy 12am").dueHm).toBe("00:00");
    expect(en("demo at 5:30").dueHm).toBe("17:30");
    expect(en("demo 9:15 pm").dueHm).toBe("21:15");
    expect(en("demo 14:30").dueHm).toBe("14:30");
  });

  test("urgency words stay in the title; not urgent is not urgent", () => {
    expect(en("review contract urgent")).toMatchObject({
      priority: 1,
      title: "review contract urgent",
    });
    expect(en("review, not urgent").priority).toBe(0);
    expect(en("sign asap").priority).toBe(1);
  });

  test("chips name what was found, dates in the en-US format", () => {
    expect(en("tomorrow at 4 ABC-1 !").chips).toEqual([
      { kind: "day", label: "tomorrow" },
      { kind: "time", label: "16:00" },
      { kind: "priority", label: "priority" },
      { kind: "about", label: "ABC-1" },
    ]);
    expect(en("on Monday").chips[0]?.label).toBe("Mon, Oct 19");
    expect(en("tomorrow call", ["day"])).toMatchObject({ title: "tomorrow call", dueOn: null });
  });
});
