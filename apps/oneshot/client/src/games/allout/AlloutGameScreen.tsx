import { isActingHost } from "../../room/members";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type {
  AlloutCard as TCard,
  AlloutColor,
  AlloutPrivateState,
  AlloutPublicState,
  TurnSecondsOption,
} from "@oneshot/shared";
import {
  ALLOUT_ACTIONS,
  ALLOUT_BANKRUPT_DEFAULT,
  ALLOUT_BANKRUPT_MAX,
  ALLOUT_BANKRUPT_MIN,
  ALLOUT_COLORS,
  ALLOUT_ROUNDS_DEFAULT,
  ALLOUT_ROUNDS_MAX,
  ALLOUT_ROUNDS_MIN,
  DEFAULT_TURN_SECONDS,
} from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, useLangStore, useT } from "../../i18n";
import { Button, Chip, Sheet, Stepper, Toggle } from "../../ui/kit";
import { useCountdown } from "../../ui/useCountdown";
import { useLatest } from "../../ui/useLatest";
import { resultMarks } from "../resultMarks";
import {
  ActionDock,
  FitBox,
  GameFrame,
  RoundResult,
  StageSeat,
  SetupRow,
  SetupStage,
  seatsFromRoom,
  useSizeBand,
} from "../frame";
import type { FrameMenuItem, FrameSeat, FrameStatus, ResultRowData, SizeBand } from "../frame";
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
} from "../upstage/handKit";
import { rankLabel } from "../upstage/UpstageGameScreen";
import { AlloutCardFace, ColorShape, DirectionIcon } from "./AlloutCard";
import { aroundSeats, canStart, compatible, drawnCardPlayable, handStep, isColorless } from "./rules";

/** one shared empty hand (spectators have no private state): never a fresh [] per render */
const NO_CARDS: TCard[] = [];

/** seats sit around the stage on bigger screens, up to this many */
const AROUND_MAX: Partial<Record<SizeBand, number>> = { tablet: 8, wide: 16 };

