import { useCallback, useState } from "react";
import type { TurnSecondsOption } from "@oneshot/shared";
import { TURN_SECONDS_OPTIONS } from "@oneshot/shared";

/* What the host picked in a game's setup step, kept for this tab.
   "한 판 더" opens a fresh setup screen, and so does a refresh in the middle of
   one: without this the rounds / category / mode silently fell back to the
   defaults and the host had to pick everything again every game.
   sessionStorage (not localStorage): it is the table's choice for tonight, not
   a personal preference. A stored value that no longer validates is ignored. */
const PREFIX = "oneshot.setup.";
const memory = new Map<string, unknown>();

const read = <T,>(key: string, valid: (value: unknown) => value is T): T | undefined => {
  if (memory.has(key)) {
    const kept = memory.get(key);
    return valid(kept) ? kept : undefined;
  }
  try {
    const raw = globalThis.sessionStorage?.getItem(PREFIX + key);
    if (raw == null) return undefined;
    const parsed: unknown = JSON.parse(raw);
    return valid(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

const write = (key: string, value: unknown): void => {
  memory.set(key, value);
  try {
    globalThis.sessionStorage?.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    /* private mode / full storage: remembered in memory only */
  }
};

export const readSetupMemory = read;
export const writeSetupMemory = write;

export const useSetupMemory = <T,>(
  key: string,
  initial: T,
  valid: (value: unknown) => value is T,
): [T, (next: T | ((prev: T) => T)) => void] => {
  const [value, setValue] = useState<T>(() => read(key, valid) ?? initial);
  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const resolved = typeof next === "function" ? (next as (prev: T) => T)(prev) : next;
        write(key, resolved);
        return resolved;
      });
    },
    [key],
  );
  return [value, set];
};

export const isIntIn =
  (min: number, max: number) =>
  (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
export const isBool = (value: unknown): value is boolean => typeof value === "boolean";
export const isOneOf =
  <T,>(options: readonly T[]) =>
  (value: unknown): value is T =>
    options.includes(value as T);
export const isTurnSeconds = isOneOf<TurnSecondsOption>(TURN_SECONDS_OPTIONS);
