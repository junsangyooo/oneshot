import { describe, expect, it } from "vitest";
import { LIAR_CATEGORY_IDS, gameCatalog } from "@oneshot/shared";
import { lookup } from "./index";

/* Keys built at run time (t(`rummikub.tile.${color}`)) are invisible to a grep
   for missing keys: a value nobody listed shows up on screen as the raw key
   ("rummikub.tile.red 10" in a toast — UX QA partyB F1). Every dynamic family
   used by the party games is spelled out here against its real value set. */
const FAMILIES: Array<{ name: string; keys: string[] }> = [
  { name: "tile colours", keys: ["red", "blue", "orange", "black", "joker"].map((c) => `rummikub.tile.${c}`) },
  { name: "liar categories", keys: LIAR_CATEGORY_IDS.map((id) => `liarcat.${id}`) },
  {
    name: "king modes",
    keys: ["free", "mild", "spicy", "custom"].flatMap((m) => [`king.mode.${m}`, `king.mode.${m}.desc`, `king.chip.${m}`]),
  },
  {
    name: "dice modes",
    keys: ["sum", "product"].flatMap((m) => [`dice.mode.${m}`, `dice.mode.line.${m}`, `dice.roundEnd.sub.${m}`]),
  },
  { name: "game titles", keys: gameCatalog.filter((g) => g.status === "available").map((g) => `game.${g.id}`) },
];

describe("dynamic i18n keys", () => {
  for (const family of FAMILIES) {
    it(`${family.name}: every value has a ko and an en string`, () => {
      for (const lang of ["ko", "en"] as const) {
        const missing = family.keys.filter((key) => !lookup(lang, key));
        expect(missing, `${lang} is missing`).toEqual([]);
      }
    });
  }
});
