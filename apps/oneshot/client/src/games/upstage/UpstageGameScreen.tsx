import { isActingHost } from "../../room/members";
import { useEffect, useMemo, useRef, useState } from "react";
import type { TurnSecondsOption, UpstageCard, UpstagePrivateState, UpstagePublicState } from "@oneshot/shared";
import {
  DEFAULT_TURN_SECONDS,
  UPSTAGE_ACTIONS,
  UPSTAGE_DEAL_WINDOW_MS,
  UPSTAGE_HANDS_DEFAULT,
  UPSTAGE_HANDS_MAX,
  UPSTAGE_HANDS_MIN,
} from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, lookup, useLangStore, useT } from "../../i18n";
import type { Lang } from "../../i18n";
import { Button, Chip, Icon, Stepper, Toggle } from "../../ui/kit";
import { useCountdown } from "../../ui/useCountdown";
import { useLatest } from "../../ui/useLatest";
import { ActionDock, FitBox, GameFrame, RoundResult, SetupRow, SetupStage, seatsFromRoom, useSizeBand } from "../frame";
import type { FrameMenuItem, FrameSeat, FrameStatus, ResultRowData } from "../frame";
import { isBool, isIntIn, isTurnSeconds, useSetupMemory } from "../frame/useSetupMemory";
import type { GameScreenProps } from "../registry";
import {
  CardBack,
  HandCover,
  HandNote,
  StageFeed,
  TurnSecondsRow,
  showToast,
  useAutoNotice,
  useBusy,
  useFeed,
  useHandCover,
  useTurnWait,
} from "./handKit";
import {
  buildStacks,
  canFollow,
  clearStack,
  handOf,
  playLock,
  pruneSelection,
  selectionCardIds,
  selectionTotal,
  stackPlayable,
  tapPlay,
  tapTax,
} from "./stacks";
import type { Selection, Stack } from "./stacks";
import { HandStacks, UpCard } from "./UpstageCards";

/** "2등" / "2nd" — the wording lives in i18n (`rank.nth`); only the English
 * ordinal suffix is computed here. */
export const rankLabel = (lang: Lang, n: number): string => {
  const ord = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return fmt(lookup(lang, "rank.nth") ?? "{n}", { n, ord });
};

/** who hands their best cards to whom at the start of a penalty hand */
const taxPairsOf = (order: string[]): Array<{ giver: string; receiver: string; count: number }> => {
  const n = order.length;
  if (n < 2) return [];
  const pairs = [{ giver: order[n - 1]!, receiver: order[0]!, count: 2 }];
  if (n >= 6) pairs.push({ giver: order[n - 2]!, receiver: order[1]!, count: 1 });
  return pairs;
};

