import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";

/* Hand cover (frame-contract `secret_covered`): a hand game covers the
   private zone when the app comes back to the foreground, until it is tapped.
   A socket blip alone does not cover. Shared by upstage, allout and tile. */
export const useHandCover = (): readonly [boolean, () => void] => {
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    let wasHidden = document.visibilityState === "hidden";
    const onChange = () => {
      if (document.visibilityState === "hidden") wasHidden = true;
      else if (wasHidden) {
        wasHidden = false;
        setCovered(true);
      }
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return [covered, useCallback(() => setCovered(false), [])] as const;
};

/** The cover itself: one button over the hand. `art` is the game's card back. */
export const HandCover = ({ label, onOpen, art }: { label: string; onOpen: () => void; art?: ReactNode }) => (
  <button type="button" className="gf-cover hk-cover" onClick={onOpen}>
    {art}
    <span className="gf-cover__label hk-cover__label">{label}</span>
  </button>
);
