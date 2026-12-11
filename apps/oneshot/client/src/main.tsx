import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
// Self-hosted fonts (OFL): no font CDN. The Korean faces ship as ~100 small
// unicode-range slices each, so a phone downloads only the slices a screen
// uses (and only the active theme's families).
import "@fontsource/do-hyeon/400.css";
import "@fontsource/gothic-a1/400.css";
import "@fontsource/gothic-a1/700.css";
import "@fontsource/ibm-plex-sans-kr/400.css";
import "@fontsource/ibm-plex-sans-kr/700.css";
import "@fontsource/archivo-black/latin-400.css";
import "@fontsource/press-start-2p/latin-400.css";
// tokens, then the base layer (reset + derived values), the kit, the hub screens
import "./design/tokens.generated.css";
import "./design/base.css";
import "./design/kit.css";
import "./app/hub.css";
// game frame, then each migrated game's stage styles
import "./games/frame/frame.css";
import "./games/dice/dice.css";
import "./games/roulette/roulette.css";
import "./games/upstage/upstage.css";
import "./games/allout/allout.css";
import "./games/rummikub/rummikub.css";
import "./games/sudoku/sudoku.css";
import "./games/secret/secret.css";
import "./games/liar/liar.css";
import "./games/kinggame/kinggame.css";
import "./games/chess/duel.css";
import "./games/chess/chess.css";
import "./games/gomoku/gomoku.css";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element not found");
}

createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
