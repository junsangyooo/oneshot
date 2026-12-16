import { useCallback, useEffect, useRef } from "react";
import type { KeyboardEvent, ReactElement, ReactNode } from "react";
import type { PartyRoomState } from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import { Avatar, Button, Chip } from "../../ui/kit";
import { useCountdown } from "../../ui/useCountdown";
import { notify, useFrame, useSendGameAction, useServerSkew } from "../frame";
import type { FrameMenuItem } from "../frame";

/* =========================================================
   Two-seat board games (chess, gomoku): the parts both share.
   Two people play, everyone else in the room watches.
   ========================================================= */

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

/** Every duel action is turn / state gated (a move, an offer, an answer):
    it carries basedOnSeq, so one that crossed the opponent's move on the wire
    and fails comes back STALE_ACTION (silent). Returns the clientActionId. */
export const useGameAction = () => {
  const send = useSendGameAction();
  return useCallback((type: string, payload?: unknown) => send(type, payload, { gated: true }), [send]);
};

export const formatClock = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

/* A status line with a nickname in it ("{name} 승 · 기권"): a long name is the
   part that gets shortened, never the reason or "차례". `template` holds {name}. */
export const NameTitle = ({ template, name, rest = "" }: { template: string; name: string; rest?: string }) => {
  const [before = "", after = ""] = template.split("{name}");
  return (
    <span className="du-title">
      {before ? <span className="du-title__fix">{before}</span> : null}
      <span className="du-title__name">{name}</span>
      <span className="du-title__fix">{`${after}${rest}`}</span>
    </span>
  );
};

/* ---------- spectators ---------- */
export const SpectatorCount = ({ count }: { count: number }) => {
  const t = useT();
  if (count <= 0) return null;
  return (
    <span className="du-watchers" title={fmt(t("duel.watchers"), { n: count })}>
      <Chip icon="eye">
        <span className="du-sr">{t("duel.watchers.label")} </span>
        {count}
      </Chip>
    </span>
  );
};

/* ---------- offers: non-blocking chips above the board ---------- */
export const Offers = ({ children }: { children: ReactNode }) => <div className="du-offers">{children}</div>;

export const OfferChip = ({
  kind,
  text,
  onAccept,
  onDecline,
  onCancel,
}: {
  /** e2e hook: draw · takeback · claim */
  kind: string;
  text: string;
  onAccept?: () => void;
  onDecline?: () => void;
  onCancel?: () => void;
}) => {
  const t = useT();
  const { locked } = useFrame();
  return (
    <div className="du-offer" data-offer={kind} role="group" aria-label={text}>
      <span className="du-offer__text">{text}</span>
      {onAccept ? (
        <Button kind="primary" size="sm" className="du-offer__yes" disabled={locked} onClick={onAccept}>
          {t("duel.accept")}
        </Button>
      ) : null}
      {onDecline ? (
        <Button size="sm" className="du-offer__no" disabled={locked} onClick={onDecline}>
          {t("duel.decline")}
        </Button>
      ) : null}
      {onCancel ? (
        <Button size="sm" className="du-offer__cancel" disabled={locked} onClick={onCancel}>
          {t("duel.cancel")}
        </Button>
      ) : null}
    </div>
  );
};

/** opponent has been gone: a countdown, then "승리 선언" */
export const ClaimChip = ({
  name,
  since,
  afterMs,
  onClaim,
}: {
  name: string;
  since: number;
  afterMs: number;
  onClaim: () => void;
}) => {
  const t = useT();
  const { locked } = useFrame();
  // whole seconds, re-rendering on each boundary (only this chip)
  const left = useCountdown(since + afterMs) * 1000;
  return (
    <div className="du-offer" data-offer="claim" role="group">
      <span className="du-offer__text">
        {left > 0
          ? fmt(t("duel.claim.wait"), { name, time: formatClock(left) })
          : fmt(t("duel.claim.ready"), { name })}
      </span>
      <Button kind="primary" size="sm" className="du-offer__yes" disabled={left > 0 || locked} onClick={onClaim}>
        {t("duel.claim")}
      </Button>
    </div>
  );
};

/* My own request vanished without me cancelling it and without being
   granted: the opponent said no, or simply played on. Say so — otherwise the
   chip just disappears. `plies` is the move count (a granted takeback lowers
   it, a move played raises it). */
