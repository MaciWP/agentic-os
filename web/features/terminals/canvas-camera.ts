import { createStore } from "../../store.ts";
import type { Camera } from "./canvas-layout.ts";

// The Canvas's camera, kept while the page lives, so "Back" finds it where it was. null:
// open at 1:1 (fitReadable), and keep it so as the window changes, until the user moves it.
export const camera = createStore<Camera | null>(null);

// The row the bands wrap at (rowFor), set when the Canvas first measures itself and when it is
// arranged; null until then. Kept while the page lives, never changed by a resize.
export const canvasRow = createStore<number | null>(null);

// A card the camera should bring into sight, asked from outside the Canvas (the palette, the
// next one waiting). The Canvas knows where each card is: it moves the camera and clears this.
export const cameraTarget = createStore<string | null>(null);

export const focusOn = (id: string) => cameraTarget.set(id);

// The card the camera follows, with the cards it launches. Set by `follow`; the Canvas clears
// it when the user moves the camera (wheel, drag, zoom, fit, Esc) or the card leaves.
export const following = createStore<string | null>(null);
export const follow = (id: string | null) => following.set(id);

// The user's own move of the camera: it ends a follow. null goes back to the 1:1 opening (fitReadable).
export const moveCamera = (next: Camera | null) => {
  follow(null);
  camera.set(next);
};
