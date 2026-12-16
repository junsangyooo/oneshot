import type { GameManifest } from "../manifest";

/* Two catalog games, one screen: the liar game and its fool variant. */
const screen = () => import("./LiarGameScreen").then((m) => m.LiarGameScreen);

export const liarManifest: GameManifest = { id: "liar", screen, glyph: "◎", keyLine: 3, thumb: true, layout: { focus: "seats" } };
export const foolLiarManifest: GameManifest = { id: "fool-liar", screen, glyph: "✕", keyLine: 2, thumb: true, layout: { focus: "seats" } };
