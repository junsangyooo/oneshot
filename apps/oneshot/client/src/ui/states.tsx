import { useState } from "react";
import { StatusScreen } from "./StatusScreen";
import type { StatusTone } from "./StatusScreen";
import type { IconName } from "./kit";
import { Segmented } from "./kit";
import { useT } from "../i18n";

/* =========================================================
   Every non-game "state" page lives here. Add a kind +
   preset and it is instantly themeable + previewable at
   /_states. App.tsx routes real cases (errors, 404, etc.)
   onto these.
   ========================================================= */
export type StateKind =
  | "notFound"
  | "connecting"
  | "reconnecting"
  | "roomNotFound"
  | "roomFull"
  | "roomGone"
  | "roomClosed"
  | "gameRunning"
  | "reconnectFailed"
  | "serverError"
  | "kicked"
  | "takenOver"
  | "outdated"
  | "outdatedNew"
  | "generic";

type ActSpec = { labelKey: string; primary?: boolean; act: "home" | "retry" };
type Preset = {
  /** small code shown under the card; omitted for plain progress states */
  code?: string;
  tone: StatusTone;
  icon: IconName;
  spinner?: boolean;
  titleKey: string;
  /** omitted when the title says it all */
  msgKey?: string;
  actions: ActSpec[];
};

const HOME: ActSpec = { labelKey: "action.home", primary: true, act: "home" };
const RETRY: ActSpec = { labelKey: "action.retry", primary: true, act: "retry" };
const HOME_SECONDARY: ActSpec = { labelKey: "action.home", act: "home" };

/* Every error kind has exactly one primary action. The two progress kinds
   (connecting / reconnecting) resolve on their own and carry none. */
const PRESETS: Record<StateKind, Preset> = {
  notFound: { code: "NOT_FOUND", tone: "error", icon: "error", titleKey: "state.notFound.title", msgKey: "state.notFound.msg", actions: [HOME] },
  connecting: { tone: "info", icon: "spinner", spinner: true, titleKey: "conn.establishing", actions: [] },
  reconnecting: { tone: "warning", icon: "spinner", spinner: true, titleKey: "conn.reconnecting", msgKey: "conn.reconnectingMsg", actions: [] },
  // usually a link to a room that has closed since: offer the next thing to do
  roomNotFound: { code: "ROOM_NOT_FOUND", tone: "error", icon: "error", titleKey: "state.roomNotFound.title", msgKey: "state.roomNotFound.msg", actions: [{ labelKey: "home.create", primary: true, act: "retry" }, HOME_SECONDARY] },
  roomFull: { code: "ROOM_FULL", tone: "warning", icon: "users", titleKey: "state.roomFull.title", msgKey: "state.roomFull.msg", actions: [HOME] },
  // the room ended while this seat was getting back in (a server restart, closed meanwhile)
  roomGone: { code: "ROOM_GONE", tone: "info", icon: "replay", titleKey: "state.roomGone.title", msgKey: "state.roomGone.msg", actions: [{ labelKey: "state.roomGone.create", primary: true, act: "retry" }, HOME_SECONDARY] },
  roomClosed: { code: "ROOM_CLOSED", tone: "error", icon: "lock", titleKey: "state.roomClosed.title", msgKey: "state.roomClosed.msg", actions: [HOME] },
  gameRunning: { code: "GAME_ALREADY_RUNNING", tone: "info", icon: "info", titleKey: "state.gameRunning.title", msgKey: "state.gameRunning.msg", actions: [HOME] },
  reconnectFailed: { code: "RECONNECT_FAILED", tone: "error", icon: "offline", titleKey: "state.reconnectFailed.title", msgKey: "state.reconnectFailed.msg", actions: [RETRY, HOME_SECONDARY] },
  serverError: { code: "SERVER_ERROR", tone: "error", icon: "warning", titleKey: "state.serverError.title", msgKey: "state.serverError.msg", actions: [RETRY, HOME_SECONDARY] },
  kicked: { code: "KICKED", tone: "error", icon: "leave", titleKey: "state.kicked.title", msgKey: "state.kicked.msg", actions: [HOME] },
  takenOver: { code: "SEAT_TAKEN_OVER", tone: "info", icon: "offline", titleKey: "state.takenOver.title", msgKey: "state.takenOver.msg", actions: [HOME, { labelKey: "state.takenOver.retry", act: "retry" }] },
  // the server speaks a newer room protocol than this bundle: reload into the new build
  outdated: { code: "CLIENT_OUTDATED", tone: "info", icon: "replay", titleKey: "state.outdated.title", msgKey: "state.outdated.msg", actions: [{ labelKey: "state.outdated.reload", primary: true, act: "retry" }] },
  // the same, refused at a fresh create / join: there is no seat to come back to
  outdatedNew: { code: "CLIENT_OUTDATED", tone: "info", icon: "replay", titleKey: "state.outdated.title", msgKey: "state.outdated.msgNew", actions: [{ labelKey: "state.outdated.reload", primary: true, act: "retry" }] },
  generic: { tone: "error", icon: "warning", titleKey: "state.generic.title", msgKey: "state.generic.msg", actions: [RETRY, HOME_SECONDARY] },
};

const STATE_KINDS = Object.keys(PRESETS) as StateKind[];

/** map a server ErrorCode (or a synthetic one) onto a state kind */
export const kindForCode = (code: string | undefined): StateKind => {
  switch (code) {
    case "ROOM_NOT_FOUND": return "roomNotFound";
    case "ROOM_FULL": return "roomFull";
    // synthetic: the seat loop found the room gone (after a server restart)
    case "ROOM_GONE": return "roomGone";
    case "ROOM_CLOSED": return "roomClosed";
    case "GAME_ALREADY_RUNNING": return "gameRunning";
    case "RECONNECT_FAILED": return "reconnectFailed";
    case "SERVER_ERROR": return "serverError";
    case "KICKED": return "kicked";
    case "SEAT_TAKEN_OVER": return "takenOver";
    case "CLIENT_OUTDATED": return "outdated";
    // synthetic: CLIENT_OUTDATED on a create / join (no seat yet)
    case "CLIENT_OUTDATED_NEW": return "outdatedNew";
    default: return "generic";
  }
};

export const StateScreen = ({
  kind,
  message,
  onHome,
  onRetry,
}: {
  kind: StateKind;
  message?: string;
  onHome: () => void;
  onRetry: () => void;
}) => {
  const t = useT();
  const p = PRESETS[kind];
  const actions = p.actions.map((a) => ({
    label: t(a.labelKey),
    primary: a.primary,
    onClick: a.act === "retry" ? onRetry : onHome,
  }));
  return (
    <StatusScreen
      code={p.code}
      tone={p.tone}
      icon={p.icon}
      spinner={p.spinner}
      title={t(p.titleKey)}
      message={message ?? (p.msgKey ? t(p.msgKey) : "")}
      actions={actions}
    />
  );
};

/* dev-only gallery to eyeball every state page (route: /_states) */
export const StatesGallery = () => {
  const [kind, setKind] = useState<StateKind>("notFound");
  return (
    <>
      <StateScreen kind={kind} onHome={() => (window.location.href = "/")} onRetry={() => setKind("connecting")} />
      <div className="states-gallery">
        <Segmented<StateKind>
          label="state"
          value={kind}
          options={STATE_KINDS.map((k) => ({ value: k, label: k }))}
          onChange={setKind}
        />
      </div>
    </>
  );
};
