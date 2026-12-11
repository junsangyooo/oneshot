import { useEffect, useRef } from "react";

/* Back button = "leave the room?" — one sentinel history entry is kept on top
   while a room screen (lobby, game, results) is mounted; popping it re-arms it
   and asks. Without it, Back silently walks out of the app and everyone else
   sees the seat as dropped. */
export const useBackGuard = (onBack: () => void): void => {
  const handler = useRef(onBack);
  handler.current = onBack;
  useEffect(() => {
    const arm = () => {
      if ((window.history.state as { gf?: number } | null)?.gf !== 1) {
        window.history.pushState({ gf: 1 }, "");
      }
    };
    arm();
    const onPop = () => {
      arm();
      handler.current();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
};