export const UpstageGameScreen = ({ roomState, privateState, currentPlayerId }: GameScreenProps) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const send = useRoomStore((s) => s.send);
  const band = useSizeBand();

  // setup controls (host)
  const [penalty, setPenalty] = useSetupMemory<boolean>("upstage.penalty", false, isBool);
  const [hands, setHands] = useSetupMemory<number>("upstage.hands", UPSTAGE_HANDS_DEFAULT, isIntIn(UPSTAGE_HANDS_MIN, UPSTAGE_HANDS_MAX));
  const [turnSeconds, setTurnSeconds] = useSetupMemory<TurnSecondsOption>("upstage.turnSeconds", DEFAULT_TURN_SECONDS, isTurnSeconds);

  const pub = roomState.activeGame?.publicState as UpstagePublicState | undefined;
  const mine = privateState as UpstagePrivateState | null;
  const isHost = isActingHost(roomState, currentPlayerId);
  const myPub = pub?.players.find((p) => p.playerId === currentPlayerId) ?? null;
  const seated = myPub != null;
  const voteCooldown = useCountdown(pub?.endVoteCooldownUntil);

  const hand = handOf(mine);
  const stacks = useMemo(() => buildStacks(hand), [hand]);
  const [selection, setSelection] = useState<Selection>({});
  /** why the last tap did nothing — shown as the status line's second line */
  const [hint, setHint] = useState<string | null>(null);
  const [covered, uncover] = useHandCover();
  const [feed, pushFeed] = useFeed();

  const sendAction = (type: string, payload?: unknown) =>
    send({ type: "game:action", action: { type, payload, clientActionId: crypto.randomUUID() } });

  const follow = pub?.currentPlay ?? null;
  const followSig = follow ? `${follow.playerId}:${follow.value}x${follow.count}` : "-";
  const turnSig = `${pub?.phase}|${pub?.handNumber}|${pub?.currentTurnPlayerId}|${followSig}|${pub?.pendingTaxReceivers.join(",")}`;
  const [busy, lock] = useBusy(`${turnSig}|${hand.length}`);

  // a new turn / trick / phase starts with nothing picked
  useEffect(() => {
    setSelection({});
    setHint(null);
  }, [turnSig]);
  useEffect(() => {
    setSelection((sel) => pruneSelection(sel, stacks));
  }, [stacks]);

  // feed: the trick dissolved because everyone passed
  const prevPlay = useRef<{ had: boolean; hand: number; phase: string } | null>(null);
  const hadPlay = pub ? pub.currentPlay != null : null;
  const pubPhase = pub?.phase;
  const pubHand = pub?.handNumber;
  const allPassText = useLatest(t("upstage.feed.allPass"));
  useEffect(() => {
    if (hadPlay === null || pubPhase === undefined || pubHand === undefined) return;
    const prev = prevPlay.current;
    if (prev && prev.had && !hadPlay && prev.phase === "play" && pubPhase === "play" && prev.hand === pubHand) {
      pushFeed(allPassText.current);
    }
    prevPlay.current = { had: hadPlay, hand: pubHand, phase: pubPhase };
  }, [hadPlay, pubPhase, pubHand, pushFeed, allPassText]);

  /* Nothing in the hand can beat the table: there is no decision left, and the
     server passes for me after a beat (`autoPassAt`). No dead "내기" meanwhile. */
  const myTurn = pub?.phase === "play" && pub.currentTurnPlayerId === currentPlayerId && hand.length > 0;
  const autoPassing = !!myTurn && (pub?.autoPassAt != null || (follow != null && !canFollow(stacks, follow)));

  // what the server just did for someone: a toast for me, one feed line for the rest
  useAutoNotice(pub?.lastAuto, (auto) => {
    if (auto.playerId === currentPlayerId) {
      showToast(
        auto.reason === "skip"
          ? t("hand.auto.skipped")
          : auto.reason === "noMove"
            ? t("upstage.toast.autoPass")
            : t(`upstage.toast.timeout.${auto.kind}`, t("hand.auto.timeout")),
      );
    } else if (auto.reason !== "noMove") {
      pushFeed(
        fmt(t(auto.reason === "skip" ? "hand.feed.skipped" : "hand.feed.timeout"), {
          name: roomState.players[auto.playerId]?.nickname ?? "—",
        }),
      );
    }
  });
  const turnWait = useTurnWait(roomState, currentPlayerId);

  const frame = { gameId: "upstage" as const, roomState, currentPlayerId, className: "scr--upstage" };
  if (!pub) return <GameFrame {...frame} status={{ title: t("frame.loading") }} loading />;

  const nameOf = (id: string): string => roomState.players[id]?.nickname ?? "—";
  const cardsLabel = (n: number) => fmt(t("upstage.count"), { n });

  /* ---------- setup ---------- */
  if (pub.phase === "setup") {
    return (
      <GameFrame
        {...frame}
        subtitle={t("frame.setup.sub")}
        status={{ title: isHost ? t("frame.setup.title") : t("frame.setup.hostSetting") }}
        dock={
          isHost ? (
            <ActionDock>
              <Button
                kind="primary"
                size="lg"
                className="up-start"
                onClick={() => sendAction(UPSTAGE_ACTIONS.configure, { penalty, totalHands: hands, turnSeconds })}
              >
                {t("frame.setup.start")}
              </Button>
            </ActionDock>
          ) : null
        }
      >
        <SetupStage
          gameId="upstage"
          isHost={isHost}
          summary={[{ icon: "users", label: fmt(t("frame.setup.players"), { n: pub.players.length }) }]}
        >
          <TurnSecondsRow value={turnSeconds} onChange={setTurnSeconds} />
          <SetupRow label={t("upstage.setup.penalty")} hint={t("upstage.setup.penaltyDesc")}>
            <Toggle
              label={t("upstage.setup.penalty")}
              checked={penalty}
              onChange={setPenalty}
              onLabel={t("toggle.on")}
              offLabel={t("toggle.off")}
            />
          </SetupRow>
          <SetupRow label={t("upstage.setup.hands")} hint={`${UPSTAGE_HANDS_MIN}~${UPSTAGE_HANDS_MAX}`}>
            <Stepper
              label={t("upstage.setup.hands")}
              value={hands}
              min={UPSTAGE_HANDS_MIN}
              max={UPSTAGE_HANDS_MAX}
              onChange={setHands}
              decreaseLabel={t("stepper.decrease")}
              increaseLabel={t("stepper.increase")}
            />
          </SetupRow>
        </SetupStage>
      </GameFrame>
    );
  }

  /* ---------- shared facts ---------- */
  const phase = pub.phase;
  const order = pub.order;
  const pubOf = (id: string) => pub.players.find((p) => p.playerId === id);
  const isFinal = pub.handNumber >= pub.totalHands;
  const ranking = pub.lastHandRanking ?? order;
  const amReceiver = currentPlayerId != null && pub.pendingTaxReceivers.includes(currentPlayerId);
  const pairs = taxPairsOf(order);
  const myPair = pairs.find((p) => p.receiver === currentPlayerId) ?? null;
  const owed = myPair?.count ?? (currentPlayerId === order[0] ? 2 : 1);
  const amDeclarer = phase === "declare" && (mine?.canDeclare ?? false);
  const autoId = pub.lastAuto?.playerId ?? null;
  const iAmOut = phase === "play" && seated && (myPub?.handCount ?? 0) === 0;
  const picked = selectionTotal(selection);
  const lockReason = phase === "play" && myTurn ? playLock(selection, follow, pub.starSoloValue) : null;

  /* ---------- seats: in turn order ---------- */
  const seatOrder = new Map(order.map((id, i) => [id, i]));
  const seats: FrameSeat[] = seatsFromRoom(roomState, currentPlayerId, (p) => {
    const gp = pubOf(p.id);
    if (!gp) return { state: "out" };
    const at = seatOrder.get(p.id) ?? 0;
    if (phase === "draw") return { count: fmt(t("upstage.nth"), { n: at + 1 }) };
    if (phase === "handEnd" || phase === "ended") {
      const rank = ranking.indexOf(p.id);
      const last = ranking.length > 2 && rank === ranking.length - 1;
      return { note: rank < 0 ? null : last ? t("results.last") : rankLabel(lang, rank + 1) };
    }
    if (phase === "tax") {
      return { count: cardsLabel(gp.handCount), state: pub.pendingTaxReceivers.includes(p.id) ? "must" : null };
    }
    if (phase === "play") {
      if (gp.rank != null || gp.handCount === 0) {
        return { state: "done", note: gp.rank != null ? rankLabel(lang, gp.rank) : null };
      }
      return {
        count: cardsLabel(gp.handCount),
        state: pub.currentTurnPlayerId === p.id ? "turn" : gp.passed ? "pass" : null,
        // the server passed for them: "자동" instead of "패스"
        note: gp.passed && autoId === p.id && pub.lastAuto?.kind === "pass" ? t("hand.seat.auto") : null,
      };
    }
    return { count: cardsLabel(gp.handCount) };
  }).sort((a, b) => (seatOrder.get(a.id) ?? 99) - (seatOrder.get(b.id) ?? 99));
  // the turn window skips whoever passed this trick or is already out
  const liveOrder = order.filter((id) => {
    const gp = pubOf(id);
    return id === pub.currentTurnPlayerId || (gp != null && gp.handCount > 0 && !gp.passed);
  });

  /* ---------- hand taps ---------- */
  const reasonText = (reason: "notLower" | "notEnough" | "starAlone"): string =>
    reason === "starAlone"
      ? t("upstage.s.starAlone")
      : reason === "notLower"
        ? fmt(t("upstage.s.needLower"), { value: follow?.value ?? 0 })
        : fmt(t("upstage.s.notEnough"), { count: follow?.count ?? 0 });
  const onTap = (stack: Stack) => {
    if (phase === "tax") {
      if (!amReceiver) return;
      setSelection((sel) => tapTax(sel, stack, owed));
      return;
    }
    if (!myTurn || autoPassing) return;
    const result = tapPlay(selection, stack, stacks, follow);
    setSelection(result.selection);
    setHint(result.reason ? reasonText(result.reason) : null);
  };
  const onClear = (stack: Stack) => {
    setSelection((sel) => clearStack(sel, stack.key));
    setHint(null);
  };
  const dimOf = (stack: Stack): boolean => {
    if (phase !== "play" || !follow) return false;
    if (stack.key === "star") return (selection.star ?? 0) === 0 && !(myTurn && tapPlay(selection, stack, stacks, follow).reason == null);
    return !stackPlayable(stack, stacks, follow);
  };

  /* ---------- status ---------- */
  const turnName = pub.currentTurnPlayerId ? nameOf(pub.currentTurnPlayerId) : "—";
  let status: FrameStatus;
  if (phase === "draw") {
    // two equal cards: say what put one of them first (the server breaks the tie by seat order)
    const drawn = Object.values(pub.drawnCards ?? {}).map((card) => card.value);
    const tied = new Set(drawn).size < drawn.length;
    status = { title: t("upstage.draw.status"), detail: tied ? t("upstage.draw.tie") : null };
  } else if (phase === "declare") {
    status = { title: t("upstage.deal"), timerUntil: pub.declareDeadline };
  } else if (phase === "tax") {
    const total = pairs.length;
    const done = Math.max(0, total - pub.pendingTaxReceivers.length);
    status = amReceiver
      ? { title: fmt(t("upstage.tax.pick"), { n: owed, k: picked }), timerUntil: pub.turnDeadline }
      : {
          timerUntil: pub.turnDeadline,
          title: fmt(t("upstage.tax.choosing"), { names: pub.pendingTaxReceivers.map(nameOf).join(" · ") }),
          progress: `${done}/${total}`,
        };
  } else if (phase === "play") {
    if (myTurn && covered) {
      status = { title: t("upstage.s.open") };
    } else if (autoPassing) {
      status = { title: t("upstage.s.noPlay") };
    } else if (myTurn && !follow) {
      status = { title: t("upstage.s.lead"), detail: hint ?? (picked === 0 ? t("upstage.s.leadDetail") : null) };
    } else if (myTurn && follow) {
      status =
        lockReason === "count"
          ? { title: fmt(t("upstage.s.needCount"), { count: follow.count, k: picked }), detail: hint }
          : {
              title: fmt(t("upstage.s.follow"), { value: follow.value, count: follow.count }),
              detail: hint ?? (lockReason === "notLower" ? fmt(t("upstage.s.needLower"), { value: follow.value }) : null),
            };
    } else {
      status = {
        title: fmt(t("upstage.s.turnOf"), { name: turnName }),
        detail: myPub?.passed && (myPub.handCount ?? 0) > 0 ? t("upstage.s.rest") : null,
      };
    }
    status = turnWait.status({ ...status, timerUntil: pub.turnDeadline });
  } else if (phase === "handEnd") {
    status = isFinal
      ? { title: t("upstage.result.finalTitle"), detail: t("upstage.result.sub") }
      : { title: fmt(t("upstage.result.title"), { n: pub.handNumber }), detail: t("upstage.result.sub") };
  } else {
    status = { title: t("upstage.ended") };
  }

  /* ---------- dock ---------- */
  let dock = null;
  if (!seated) dock = null;
  else if (phase === "draw") {
    dock = (
      <ActionDock>
        <Button kind="primary" size="lg" className="up-go" loading={busy} onClick={() => (lock(), sendAction(UPSTAGE_ACTIONS.startHand))}>
          {t("upstage.draw.start")}
        </Button>
      </ActionDock>
    );
  } else if (phase === "tax" && amReceiver && !covered) {
    dock = (
      <ActionDock>
        <Button
          kind="primary"
          size="lg"
          className="up-return"
          disabled={picked !== owed}
          loading={busy}
          onClick={() => (lock(), sendAction(UPSTAGE_ACTIONS.taxReturn, { cards: selectionCardIds(selection, stacks) }))}
        >
          {t("upstage.tax.return")}
        </Button>
      </ActionDock>
    );
  } else if (phase === "play" && myTurn && !autoPassing && !covered) {
    dock = (
      <ActionDock>
        <Button size="lg" className="up-pass" disabled={!follow || busy} onClick={() => (lock(), sendAction(UPSTAGE_ACTIONS.pass))}>
          {t("upstage.play.pass")}
        </Button>
        <Button
          kind="primary"
          size="lg"
          className="up-play"
          disabled={lockReason !== null}
          loading={busy}
          onClick={() => (lock(), sendAction(UPSTAGE_ACTIONS.play, { cards: selectionCardIds(selection, stacks) }))}
        >
          {picked > 0 ? fmt(t("upstage.play.playN"), { n: picked }) : t("upstage.play.play")}
        </Button>
      </ActionDock>
    );
  } else if (phase === "handEnd") {
    dock = (
      <ActionDock>
        <Button kind="primary" size="lg" className="up-next" loading={busy} onClick={() => (lock(), sendAction(UPSTAGE_ACTIONS.nextHand))}>
          {isFinal ? t("upstage.result.finish") : t("upstage.hand.next")}
        </Button>
      </ActionDock>
    );
  }

  /* ---------- private zone ---------- */
  const showHand = seated && hand.length > 0 && (phase === "declare" || phase === "tax" || phase === "play");
  const privateZone = showHand ? (
    covered ? (
      <HandCover label={t("upstage.cover")} onOpen={uncover} />
    ) : (
      <HandStacks
        stacks={stacks}
        selection={selection}
        dimOf={dimOf}
        interactive={(phase === "tax" && amReceiver) || (!!myTurn && !autoPassing)}
        band={band}
        onTap={onTap}
        onClear={onClear}
      />
    )
  ) : iAmOut ? (
    <HandNote title={fmt(t("upstage.out"), { rank: rankLabel(lang, myPub?.rank ?? 1) })} />
  ) : undefined;

  /* ---------- end vote ---------- */
  const voteOpen = pub.endVote != null;
  const iVoted = voteOpen && currentPlayerId != null && currentPlayerId in (pub.endVote?.votes ?? {});
  const menu: FrameMenuItem[] =
    seated && phase !== "ended" && !voteOpen
      ? [
          {
            id: "endVote",
            label: t("frame.menu.endVote"),
            icon: "flag",
            disabled: voteCooldown > 0,
            sub: voteCooldown > 0 ? fmt(t("frame.vote.cooldown"), { s: voteCooldown }) : undefined,
            onSelect: () => sendAction(UPSTAGE_ACTIONS.proposeEnd),
          },
        ]
      : [];

  return (
    <>
    <GameFrame
      {...frame}
      round={{ current: Math.max(1, pub.handNumber), total: pub.totalHands, unit: "game" }}
      spectator={!seated}
      onSkipSeat={turnWait.onSkipSeat}
      skippable={turnWait.skippable}
      status={status}
      players={{ seats, turnBased: phase === "play", order: phase === "play" ? liveOrder : order }}
      privateZone={privateZone}
      dock={dock}
      menu={menu}
      endVote={
        voteOpen
          ? {
              agree: pub.endVote!.agreeCount,
              connected: pub.endVote!.connectedCount,
              needed: pub.endVote!.needed,
              voted: iVoted,
              onVote: seated ? (agree) => sendAction(UPSTAGE_ACTIONS.voteEnd, { agree }) : undefined,
            }
          : null
      }
    >
      {phase === "draw" ? (
        <DrawStage order={order} cards={pub.drawnCards} nameOf={nameOf} meId={currentPlayerId} />
      ) : phase === "declare" ? (
        <DealStage />
      ) : phase === "tax" ? (
        <TaxStage pairs={pairs} pending={pub.pendingTaxReceivers} nameOf={nameOf} meId={currentPlayerId} />
      ) : phase === "play" ? (
        <FitBox fitKey={`${follow?.cards.length ?? 0}|${band}`} className="up-table">
          <div className="up-pile" data-count={follow?.count ?? 0} data-value={follow?.value ?? ""}>
            <StageFeed feed={feed} icon={<Icon name="replay" />} />
            {follow ? (
              <div className="up-pile__cards">
                {follow.cards.map((card) => (
                  <UpCard key={card.id} value={card.value} />
                ))}
              </div>
            ) : (
              <div className="up-pile__empty">{t("upstage.pile.empty")}</div>
            )}
            <p className="up-pile__hint">{t("gamehint.upstage")}</p>
          </div>
        </FitBox>
      ) : phase === "handEnd" ? (
        <HandResult pub={pub} ranking={ranking} isFinal={isFinal} roomState={roomState} meId={currentPlayerId} />
      ) : null}
    </GameFrame>
      {phase === "declare" && pub.declareDeadline ? (
        <DealSheet
          until={pub.declareDeadline}
          kind={amDeclarer ? (mine?.declareKind ?? "revolt") : null}
          busy={busy}
          onAnswer={(revolt) => (lock(), sendAction(UPSTAGE_ACTIONS.declare, { revolt }))}
        />
      ) : null}
    </>
  );
};

