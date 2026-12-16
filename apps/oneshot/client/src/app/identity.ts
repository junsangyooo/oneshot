import { create } from "zustand";
import { AVATARS, DEFAULT_AVATAR_ID, resolveAvatar } from "../design/avatars";
import { storage } from "./storage";

/* local player identity (nickname + chosen avatar), persisted. The nickname
   goes to the room with the join; in a room, profile changes travel as
   room:updateProfile. */
const AVATAR_KEY = "oneshot.avatar";

/* First visit: pick a random avatar (and persist it) instead of always the
   first one — otherwise every new player at the table looks identical. */
const initialAvatarId = (): string => {
  const stored = globalThis.localStorage?.getItem(AVATAR_KEY);
  if (stored) {
    // a key from the previous avatar set maps onto one of the new characters
    const id = resolveAvatar(stored).id;
    if (id !== stored) globalThis.localStorage?.setItem(AVATAR_KEY, id);
    return id;
  }
  const pick = AVATARS[Math.floor(Math.random() * AVATARS.length)]?.id ?? DEFAULT_AVATAR_ID;
  globalThis.localStorage?.setItem(AVATAR_KEY, pick);
  return pick;
};

type Identity = {
  nickname: string;
  avatarId: string;
  setNickname: (nickname: string) => void;
  setAvatar: (avatarId: string) => void;
};

export const useIdentity = create<Identity>((set) => ({
  nickname: storage.getNickname(),
  avatarId: initialAvatarId(),
  setNickname: (nickname) => {
    storage.setNickname(nickname);
    set({ nickname });
  },
  setAvatar: (avatarId) => {
    globalThis.localStorage?.setItem(AVATAR_KEY, avatarId);
    set({ avatarId });
  },
}));
