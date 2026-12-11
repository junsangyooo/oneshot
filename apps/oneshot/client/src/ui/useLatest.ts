import { useRef } from "react";
import type { RefObject } from "react";

/** A ref that always holds this render's value. For effects that react to ONE
    signal (a sequence number, `open`) but must read whatever else is current
    when they fire: listing those values as dependencies would re-run the
    effect on every unrelated change, and leaving them out reads stale ones. */
export const useLatest = <T>(value: T): RefObject<T> => {
  const ref = useRef(value);
  ref.current = value;
  return ref;
};