/* ---------- stages ---------- */

/** First hand: everyone's flipped card, lowest first. */
const DrawStage = ({
  order,
  cards,
  nameOf,
  meId,
}: {
  order: string[];
  cards: Record<string, UpstageCard> | null;
  nameOf: (id: string) => string;
  meId: string | null;
}) => {
  const t = useT();
  return (
    <FitBox fitKey={order.length} className="up-table">
      <div className="up-draw">
        <p className="up-draw__title">{t("upstage.draw.title")}</p>
        <ol className="up-draw__grid">
          {order.map((id, i) => {
            const card = cards?.[id];
            return (
              <li className={`up-draw__cell${id === meId ? " is-me" : ""}`} key={id} data-player={id}>
                <span className="up-draw__nth">{fmt(t("upstage.nth"), { n: i + 1 })}</span>
                {card ? <UpCard value={card.value} size="hand" /> : <CardBack className="up-card up-card--hand" />}
                <span className="up-draw__name">{nameOf(id)}</span>
              </li>
            );
          })}
        </ol>
      </div>
    </FitBox>
  );
};

const DealStage = () => {
  const t = useT();
  return (
    <div className="up-deal">
      <div className="up-deal__deck">
        <CardBack className="up-card up-card--hand" />
        <CardBack className="up-card up-card--hand" />
        <CardBack className="up-card up-card--hand" />
        <CardBack className="up-card up-card--hand" />
      </div>
      <p className="up-deal__label">{t("upstage.deal")}</p>
    </div>
  );
};

