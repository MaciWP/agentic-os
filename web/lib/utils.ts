import { createCn } from "cn/config";

// The plain `cn` reads the custom size steps of tokens.css as colours: `cn("text-ui", "text-ink-2")`
// returns `text-ink-2`. Naming them in the font-size group keeps a size beside a colour.
export const cn = createCn({ extend: { classGroups: { "font-size": [{ text: ["ui", "2xs"] }] } } });