export const AlloutGameScreen = ({ roomState, privateState, currentPlayerId }: GameScreenProps) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const send = useRoomStore((s) => s.send);
  const band = useSizeBand();

  // setup controls (host)
  const [rounds, setRounds] = useSetupMemory<number>("allout.rounds", ALLOUT_ROUNDS_DEFAULT, isIntIn(ALLOUT_ROUNDS_MIN, ALLOUT_ROUNDS_MAX));
  const [bankruptcyOn, setBankruptcyOn] = useSetupMemory<boolean>("allout.bankruptcyOn", false, isBool);
  const [limit, setLimit] = useSetupMemory<number>("allout.limit", ALLOUT_BANKRUPT_DEFAULT, isIntIn(ALLOUT_BANKRUPT_MIN, ALLOUT_BANKRUPT_MAX));
  const [turnSeconds, setTurnSeconds] = useSetupMemory<TurnSecondsOption>("allout.turnSeconds", DEFAULT_TURN_SECONDS, isTurnSeconds);

  const pub = roomState.activeGame?.publicState as AlloutPublicState | undefined;
  const mine = privateState as AlloutPrivateState | null;
  const isHost = isActingHost(roomState, currentPlayerId);
  const myPub = pub?.players.find((p) => p.playerId === currentPlayerId) ?? null;
  const seated = myPub != null;
  const voteCooldown = useCountdown(pub?.endVoteCooldownUntil);

  const hand = mine?.hand ?? NO_CARDS;
  const [selected, setSelected] = useState<string[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [colorOpen, setColorOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const [covered, uncover] = useHandCover();
  const [feed, pushFeed] = useFeed();

  const sendAction = (type: string, payload?: unknown) =>
    send({ type: "game:action", action: { type, payload, clientActionId: crypto.randomUUID() } });

  const turnSig = `${pub?.phase}|${pub?.roundNumber}|${pub?.currentTurnPlayerId}|${pub?.pendingAttack}|${pub?.drawnPendingPlayerId}`;
  const [busy, lock] = useBusy(`${turnSig}|${pub?.lastPlay?.seq}|${pub?.lastDraw?.seq}|${hand.length}`);

  // a new turn starts with nothing picked and no local decision open
  useEffect(() => {
    setSelected([]);
    setHint(null);
    setColorOpen(false);
    setPicking(false);
    setTarget(null);
  }, [turnSig]);

  // feed: what a skill card just did (the table itself shows numbers and attacks)
  const seen = useRef<{ seq: number; myCount: number; round: string } | null>(null);
  // keyed on the play sequence + my card count; everything else is read as of
  // the moment it fires (the public state changes identity on every broadcast)
  const feedLive = useLatest({ pub, currentPlayerId, seated, t });
  const lastPlaySeq = pub?.lastPlay?.seq;
  const handCount = hand.length;
  useEffect(() => {
    const { pub, currentPlayerId, seated, t } = feedLive.current;
    if (!pub) return;
    const seq = pub.lastPlay?.seq ?? 0;
    const prev = seen.current;
    const round = `${pub.phase}|${pub.roundNumber}`;
    seen.current = { seq, myCount: handCount, round };
    // only a play made while this screen watched the same round (not the deal)
    if (!prev || prev.seq === seq || prev.round !== round || !pub.top || pub.phase !== "play" || !pub.lastPlay) return;
    const kind = pub.top.card.kind;
    if (kind === "reverse") pushFeed(t("allout.feed.reverse"));
    else if (kind === "reflect") pushFeed(t("allout.feed.reflect"));
    else if (kind === "shield") pushFeed(t("allout.feed.shield"));
    else if (kind === "exchange") {
      const before = prev.myCount - (pub.lastPlay?.byPlayerId === currentPlayerId ? 1 : 0);
      pushFeed(
        seated && before !== handCount
          ? fmt(t("allout.feed.exchangeMine"), { a: before, b: handCount })
          : t("allout.feed.exchange"),
      );
    }
  }, [lastPlaySeq, handCount, pushFeed, feedLive]);

  /* ---------- my turn: what can be played ---------- */
  const activeColor: AlloutColor = pub?.top?.color ?? "red";
  const inPlay = pub?.phase === "play";
  const myTurn = !!inPlay && pub.currentTurnPlayerId === currentPlayerId && seated;
  const drawn = !!inPlay && pub.drawnPendingPlayerId === currentPlayerId;
  const drawnCard = drawn ? hand.find((c) => c.id === mine?.drawnCardId) : undefined;
  const pending = pub?.pendingAttack ?? 0;
  const underAttack = pending > 0;
  const startable = (card: TCard): boolean => canStart(card, pub?.top ?? null, activeColor, pending);
  const drawnPlayable = !drawn || !drawnCard ? true : drawnCardPlayable(drawnCard, hand, pub?.top ?? null, activeColor);
  const hasResponse = !underAttack || hand.some(startable);

  /* No decision left → the server acts for me after a beat (`autoActAt`) and
     the screen says so, instead of a dead "받기 / 패스" button. */
  const autoTaking = myTurn && (pub.autoActKind === "take" || (underAttack && !drawn && !hasResponse && hand.length > 0));
  const autoPassing = myTurn && !autoTaking && (pub.autoActKind === "pass" || (drawn && !drawnPlayable));

  // what the server just did for someone: a toast for me, one feed line for the rest
  useAutoNotice(pub?.lastAuto, (auto) => {
    if (auto.playerId === currentPlayerId) {
      showToast(
        auto.reason === "skip"
          ? t("hand.auto.skipped")
          : auto.reason === "timeout"
            ? // an away seat is moved on without drawing
              t(auto.kind === "pass" ? "hand.auto.timeout" : "allout.toast.timeout")
            : auto.kind === "take"
              ? t("allout.toast.autoTake")
              : t("allout.toast.autoPass"),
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

  // the drawn card is the one being decided: it starts out picked
  const drawnId = drawn && drawnPlayable ? (drawnCard?.id ?? null) : null;
  useEffect(() => {
    if (drawnId) setSelected([drawnId]);
  }, [drawnId]);

  const frame = { gameId: "allout" as const, roomState, currentPlayerId, className: "scr--allout" };
  if (!pub) return <GameFrame {...frame} status={{ title: t("frame.loading") }} loading />;

  const nameOf = (id: string): string => roomState.players[id]?.nickname ?? "—";
  const cardsLabel = (n: number) => fmt(t("allout.count"), { n });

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
                className="ao-start"
                onClick={() =>
                  sendAction(ALLOUT_ACTIONS.configure, { totalRounds: rounds, bankruptcyOn, bankruptcyLimit: limit, turnSeconds })
                }
              >
                {t("frame.setup.start")}
              </Button>
            </ActionDock>
          ) : null
        }
      >
        <SetupStage
          gameId="allout"
          isHost={isHost}
          summary={[{ icon: "users", label: fmt(t("frame.setup.players"), { n: pub.players.length }) }]}
        >
          <TurnSecondsRow value={turnSeconds} onChange={setTurnSeconds} />
          <SetupRow label={t("allout.setup.rounds")} hint={`${ALLOUT_ROUNDS_MIN}~${ALLOUT_ROUNDS_MAX}`}>
            <Stepper
              label={t("allout.setup.rounds")}
              value={rounds}
              min={ALLOUT_ROUNDS_MIN}
              max={ALLOUT_ROUNDS_MAX}
              onChange={setRounds}
              decreaseLabel={t("stepper.decrease")}
              increaseLabel={t("stepper.increase")}
            />
          </SetupRow>
          <SetupRow label={t("allout.setup.bankruptcy")} hint={t("allout.setup.bankruptcyDesc")}>
            <Toggle
              label={t("allout.setup.bankruptcy")}
              checked={bankruptcyOn}
              onChange={setBankruptcyOn}
              onLabel={t("toggle.on")}
              offLabel={t("toggle.off")}
            />
          </SetupRow>
          <SetupRow
            label={t("allout.setup.limit")}
            hint={`${ALLOUT_BANKRUPT_MIN}~${ALLOUT_BANKRUPT_MAX}`}
            disabledReason={bankruptcyOn ? null : t("allout.setup.limitLocked")}
          >
            <Stepper
              label={t("allout.setup.limit")}
              value={limit}
              min={bankruptcyOn ? ALLOUT_BANKRUPT_MIN : limit}
              max={bankruptcyOn ? ALLOUT_BANKRUPT_MAX : limit}
              onChange={setLimit}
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
  const isFinal = pub.roundNumber >= pub.totalRounds;
  const ranking = pub.lastRoundRanking ?? order;
  const first = selected.length > 0 ? (hand.find((c) => c.id === selected[0]) ?? null) : null;
  const iAmOut = phase === "play" && seated && (myPub.finished || myPub.bankrupt);
  const acting = myTurn && !autoTaking && !autoPassing;

  /* ---------- seats ---------- */
  const seatExtra = (id: string): Partial<FrameSeat> => {
    const gp = pubOf(id);
    if (!gp) return { state: "out" };
    if (phase === "roundEnd" || phase === "ended") {
      const rank = ranking.indexOf(id);
      return { note: gp.bankrupt ? t("allout.bankrupt") : rank < 0 ? null : rankLabel(lang, rank + 1) };
    }
    if (gp.bankrupt) return { state: "out", note: t("allout.bankrupt") };
    if (gp.finished) return { state: "done", note: gp.rank != null ? rankLabel(lang, gp.rank) : null };
    return { count: cardsLabel(gp.handCount), state: pub.currentTurnPlayerId === id ? "turn" : null };
  };
  const seatAt = new Map(order.map((id, i) => [id, i]));
  const seats: FrameSeat[] = seatsFromRoom(roomState, currentPlayerId, (p) => seatExtra(p.id)).sort(
    (a, b) => (seatAt.get(a.id) ?? 99) - (seatAt.get(b.id) ?? 99),
  );
  // turn order in play direction, without whoever is already out
  const liveOrder = (pub.direction === 1 ? order : [...order].reverse()).filter((id) => {
    const gp = pubOf(id);
    return gp != null && !gp.finished && !gp.bankrupt;
  });
  const nextId =
    phase === "play" && pub.currentTurnPlayerId && liveOrder.length > 1
      ? liveOrder[(liveOrder.indexOf(pub.currentTurnPlayerId) + 1) % liveOrder.length]
      : null;
  const around = phase === "play" && order.length >= 2 && order.length <= (AROUND_MAX[band] ?? 0);

  /* ---------- exchange target / colour / send ---------- */
  const candidates = pub.players.filter((p) => p.playerId !== currentPlayerId && !p.finished && !p.bankrupt).map((p) => p.playerId);
  const reasonFor = (seat: FrameSeat): string | undefined => {
    if (seat.me) return undefined;
    const gp = pubOf(seat.id);
    return gp?.bankrupt ? t("allout.bankrupt") : gp?.finished ? t("allout.target.done") : undefined;
  };
  const doSend = (chosenColor?: AlloutColor, exchangeTargetId?: string) => {
    lock();
    sendAction(ALLOUT_ACTIONS.play, { cards: selected, chosenColor, exchangeTargetId });
    setColorOpen(false);
    setPicking(false);
    setTarget(null);
  };
  const submitPlay = () => {
    if (!first) return;
    if (first.kind === "exchange" && !target) {
      // a single candidate needs no picking
      if (candidates.length === 1) {
        setTarget(candidates[0]!);
        setColorOpen(true);
      } else setPicking(true);
      return;
    }
    if (isColorless(first.kind)) {
      setColorOpen(true);
      return;
    }
    doSend();
  };
  const onPickTarget = (id: string) => {
    setTarget(id);
    setPicking(false);
    setColorOpen(true); // an exchange also names the next colour
  };
  // backing out of the colour also drops the target, or a replay would reuse it
  const cancelDecision = () => {
    setColorOpen(false);
    setPicking(false);
    setTarget(null);
  };

  /* ---------- hand taps ---------- */
  const colorName = t(`allout.color.${activeColor}`);
  const topCard = pub.top?.card ?? null;
  const topWord = !topCard
    ? null
    : topCard.kind === "number"
      ? String(topCard.value)
      : topCard.kind === "plus2"
        ? "+2"
        : topCard.kind === "reverse"
          ? t("allout.card.reverse")
          : null;
  const need = topWord ? fmt(t("allout.s.needBoth"), { color: colorName, value: topWord }) : colorName;
  const whyNot = (): string =>
    drawn ? t("allout.lock.drawn") : underAttack ? t("allout.lock.attack") : fmt(t("allout.lock.match"), { need });
  const opens = (card: TCard): boolean =>
    drawn ? !!drawnCard && drawnPlayable && (card.id === drawnCard.id || compatible(card, drawnCard)) : startable(card);
  const onTapCard = (card: TCard) => {
    if (!acting || picking) return;
    if (selected.includes(card.id)) {
      setSelected(selected.filter((id) => id !== card.id));
      setHint(null);
      return;
    }
    if (first && compatible(card, first)) {
      setSelected([...selected, card.id]);
      setHint(null);
      return;
    }
    if (opens(card)) {
      // another number / kind starts a new set — say why the old one was dropped
      setSelected([card.id]);
      setHint(first ? t("allout.lock.multi") : null);
      return;
    }
    setHint(whyNot());
  };
  // playable now = may open a play, or joins the set being built
  const playable = (card: TCard): boolean => (first ? compatible(card, first) || opens(card) : opens(card));
  // a drawn-card play must contain the drawn card
  const setHasDrawn = !drawn || !drawnCard || selected.includes(drawnCard.id);
  const canPlay = acting && selected.length > 0 && setHasDrawn && !picking;

  /* ---------- status ---------- */
  const turnName = pub.currentTurnPlayerId ? nameOf(pub.currentTurnPlayerId) : "—";
  let status: FrameStatus;
  if (phase === "roundEnd") {
    status = {
      title: isFinal ? t("allout.result.finalTitle") : fmt(t("allout.result.title"), { n: pub.roundNumber }),
      // a stalled round (nobody could play, nothing to draw) says so
      detail: t(pub.roundEndReason === "stall" ? "allout.result.stall" : "allout.result.sub"),
    };
  } else if (phase === "ended") {
    status = { title: t("allout.ended") };
  } else if (picking) {
    status = {
      title: t("allout.s.pick"),
      end: (
        <Button size="sm" className="ao-cancel" onClick={cancelDecision}>
          {t("allout.color.cancel")}
        </Button>
      ),
    };
  } else if (myTurn && covered) {
    status = { title: t("allout.s.open") };
  } else if (autoTaking) {
    status = { title: t("allout.s.autoTake") };
  } else if (autoPassing) {
    status = { title: t("allout.s.autoPass") };
  } else if (myTurn && drawn) {
    status = { title: t("allout.s.drawn"), detail: hint ?? (selected.length > 0 && !setHasDrawn ? t("allout.lock.drawn") : null) };
  } else if (myTurn && underAttack) {
    status = { title: fmt(t("allout.s.attack"), { n: pending }), detail: hint };
  } else if (myTurn) {
    status = { title: fmt(t("allout.s.turn"), { need }), detail: hint };
  } else {
    status = { title: fmt(t("allout.s.turnOf"), { name: turnName }) };
  }
  if (phase === "play" && !picking) status = turnWait.status({ ...status, timerUntil: pub.turnDeadline });

  /* ---------- dock ---------- */
  let dock: ReactNode = null;
  if (!seated) dock = null;
  else if (phase === "roundEnd") {
    dock = (
      <ActionDock>
        <Button kind="primary" size="lg" className="ao-next" loading={busy} onClick={() => (lock(), sendAction(ALLOUT_ACTIONS.nextRound))}>
          {isFinal ? t("allout.result.finish") : t("allout.roundEnd.next")}
        </Button>
      </ActionDock>
    );
  } else if (phase === "play" && acting && !covered) {
    dock = (
      <ActionDock>
        {drawn ? (
          <Button size="lg" className="ao-pass" disabled={busy || picking} onClick={() => (lock(), sendAction(ALLOUT_ACTIONS.pass))}>
            {t("allout.play.pass")}
          </Button>
        ) : (
          <Button size="lg" className="ao-draw" disabled={busy || picking} onClick={() => (lock(), sendAction(ALLOUT_ACTIONS.draw))}>
            {underAttack ? fmt(t("allout.play.take"), { n: pending }) : t("allout.play.draw")}
          </Button>
        )}
        <Button kind="primary" size="lg" className="ao-play" disabled={!canPlay} loading={busy} onClick={submitPlay}>
          {selected.length > 0 ? fmt(t("allout.play.playN"), { n: selected.length }) : t("allout.play.play")}
        </Button>
      </ActionDock>
    );
  }

  /* ---------- private zone ---------- */
  const privateZone =
    seated && phase === "play" && hand.length > 0 && !iAmOut ? (
      covered ? (
        <HandCover label={t("allout.cover")} onOpen={uncover} />
      ) : (
        <AlloutHand
          cards={hand}
          selected={selected}
          drawnId={drawn ? (mine?.drawnCardId ?? null) : null}
          dimOf={(card) => acting && !selected.includes(card.id) && !playable(card)}
          interactive={acting && !picking}
          onTap={onTapCard}
        />
      )
    ) : iAmOut ? (
      myPub.bankrupt ? (
        <HandNote title={t("allout.bankruptNote")} sub={fmt(t("allout.bankruptSub"), { n: pub.bankruptcyLimit })} />
      ) : (
        <HandNote title={fmt(t("allout.out"), { rank: rankLabel(lang, myPub.rank ?? 1) })} />
      )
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
            onSelect: () => sendAction(ALLOUT_ACTIONS.proposeEnd),
          },
        ]
      : [];

  const auto = autoTaking ? "take" : autoPassing ? "pass" : undefined;
  return (
    <>
      <GameFrame
        {...frame}
        round={{ current: pub.roundNumber, total: pub.totalRounds }}
        spectator={!seated}
        onSkipSeat={turnWait.onSkipSeat}
        skippable={turnWait.skippable}
        status={status}
        players={{
          display: around ? "stage" : "auto",
          seats,
          turnBased: phase === "play",
          order: phase === "play" ? liveOrder : order,
          select: picking && !around ? { candidates, onPick: onPickTarget, reasonFor } : null,
        }}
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
                onVote: seated ? (agree) => sendAction(ALLOUT_ACTIONS.voteEnd, { agree }) : undefined,
              }
            : null
        }
      >
        {phase === "play" ? (
          <div className={`ao-table${around ? " ao-table--around" : ""}${picking ? " is-picking" : ""}`} data-auto={auto} data-attack={pending} data-color={activeColor}>
            {around
              ? aroundSeats(order, seated ? currentPlayerId : null).map((pos) => {
                  const seat = seats.find((s) => s.id === pos.id);
                  if (!seat) return null;
                  const pickable = candidates.includes(seat.id);
                  return (
                    <div
                      className="ao-seat"
                      key={seat.id}
                      style={{ "--ao-x": pos.x, "--ao-y": pos.y } as CSSProperties}
                    >
                      <StageSeat
                        seat={seat}
                        shape="row"
                        size="sm"
                        sub={seat.id === nextId ? t("frame.seat.next") : undefined}
                        onPress={picking && !seat.me ? () => onPickTarget(seat.id) : undefined}
                        disabled={picking && !pickable}
                        disabledReason={picking && !pickable ? reasonFor(seat) : undefined}
                      />
                    </div>
                  );
                })
              : null}
            <Center around={around} fitKey={`${band}|${drawn ? 1 : 0}|${underAttack ? 1 : 0}`}>
              <StageFeed feed={feed} />
              <div className="ao-center__cards">
                {/* the pile looks like the thing you draw from, so on my turn it IS:
                    the same action (and the same lock) as the dock's 뽑기 */}
                {phase === "play" && acting && !covered && !drawn ? (
                  <button
                    type="button"
                    className="ao-deck ao-deck--btn"
                    disabled={busy || picking}
                    aria-label={underAttack ? fmt(t("allout.play.take"), { n: pending }) : t("allout.play.draw")}
                    onClick={() => (lock(), sendAction(ALLOUT_ACTIONS.draw))}
                  >
                    <CardBack className="ao-card ao-card--table" />
                    <span className="ao-deck__n">{fmt(t("allout.pile"), { n: pub.drawPileCount })}</span>
                  </button>
                ) : (
                  <div className="ao-deck">
                    <CardBack className="ao-card ao-card--table" />
                    <span className="ao-deck__n">{fmt(t("allout.pile"), { n: pub.drawPileCount })}</span>
                  </div>
                )}
                {topCard ? <AlloutCardFace key={topCard.id} card={topCard} size="table" className="ao-top" /> : null}
              </div>
              <div className="ao-chips">
                <span className={`ui-chip ao-color ao-color--${activeColor}`}>
                  <ColorShape color={activeColor} />
                  <span>{fmt(t("allout.color.now"), { color: colorName })}</span>
                </span>
                <span
                  className="ao-dirchip"
                  role="img"
                  aria-label={t(pub.direction === 1 ? "allout.dir.cw" : "allout.dir.ccw")}
                  title={t(pub.direction === 1 ? "allout.dir.cw" : "allout.dir.ccw")}
                >
                  <DirectionIcon clockwise={pub.direction === 1} />
                </span>
                {underAttack ? (
                  <Chip kind="warning" icon="warning" className="ao-attack">
                    {fmt(t("allout.attack"), { n: pending })}
                  </Chip>
                ) : null}
              </div>
              {drawn && drawnCard ? (
                <div className="ao-drawn">
                  <span className="ao-drawn__label">{t("allout.drawnLabel")}</span>
                  <AlloutCardFace card={drawnCard} size="table" />
                </div>
              ) : null}
            </Center>
          </div>
        ) : phase === "roundEnd" ? (
          <AlloutRoundResult pub={pub} ranking={ranking} roomState={roomState} meId={currentPlayerId} />
        ) : null}
      </GameFrame>

      {/* one person's decision, open on this device only: nobody else's status changes */}
      <Sheet open={colorOpen} onClose={cancelDecision} title={t("allout.color.title")} variant="dialog" className="ao-colorsheet">
        <div className="ao-colors">
          {ALLOUT_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              className={`ao-colorbtn ao-color--${color}`}
              data-color={color}
              onClick={() => doSend(color, target ?? undefined)}
            >
              <ColorShape color={color} />
              <span>{t(`allout.color.${color}`)}</span>
            </button>
          ))}
        </div>
        <Button className="ao-colors__cancel" onClick={cancelDecision}>
          {t("allout.color.cancel")}
        </Button>
      </Sheet>
    </>
  );
};

