import { useEffect, useState } from "react";

/* Reveal hold (frame-contract C3): while a reveal animation runs, the status
   line, seat badges and result move must not show the result yet.
   `until` is the epoch ms the animation ends; returns true once it has passed.
   Set `until` during render when the triggering state arrives (not in an
   effect) so the result never paints for one frame first. */
export const useRevealHold = (until: number): boolean => {
  const [, tick] = useState(0);
  useEffect(() => {
    const wait = until - Date.now();
    if (wait <= 0) return;
    const timer = setTimeout(() => tick((n) => n + 1), wait + 40);
    return () => clearTimeout(timer);
  }, [until]);
  return Date.now() >= until;
};
