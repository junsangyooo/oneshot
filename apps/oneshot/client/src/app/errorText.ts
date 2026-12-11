import type { ErrorDetail } from "@oneshot/shared";
import { fmt, lookup, type Lang } from "../i18n";

type ErrorLike = {
  code: string;
  message: string;
  clientActionId?: string;
  detail?: ErrorDetail;
};

/* A game's own rejection line is usable only when it is a short label
   ("내 차례 아님"). Full sentences from the room layer ("…할 수 없습니다.") are
   never shown; the localized line for the code is. */
const isLabel = (message: string): boolean => {
  const text = message.trim();
  return text.length > 0 && text.length <= 24 && !/[.!?]$|(니다|어요|아요|해요|세요|예요|이에요)$/u.test(text);
};

/* What to say for a server error, most specific first:
   1. `detail` — a stable reason the server attached (cooldown seconds, first
      meld under 30, renju forbidden point…), said in the reader's language;
   2. the game's own short label for a rejected game action — the server writes
      those in Korean only, so only Korean readers get it;
   3. our localized line for the code (never the server's sentence). */
export const errorText = (lang: Lang, error: ErrorLike): string => {
  if (error.detail) {
    const template = lookup(lang, `error.detail.${error.detail.key}`);
    if (typeof template === "string") {
      return fmt(template, error.detail.params ?? {});
    }
  }
  if (lang === "ko" && error.clientActionId !== undefined && isLabel(error.message)) {
    return error.message;
  }
  return lookup(lang, `error.${error.code}`) ?? lookup(lang, "error.INVALID_ACTION") ?? "";
};