/** The middle of the table. Around a ring of seats it sits in the centre as it
    is; alone on a phone it shrinks to fit before anything is cut off. */
const Center = ({ around, fitKey, children }: { around: boolean; fitKey: string; children: ReactNode }) =>
  around ? (
    <div className="ao-center">{children}</div>
  ) : (
    <FitBox fitKey={fitKey} className="ao-fit">
      <div className="ao-center">{children}</div>
    </FitBox>
  );

/* ---------- hand ----------
   Cards overlap just enough to fit and never show less than 44px each; past
   that only this row scrolls sideways and a "+n" marker says how many more. */
const AlloutHand = ({
  cards,
  selected,
  drawnId,
  dimOf,
  interactive,
  onTap,
}: {
  cards: TCard[];
  selected: string[];
  drawnId: string | null;
  dimOf: (card: TCard) => boolean;
  interactive: boolean;
  onTap: (card: TCard) => void;
}) => {
  const t = useT();
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ width: 0, card: 52, left: 0 });

  useLayoutEffect(() => {
    if (!el) return;
    let raf = 0;
    const measure = () => {
      const card = el.querySelector<HTMLElement>(".ao-card")?.offsetWidth ?? 52;
      setBox((prev) =>
        prev.width === el.clientWidth && prev.card === card && prev.left === el.scrollLeft
          ? prev
          : { width: el.clientWidth, card, left: el.scrollLeft },
      );
    };
    measure();
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    });
    ro.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [el, cards.length]);

  // a fanned card shows its left strip only: keep that strip wide enough for a
  // two-character value ("12", "+2") on the 76px tablet / wide card too
  const step = box.width > 0 ? handStep(box.width - 4, box.card, cards.length, Math.max(44, Math.round(box.card * 0.7))) : box.card + 6;
  const fanned = step < box.card;
  const scrolls = box.width > 0 && box.card + step * (cards.length - 1) > box.width + 1;
  // cards whose first 44px are still off to the right
  const shown = box.width > 0 ? Math.floor((box.left + box.width - 44) / step) + 1 : cards.length;
  const more = scrolls ? Math.max(0, cards.length - shown) : 0;
  // cards I could play that sit past the edge: the marker says so, or a hand
  // sorted by colour hides the only playable card with nothing pointing at it
  const playableHidden = interactive && more > 0 ? cards.slice(shown).filter((card) => !dimOf(card)).length : 0;

  return (
    <div className="ao-handwrap">
      <div
        ref={setEl}
        className={`ao-hand${scrolls ? " is-scroll" : ""}${fanned ? " is-fan" : ""}`}
        data-cards={cards.length}
        data-step={Math.round(step)}
        style={{ "--ao-step": `${step - box.card}px` } as CSSProperties}
      >
        {cards.map((card) => (
          <AlloutCardFace
            key={card.id}
            card={card}
            selected={selected.includes(card.id)}
            state={dimOf(card) ? "dim" : "normal"}
            drawn={card.id === drawnId}
            onClick={interactive ? () => onTap(card) : undefined}
          />
        ))}
      </div>
      {more > 0 ? (
        // a real button: it shows the next cards (the row also swipes)
        <button
          type="button"
          className={`ao-hand__more${playableHidden > 0 ? " has-playable" : ""}`}
          aria-label={
            playableHidden > 0 ? fmt(t("allout.morePlayable"), { n: more, k: playableHidden }) : fmt(t("allout.more"), { n: more })
          }
          onClick={() => el?.scrollBy({ left: Math.max(step, box.width - box.card), behavior: "smooth" })}
        >
          <span>{fmt(t("allout.more"), { n: more })} →</span>
          {playableHidden > 0 ? <b className="ao-hand__playable">{fmt(t("allout.moreK"), { k: playableHidden })}</b> : null}
        </button>
      ) : null}
    </div>
  );
};

