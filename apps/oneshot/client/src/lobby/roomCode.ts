/* What lands in the room-code field is not always the bare code: people paste
   the whole invite link, "#QWER" as the lobby shows it, or a code with spaces
   around it. All of them mean the same room. */
/** the room an address is the invite link of (`/r/CODE`), upper-cased; "" otherwise */
export const routeRoomCode = (pathname: string): string =>
  pathname.match(/^\/r\/([A-Za-z0-9]{4,6})\/?$/)?.[1]?.toUpperCase() ?? "";

export const parseRoomCode = (raw: string, length: number): { code: string; fromLink: boolean } => {
  const link = raw.match(/\/r\/([A-Za-z0-9]+)/);
  const code = (link?.[1] ?? raw)
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase()
    .slice(0, length);
  return { code, fromLink: link != null && code.length === length };
};