const useOfferAnswers = ({
  takebackMine,
  drawMine,
  plies,
  ended,
}: {
  takebackMine: boolean;
  drawMine: boolean;
  plies: number;
  ended: boolean;
}): ((kind: "takeback" | "draw") => void) => {
  const t = useT();
  const prev = useRef({ takebackMine, drawMine, plies });
  const withdrawn = useRef<{ takeback: boolean; draw: boolean }>({ takeback: false, draw: false });
  useEffect(() => {
    const before = prev.current;
    prev.current = { takebackMine, drawMine, plies };
    for (const kind of ["takeback", "draw"] as const) {
      const was = kind === "takeback" ? before.takebackMine : before.drawMine;
      const is = kind === "takeback" ? takebackMine : drawMine;
      if (!was || is) continue;
      const mine = withdrawn.current[kind];
      withdrawn.current[kind] = false;
      if (mine || ended || plies < before.plies) continue;
      notify(`${t(`duel.answer.${kind}`)} · ${t(plies > before.plies ? "duel.answer.moved" : "duel.answer.declined")}`);
    }
  }, [takebackMine, drawMine, plies, ended, t]);
  return useCallback((kind) => {
    withdrawn.current[kind] = true;
  }, []);
};

/* Wide screens: the game's actions as a column of buttons beside the board
   (narrower screens keep them in the ⋯ menu), then 기권 — the frame's own
   forfeit confirm (room:forfeit), so there is one way to resign. */
export const DuelActions = ({ items }: { items: FrameMenuItem[] }) => {
  const t = useT();
  const { locked, openForfeit } = useFrame();
  if (items.length === 0 && !openForfeit) return null;
  return (
    <div className="du-actions">
      {items.map((item) => (
        <Button
          key={item.id}
          className="du-actions__btn"
          data-item={item.id}
          disabled={item.disabled || locked}
          title={typeof item.sub === "string" ? item.sub : undefined}
          onClick={item.onSelect}
        >
          {item.label}
          {item.sub ? <small className="du-actions__why">{item.sub}</small> : null}
        </Button>
      ))}
      {openForfeit ? (
        <Button className="du-actions__btn" data-item="forfeit" onClick={openForfeit}>
          {t("duel.resign")}
        </Button>
      ) : null}
    </div>
  );
};

/* ---------- board keyboard: arrows move a roving focus ---------- */
export const gridArrow = (
  e: KeyboardEvent<HTMLElement>,
  col: number,
  row: number,
  size: number,
): { col: number; row: number } | null => {
  const delta: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  const d = delta[e.key];
  if (!d) return null;
  e.preventDefault();
  return {
    col: Math.min(size - 1, Math.max(0, col + d[0])),
    row: Math.min(size - 1, Math.max(0, row + d[1])),
  };
};

/** how many people are watching: room members who are not one of the two seats */
export const watcherCount = (roomState: PartyRoomState, seated: Array<string | null>): number => {
  const inGame = Object.keys(roomState.players).filter((id) => !seated.includes(id)).length;
  return inGame + Object.keys(roomState.spectators ?? {}).length;
};

/* ---------- player bar: avatar, side, name, and the game's extras ---------- */
export const DuelPlayerBar = ({
  place,
  side,
  sideLabel,
  token,
  roomState,
  playerId,
  isMe,
  turn,
  below,
  children,
}: {
  place: "top" | "bottom";
  /** the side's id ("w", "black") — data-color for e2e and styles */
  side: string;
  sideLabel: string;
  /** the side's token (king, stone) */
  token: ReactNode;
  roomState: PartyRoomState;
  playerId: string | null;
  isMe: boolean;
  turn: boolean;
  /** under the name (chess: the pieces this side took) */
  below?: ReactNode;
  /** at the end of the bar (chess: the clock, gomoku: the numbers toggle) */
  children?: ReactNode;
}) => {
  const t = useT();
  const player = playerId ? roomState.players[playerId] : null;
  const offline = !!player && player.connectionStatus !== "online";
  return (
    <div className={cx("du-bar", `du-bar--${place}`, turn && "is-turn", isMe && "is-me")} data-color={side}>
      <Avatar avatarKey={player?.avatarKey} size="sm" empty={!player} />
      <div className="du-bar__id">
        <span className="du-bar__who">
          <span className="du-bar__side" title={sideLabel}>
            {token}
          </span>
          {isMe ? <Chip kind="me">{t("seat.me")}</Chip> : null}
          <span className="du-bar__name">{player?.nickname ?? t("duel.seat.empty")}</span>
          {offline ? <span className="du-bar__off">{t("frame.seat.offline")}</span> : null}
        </span>
        {below}
      </div>
      {children}
    </div>
  );
};