/* ---------- round result ---------- */
const AlloutRoundResult = ({
  pub,
  ranking,
  roomState,
  meId,
}: {
  pub: AlloutPublicState;
  ranking: string[];
  roomState: GameScreenProps["roomState"];
  meId: string | null;
}) => {
  const t = useT();
  // a stalled round ranks by hand count, so seats can share a place
  const rankOf = (id: string, i: number): number => pub.players.find((p) => p.playerId === id)?.rank ?? i + 1;
  const marks = resultMarks(ranking.map((id, i) => ({ playerId: id, rank: rankOf(id, i) })));
  const rows: ResultRowData[] = ranking.map((id, i) => {
    const gp = pub.players.find((p) => p.playerId === id);
    const total = gp?.cumulativeScore ?? 0;
    const player = roomState.players[id];
    return {
      id,
      rank: rankOf(id, i),
      nickname: player?.nickname ?? "—",
      avatarKey: player?.avatarKey,
      me: id === meId,
      offline: player ? player.connectionStatus !== "online" : false,
      first: marks.first.has(id),
      last: marks.last.has(id),
      value: (
        <span className="hk-score">
          {gp?.bankrupt
            ? fmt(t("allout.result.bankrupt"), { n: total })
            : (gp?.handCount ?? 0) > 0
              ? fmt(t("allout.result.left"), { k: gp!.handCount, n: total })
              : fmt(t("allout.result.done"), { n: total })}
        </span>
      ),
    };
  });
  // 9+ rows on a phone (or two columns on a landscape phone) outgrow the stage:
  // shrink to fit like dice does, never clip a row (AGENTS §8-1)
  return (
    <FitBox fitKey={rows.length} className="ao-resultfit">
      <RoundResult rows={rows} />
    </FitBox>
  );
};
