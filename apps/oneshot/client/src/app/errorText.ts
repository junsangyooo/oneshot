import type { ErrorDetail } from "@oneshot/shared";
import { fmt, lookup, type Lang } from "../i18n";

type ErrorLike = {
  code: string;
  message: string;
  clientActionId?: string;
  detail?: ErrorDetail;
};

/* What to say for a server error, most specific first:
   1. `detail` — a stable reason the server attached (cooldown seconds, first
      meld under 30, renju forbidden point…), said in the reader's language;
   2. the game's own message for a rejected game action — the server writes
      those in Korean only, so only Korean readers get it;
   3. our localized line for the code, then whatever the server sent. */
export const errorText = (lang: Lang, error: ErrorLike): string => {
  if (error.detail) {
    const template = lookup(lang, `error.detail.${error.detail.key}`);
    if (typeof template === "string") {
      return fmt(template, error.detail.params ?? {});
    }
  }
  if (lang === "ko" && error.clientActionId !== undefined && error.message.trim().length > 0) {
    return error.message;
  }
  return lookup(lang, `error.${error.code}`) ?? error.message;
};