/* ---------- requests: takeback · draw · claim ----------
   Both games answer the same requests the same way (the server's duel offers
   helper): one ask per side per position, both sides offering a draw is an
   agreement, the opponent gone long enough lets the other claim the win. This
   hook builds the ⋯ / side-panel items and the offer chips from the public
   state. Call it before an early return (it holds hooks). */
type DuelRequestActions = {
  requestTakeback: string;
  acceptTakeback: string;
  declineTakeback: string;
  offerDraw: string;
  acceptDraw: string;
  declineDraw: string;
  claimWin: string;
};
type DuelRequestState<C extends string> = {
  moves: ReadonlyArray<{ color: C }>;
  drawOffer: { from: C } | null;
  takebackRequest: { from: C } | null;
  asked?: { takeback: C[]; draw: C[] };
  disconnectedSince: Record<C, number | null>;
};

export const useDuelRequests = <C extends string>({
  pub,
  myColor,
  opponentOf,
  ended,
  actions,
  claimAfterMs,
  nameOf,
}: {
  pub: DuelRequestState<C> | undefined;
  myColor: C | null;
  opponentOf: (color: C) => C;
  ended: boolean;
  actions: DuelRequestActions;
  /** how long the opponent must be gone before a claim (null: no claim — a chess clock decides instead) */
  claimAfterMs: number | null;
  nameOf: (color: C) => string;
}): { menu: FrameMenuItem[]; offers: ReactElement[] } => {
  const t = useT();
  const act = useGameAction();
  const skew = useServerSkew();
  const withdrew = useOfferAnswers({
    takebackMine: !!myColor && pub?.takebackRequest?.from === myColor,
    drawMine: !!myColor && pub?.drawOffer?.from === myColor,
    plies: pub?.moves.length ?? 0,
    ended,
  });
  if (!pub) return { menu: [], offers: [] };

  const playing = !!myColor && !ended;
  const iMoved = !!myColor && pub.moves.some((m) => m.color === myColor);
  const asked = (kind: "takeback" | "draw") => !!myColor && !!pub.asked?.[kind].includes(myColor);
  const takebackWhy = !iMoved
    ? t("duel.takeback.none")
    : pub.takebackRequest
      ? t("duel.waiting")
      : asked("takeback")
        ? t("duel.afterMove")
        : null;
  // my own open offer waits; offering back on the opponent's offer agrees to it
  const drawWhy = pub.drawOffer?.from === myColor ? t("duel.waiting") : asked("draw") ? t("duel.afterMove") : null;
  const menu: FrameMenuItem[] = playing
    ? [
        {
          id: "takeback",
          label: t("duel.takeback"),
          icon: "replay",
          disabled: takebackWhy !== null,
          sub: takebackWhy ?? undefined,
          onSelect: () => act(actions.requestTakeback),
        },
        {
          id: "draw",
          label: t("duel.draw.offer"),
          icon: "minus",
          disabled: drawWhy !== null,
          sub: drawWhy ?? undefined,
          onSelect: () => act(actions.offerDraw),
        },
      ]
    : [];

  const offers: ReactElement[] = [];
  const offer = (kind: "draw" | "takeback", from: C) => {
    const [accept, decline] =
      kind === "draw" ? [actions.acceptDraw, actions.declineDraw] : [actions.acceptTakeback, actions.declineTakeback];
    offers.push(
      from === myColor ? (
        <OfferChip
          key={kind}
          kind={kind}
          text={t(`duel.${kind}.sent`)}
          onCancel={() => {
            withdrew(kind);
            act(decline);
          }}
        />
      ) : (
        <OfferChip
          key={kind}
          kind={kind}
          text={fmt(t(`duel.${kind}.from`), { name: nameOf(from) })}
          onAccept={myColor ? () => act(accept) : undefined}
          onDecline={myColor ? () => act(decline) : undefined}
        />
      ),
    );
  };
  if (!ended && pub.drawOffer) offer("draw", pub.drawOffer.from);
  if (!ended && pub.takebackRequest) offer("takeback", pub.takebackRequest.from);
  const opp = myColor ? opponentOf(myColor) : null;
  const oppGoneSince = opp ? pub.disconnectedSince[opp] : null;
  if (playing && opp && claimAfterMs !== null && oppGoneSince != null) {
    offers.push(
      <ClaimChip
        key="claim"
        name={nameOf(opp)}
        since={oppGoneSince + skew}
        afterMs={claimAfterMs}
        onClaim={() => act(actions.claimWin)}
      />,
    );
  }
  return { menu, offers };
};
