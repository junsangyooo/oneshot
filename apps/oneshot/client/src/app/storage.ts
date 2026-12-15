const keys = {
  nickname: "oneshot.nickname",
  reconnectToken: "oneshot.reconnectToken",
  // a token pushed out of its seat by a resume on another device: kept so the
  // "taken over" page can take the seat back (join option reclaim: true)
  reclaimToken: "oneshot.reclaimToken",
} as const;

export const storage = {
  getNickname(): string {
    return localStorage.getItem(keys.nickname) ?? "";
  },
  setNickname(nickname: string): void {
    localStorage.setItem(keys.nickname, nickname);
  },
  getReconnectToken(): string | null {
    return localStorage.getItem(keys.reconnectToken);
  },
  setReconnectToken(token: string): void {
    localStorage.setItem(keys.reconnectToken, token);
  },
  clearReconnectToken(): void {
    localStorage.removeItem(keys.reconnectToken);
  },
  getReclaimToken(): string | null {
    return localStorage.getItem(keys.reclaimToken);
  },
  setReclaimToken(token: string): void {
    localStorage.setItem(keys.reclaimToken, token);
  },
  clearReclaimToken(): void {
    localStorage.removeItem(keys.reclaimToken);
  },
};
