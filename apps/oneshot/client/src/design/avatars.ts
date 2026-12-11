import type { ThemeId } from "../theme";

/* =========================================================
   Avatars — 10 characters (+ "00", the empty seat).
   Files: /public/themes/<theme>/avatars/<id>.webp
   (pop = sticker illustration, arcade = 32×32 pixel art
   scaled with image-rendering: pixelated).
   The character's own colour IS that player's colour; the
   backing circle/box stays neutral (--bg-raised).
   `avatarKey` from the server is one of these ids. Display
   names live in i18n (`avatar.<id>`).
   ========================================================= */
export type Avatar = { id: string; slug: string; color: string };

export const AVATARS: Avatar[] = [
  { id: "01", slug: "mandu", color: "#FF8DC0" },
  { id: "02", slug: "hoodie-cat", color: "#8FB0FF" },
  { id: "03", slug: "lemon", color: "#FFE45C" },
  { id: "04", slug: "party-frog", color: "#5FD38A" },
  { id: "05", slug: "bottle-cap", color: "#FF9F55" },
  { id: "06", slug: "ghost", color: "#B48CFF" },
  { id: "07", slug: "glass-bean", color: "#6FF3FF" },
  { id: "08", slug: "octopus", color: "#FF6F6F" },
  { id: "09", slug: "riceball", color: "#FFF2D2" },
  { id: "10", slug: "dice-bot", color: "#27B5A5" },
];

export const EMPTY_SEAT_ID = "00";

/* Keys from the previous avatar set (cyber/cozy era). A returning player or a
   seat created by an older client keeps a stable character. */
const LEGACY_AVATAR: Record<string, string> = {
  cyborg: "10",
  ninja: "06",
  samurai: "05",
  assassin: "08",
  hawkeye: "03",
  alien: "04",
  "buddhist-nun": "09",
  fox: "05",
  wolf: "02",
  tiger: "03",
  bear: "01",
  shark: "07",
  eagle: "09",
  owl: "06",
  cat: "02",
  rabbit: "01",
};

const FIRST = AVATARS[0]!;
export const DEFAULT_AVATAR_ID = FIRST.id;

/** stable mapping from any avatarKey string to one of our characters */
export const resolveAvatar = (avatarKey: string | undefined | null): Avatar => {
  if (!avatarKey) return FIRST;
  const id = LEGACY_AVATAR[avatarKey] ?? avatarKey;
  const direct = AVATARS.find((a) => a.id === id);
  if (direct) return direct;
  // unknown key: hash onto a slot so it stays stable
  let hash = 0;
  for (let i = 0; i < avatarKey.length; i += 1) hash = (hash * 31 + avatarKey.charCodeAt(i)) >>> 0;
  return AVATARS[hash % AVATARS.length] ?? FIRST;
};

/** themed avatar image. Pass EMPTY_SEAT_ID for the empty-seat art. */
export const avatarSrc = (id: string | undefined, theme: ThemeId): string =>
  `/themes/${theme}/avatars/${id === EMPTY_SEAT_ID ? EMPTY_SEAT_ID : resolveAvatar(id).id}.webp`;
