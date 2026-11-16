import { createStore } from "../../store.ts";
import type { Camera } from "./canvas-layout.ts";

// The Canvas's camera, kept while the page lives, so "Back" finds it where it was. null:
// fit everything, and keep fitting as the window changes, until the user moves it.
export const camera = createStore<Camera | null>(null);

// A card the camera should bring into sight, asked from outside the Canvas (the palette, the
// next one waiting). The Canvas knows where each card is: it moves the camera and clears this.
export const cameraTarget = createStore<string | null>(null);

export const focusOn = (id: string) => cameraTarget.set(id);

// The card the camera follows, with the cards it launches. Set by `follow`; the Canvas clears
// it when the user moves the camera (wheel, drag, zoom, fit, Esc) or the card leaves.
export const following = createStore<string | null>(null);
export const follow = (id: string | null) => following.set(id);
