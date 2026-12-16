import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
// Self-hosted fonts (OFL): no font CDN. The Korean faces ship as ~100 small
// unicode-range slices each, so a phone downloads only the slices a screen
// uses. Do Hyeon (display) is shared by both themes; the body and numeral
// faces are per theme and load with the theme (theme/fonts.ts).
import "@fontsource/do-hyeon/400.css";
// tokens, then the base layer (reset + derived values), the kit, the hub screens
import "./design/tokens.generated.css";
import "./design/base.css";
import "./design/kit.css";
import "./app/hub.css";
// game frame, then each migrated game's stage styles
import "./games/frame/frame.css";
import "./games/lobbySetup.css";
import "./games/dice/dice.css";
import "./games/roulette/roulette.css";
import "./games/hand/hand.css";
import "./games/upstage/upstage.css";
import "./games/allout/allout.css";
import "./games/rummikub/rummikub.css";
import "./games/sudoku/sudoku.css";
import "./games/stopwatch/stopwatch.css";
import "./games/loop/loop.css";
import "./games/secret/secret.css";
import "./games/liar/liar.css";
import "./games/kinggame/kinggame.css";
import "./games/duel/duel.css";
import "./games/chess/chess.css";
import "./games/gomoku/gomoku.css";

// No global vite:preloadError reload: a lazy chunk of an older build that is
// gone from the server rejects its import, and only the screen that needs it
// reloads (games/registry useLoaded → app/freshBuild). Background preloads
// and the bold font stylesheet fail silently.

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element not found");
}

createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
