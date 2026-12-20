import { expect, test } from "bun:test";
import { fieldAtFocus, joinDictated, registerField } from "./field-target.ts";

// An object stands for the element: the registry keys by it and asks whether it is on the page.
const element = (isConnected = true) => ({ isConnected }) as Element;

test("the focused field takes its own terminal's dictation, and only while registered", () => {
  const el = element();
  const got: string[] = [];
  const drop = registerField(el, "t1", {
    current: (text) => {
      got.push(text);
      return true;
    },
  });
  expect(fieldAtFocus("t1", el)?.("hola ")).toBe(true);
  expect(got).toEqual(["hola "]);
  // Another card's dictation (the Canvas pins one) never lands here.
  expect(fieldAtFocus("t2", el)).toBeNull();
  drop();
  expect(fieldAtFocus("t1", el)).toBeNull();
});

test("an unregistered focus, or none, takes nothing", () => {
  expect(fieldAtFocus("t1", element())).toBeNull();
  expect(fieldAtFocus("t1", null)).toBeNull();
});

test("the insert read at release is the field's latest", () => {
  const el = element();
  const insert = { current: (_: string) => false };
  registerField(el, "t1", insert);
  const at = fieldAtFocus("t1", el);
  insert.current = () => true;
  expect(at?.("x")).toBe(true);
});

test("a field taken off the page before the text came back takes nothing", () => {
  const el = element();
  const got: string[] = [];
  registerField(el, "t1", { current: (text) => got.push(text) > 0 });
  const at = fieldAtFocus("t1", el);
  (el as { isConnected: boolean }).isConnected = false;
  expect(at?.("hola ")).toBe(false);
  expect(got).toEqual([]);
});

test("dictated text follows what is written, one space between", () => {
  expect(joinDictated("", "hola ")).toBe("hola ");
  expect(joinDictated("ya", "hola ")).toBe("ya hola ");
  expect(joinDictated("ya ", "hola ")).toBe("ya hola ");
});