/* "카드 나누는 중": the same bottom sheet on every screen for the whole window,
   so nobody can tell across the table who holds both stars. Only the holder's
   sheet carries the two buttons; when the window ends the hand just goes on. */
const DealSheet = ({
  until,
  kind,
  busy,
  onAnswer,
}: {
  until: number;
  kind: "revolt" | "grandRevolt" | null;
  busy: boolean;
  onAnswer: (revolt: boolean) => void;
}) => {
  const t = useT();
  const seconds = useCountdown(until);
  const [left] = useState(() => Math.max(0, until - Date.now()));
  return (
    <div className="up-dealscrim">
      <div className="up-dealsheet" role="dialog" aria-label={t("upstage.deal")} data-holder={kind ? "1" : "0"}>
        <p className="up-dealsheet__title">{kind ? t("upstage.declare.title") : t("upstage.deal")}</p>
        {kind === "grandRevolt" ? <p className="ui-text">{t("upstage.declare.lastSub")}</p> : null}
        <div className="up-dealsheet__time">
          <Icon name="clock" />
          <span className="up-dealsheet__bar">
            <span
              style={{
                animationDuration: `${left}ms`,
                width: `${Math.min(100, (left / UPSTAGE_DEAL_WINDOW_MS) * 100)}%`,
              }}
            />
          </span>
          <b>0:{String(seconds).padStart(2, "0")}</b>
        </div>
        {kind ? (
          <div className="up-dealsheet__actions">
            <Button kind="primary" size="lg" block className="up-declare__yes" loading={busy} onClick={() => onAnswer(true)}>
              {kind === "grandRevolt" ? t("upstage.declare.great") : t("upstage.declare.revolt")}
            </Button>
            <Button size="lg" block className="up-declare__no" disabled={busy} onClick={() => onAnswer(false)}>
              {t("upstage.declare.skip")}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
};

/** Penalty exchange: who gave to whom, and who still owes the return. */
const TaxStage = ({
  pairs,
  pending,
  nameOf,
  meId,
}: {
  pairs: Array<{ giver: string; receiver: string; count: number }>;
  pending: string[];
  nameOf: (id: string) => string;
  meId: string | null;
}) => {
  const t = useT();
  return (
    <FitBox fitKey={pairs.length} className="up-table">
      <div className="up-tax">
        {pairs.map((pair) => {
          const waiting = pending.includes(pair.receiver);
          return (
            <div
              className={`up-tax__pair${pair.receiver === meId || pair.giver === meId ? " is-me" : ""}`}
              key={pair.receiver}
              data-receiver={pair.receiver}
            >
              <p className="up-tax__line">
                {pair.receiver === meId
                  ? fmt(t("upstage.tax.from"), { name: nameOf(pair.giver), n: pair.count })
                  : fmt(t("upstage.tax.pair"), { from: nameOf(pair.giver), to: nameOf(pair.receiver), n: pair.count })}
              </p>
              <div className="up-tax__cards">
                {Array.from({ length: pair.count }, (_, i) => (
                  <CardBack key={i} className="up-card up-card--hand" />
                ))}
              </div>
              {waiting ? null : (
                <Chip icon="check" className="up-tax__state">
                  {t("upstage.tax.done")}
                </Chip>
              )}
            </div>
          );
        })}
      </div>
    </FitBox>
  );
};

/** Hand result: this hand's finishing order with the running total, and who
    exchanges with whom next hand. The last hand ranks by the total instead. */
const HandResult = ({
  pub,
  ranking,
  isFinal,
  roomState,
  meId,
}: {
  pub: UpstagePublicState;
  ranking: string[];
  isFinal: boolean;
  roomState: GameScreenProps["roomState"];
  meId: string | null;
}) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const scoreOf = (id: string) => pub.players.find((p) => p.playerId === id)?.cumulativeScore ?? 0;
  const base = (id: string) => ({
    id,
    nickname: roomState.players[id]?.nickname ?? "—",
    avatarKey: roomState.players[id]?.avatarKey,
    me: id === meId,
    offline: roomState.players[id] ? roomState.players[id].connectionStatus !== "online" : false,
  });
  let rows: ResultRowData[];
  if (isFinal) {
    const sorted = [...ranking].sort((a, b) => scoreOf(a) - scoreOf(b));
    const best = scoreOf(sorted[0] ?? "");
    const worst = scoreOf(sorted[sorted.length - 1] ?? "");
    rows = sorted.map((id) => {
      const score = scoreOf(id);
      return {
        ...base(id),
        rank: sorted.filter((other) => scoreOf(other) < score).length + 1,
        first: score === best,
        last: sorted.length > 2 && score === worst && score !== best && sorted.filter((o) => scoreOf(o) === worst).length === 1,
        value: <span className="hk-score">{fmt(t("upstage.result.total"), { n: score })}</span>,
      };
    });
  } else {
    rows = ranking.map((id, i) => ({
      ...base(id),
      rank: i + 1,
      first: i === 0,
      last: ranking.length > 2 && i === ranking.length - 1,
      value: (
        <span className="hk-score">{fmt(t("upstage.result.value"), { rank: rankLabel(lang, i + 1), n: scoreOf(id) })}</span>
      ),
    }));
  }
  const nextPairs = pub.penalty && !isFinal ? taxPairsOf(ranking) : [];
  const nameOf = (id: string) => roomState.players[id]?.nickname ?? "—";
  // 9+ rows on a phone (or two columns on a landscape phone) outgrow the stage:
  // shrink to fit like dice does, never clip a row (AGENTS §8-1)
  return (
    <FitBox fitKey={`${rows.length}-${nextPairs.length}`} className="up-resultfit">
      <RoundResult
        rows={rows}
        note={
          nextPairs.length > 0 ? (
            <div className="up-exchange">
              <span className="up-exchange__label">{t("upstage.result.exchange")}</span>
              {nextPairs.map((pair) => (
                <span className="up-exchange__line" key={pair.receiver}>
                  {fmt(t("upstage.result.exchangeLine"), { from: nameOf(pair.giver), to: nameOf(pair.receiver), n: pair.count })}
                </span>
              ))}
            </div>
          ) : undefined
        }
      />
    </FitBox>
  );
};
