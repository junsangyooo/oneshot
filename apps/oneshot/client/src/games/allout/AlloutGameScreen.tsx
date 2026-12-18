import { isActingHost, playerName, rowFace } from "../../room/members";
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
import { fmt, useLangStore, useT } from "../../i18n";
import { Button, Sheet, Stepper, Toggle } from "../../ui/kit";
import { useLatest } from "../../ui/useLatest";
import { resultMarks } from "../resultMarks";
import {
  ActionDock,
  FitBox,
  GameFrame,
  RoundResult,
  StageSeat,
  SetupRow,
  SetupFrame,
  seatsFromRoom,
  useSizeBand,
} from "../frame";
import { Timer, notify, useActionLock, useEndVote, useServerSkew } from "../frame";
import type { FrameSeat, FrameStatus, ResultRowData, SizeBand } from "../frame";
import { isBool, isIntIn, isTurnSeconds, useSetupMemory } from "../frame/useSetupMemory";
import type { GameScreenProps } from "../manifest";
import {
  CardBack,
  HandCover,
  HandNote,
  StageFeed,
  TurnSecondsRow,
  useAutoNotice,
  rankLabel,
  useFeed,
  useHandCover,
} from "../hand/handKit";
import { AlloutCardFace, ColorShape, DirectionIcon } from "./AlloutCard";
import { aroundSeats, canStart, compatible, handStep, isColorless } from "./rules";

/** one shared empty hand (spectators have no private state): never a fresh [] per render */
const NO_CARDS: TCard[] = [];

/** seats sit around the stage on bigger screens, up to this many */
const AROUND_MAX: Partial<Record<SizeBand, number>> = { tablet: 8, wide: 16 };

export const AlloutGameScreen = ({ roomState, privateState, currentPlayerId }: GameScreenProps) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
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
  const vote = useEndVote({
    roomState,
    currentPlayerId,
    open: !!pub && pub.phase !== "ended" && pub.phase !== "setup",
  });

  const hand = mine?.hand ?? NO_CARDS;
  const [selected, setSelected] = useState<string[]>([]);
  const [colorOpen, setColorOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [covered, uncover] = useHandCover();
  const [feed, pushFeed] = useFeed();
  const skew = useServerSkew();


  const turnSig = `${pub?.phase}|${pub?.roundNumber}|${pub?.currentTurnPlayerId}|${pub?.pendingAttack}|${pub?.drawnPendingPlayerId}`;
  // in-flight lock for my last action: released when the server answers it
  // (ack after the new state, a refusal, STALE) or goes quiet — AGENTS §7-5
  const { busy, run } = useActionLock();
  const act = (type: string, payload?: unknown) => run(type, payload, { gated: true });

  // a new turn starts with nothing picked and no local decision open
  useEffect(() => {
    setSelected([]);
    setColorOpen(false);
    setPicking(false);
  }, [turnSig]);

  // feed: what a skill card just did (the table itself shows numbers and attacks)
  const seen = useRef<{ seq: number; myCount: number; round: string; pending: number } | null>(null);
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
    seen.current = { seq, myCount: handCount, round, pending: pub.pendingAttack };
    // only a play made while this screen watched the same round (not the deal)
    if (!prev || prev.seq === seq || prev.round !== round || !pub.top || pub.phase !== "play" || !pub.lastPlay) return;
    const kind = pub.top.card.kind;
    if (kind === "reverse") pushFeed(t("allout.feed.reverse"));
    else if (kind === "reflect") pushFeed(t("allout.feed.reflect"));
    // a shield with no attack is a plain card: only a block is news
    else if (kind === "shield" && prev.pending > 0) pushFeed(t("allout.feed.shield"));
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
  // I played an Exchange: my new hand is in view, the next colour is mine to name
  const colorPick = !!inPlay && seated && pub.colorPendingPlayerId === currentPlayerId;
  /* Nothing left to play → only the one move left is live (뽑기 / 받기) and no
     card is raised. A drawn card the server left with me is always playable
     (it moves the turn on when it is not). Nothing moves on by itself. */
  // (no hand yet — right after a reload — is not "nothing to play")
  const onlyMove: "draw" | "take" | null =
    !myTurn || !mine || hand.length === 0 || drawn || colorPick ? null : hand.some(startable) ? null : underAttack ? "take" : "draw";

  // what the server just did for someone (turn timer, host skip): a toast for me, one feed line for the rest
  useAutoNotice(pub?.lastAuto, (auto) => {
    if (auto.playerId === currentPlayerId) {
      notify(
        auto.reason === "skip"
          ? t("hand.auto.skipped")
          : // an away seat is moved on without drawing
            t(
              auto.kind === "pass"
                ? "hand.auto.timeout"
                : auto.kind === "take"
                  ? "allout.toast.timeoutTake"
                  : auto.kind === "color"
                    ? "allout.toast.timeoutColor"
                    : "allout.toast.timeout",
            ),
      );
    } else {
      pushFeed(
        fmt(t(auto.reason === "skip" ? "hand.feed.skipped" : "hand.feed.timeout"), {
          name: playerName(roomState, auto.playerId),
        }),
      );
    }
  });

  // the card just drawn: only it is raised at first; picking it raises what can go with it
  const drawnId = drawn ? (drawnCard?.id ?? null) : null;

  const frame = { gameId: "allout" as const, roomState, currentPlayerId, className: "scr--allout" };
  if (!pub) return <GameFrame {...frame} status={{ title: t("frame.loading") }} loading />;

  const nameOf = (id: string): string => playerName(roomState, id);
  const cardsLabel = (n: number) => fmt(t("allout.count"), { n });

  /* ---------- setup ---------- */
  if (pub.phase === "setup") {
    return (
      <SetupFrame
        {...frame}
        isHost={isHost}
        summary={[{ icon: "users", label: fmt(t("frame.setup.players"), { n: pub.players.length }) }]}
        start={{
          type: ALLOUT_ACTIONS.configure,
          payload: () => ({ totalRounds: rounds, bankruptcyOn, bankruptcyLimit: limit, turnSeconds }),
          className: "ao-start",
        }}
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
      </SetupFrame>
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
  // cards are live on my turn, except while I name the colour after an Exchange
  const acting = myTurn && !colorPick;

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
  const around = phase === "play" && order.length >= 2 && order.length <= (AROUND_MAX[band] ?? 0);

  /* ---------- exchange target / colour / send ---------- */
  const candidates = pub.players.filter((p) => p.playerId !== currentPlayerId && !p.finished && !p.bankrupt).map((p) => p.playerId);
  const reasonFor = (seat: FrameSeat): string | undefined => {
    if (seat.me) return undefined;
    const gp = pubOf(seat.id);
    return gp?.bankrupt ? t("allout.bankrupt") : gp?.finished ? t("allout.target.done") : undefined;
  };
  const doSend = (chosenColor?: AlloutColor, exchangeTargetId?: string) => {
    act(ALLOUT_ACTIONS.play, { cards: selected, chosenColor, exchangeTargetId });
    setColorOpen(false);
    setPicking(false);
  };
  const submitPlay = () => {
    if (!first) return;
    if (first.kind === "exchange") {
      // the colour is named after the swap, with the new hand in view; a single
      // candidate needs no picking
      if (candidates.length === 1) doSend(undefined, candidates[0]);
      else setPicking(true);
      return;
    }
    if (isColorless(first.kind)) {
      setColorOpen(true);
      return;
    }
    doSend();
  };
  const onPickTarget = (id: string) => doSend(undefined, id);
  const cancelDecision = () => {
    setColorOpen(false);
    setPicking(false);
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
  // after a draw a play starts with the drawn card (the others can only join it)
  const opens = (card: TCard): boolean => (drawn ? card.id === drawnId : startable(card));
  const onTapCard = (card: TCard) => {
    if (!acting || picking) return;
    if (selected.includes(card.id)) {
      // the others only joined the drawn card: dropping it drops them too
      setSelected(card.id === drawnId ? [] : selected.filter((id) => id !== card.id));
      return;
    }
    if (first && compatible(card, first)) {
      setSelected([...selected, card.id]);
      return;
    }
    if (opens(card)) {
      // another number / kind starts a new set
      setSelected([card.id]);
      return;
    }
    // a card that stays low says why when tapped
    notify(whyNot());
  };
  // raised in the hand: what can go down now — once a set is started, the set
  // and what can still join it (another card starts a new set when tapped)
  const raised = (card: TCard): boolean =>
    acting && (selected.includes(card.id) || (first ? compatible(card, first) : opens(card)));
  const canPlay = acting && selected.length > 0 && !picking;

  /* ---------- status ---------- */
  const turnName = pub.currentTurnPlayerId ? nameOf(pub.currentTurnPlayerId) : "—";
  let status: FrameStatus;
  if (phase === "roundEnd") {
    status = {
      title: t("allout.result.title"),
      // a stalled round (nobody could play, nothing to draw) says so
      detail: pub.roundEndReason === "stall" ? t("allout.result.stall") : null,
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
  } else if (colorPick) {
    status = { title: t("allout.s.pickColor") };
  } else if (phase === "play" && pub.colorPendingPlayerId) {
    status = { title: fmt(t("allout.s.colorOf"), { name: nameOf(pub.colorPendingPlayerId) }) };
  } else if (onlyMove === "take") {
    status = { title: fmt(t("allout.s.noAnswer"), { n: pending }) };
  } else if (onlyMove === "draw") {
    status = { title: t("allout.s.noPlay") };
  } else if (myTurn && drawn) {
    status = { title: t("allout.s.drawn") };
  } else if (myTurn && underAttack) {
    status = { title: fmt(t("allout.s.attack"), { n: pending }) };
  } else if (myTurn) {
    status = { title: fmt(t("allout.s.turn"), { need }) };
  } else {
    status = { title: fmt(t("allout.s.turnOf"), { name: turnName }) };
  }
  // in play the table says it all: whose turn is the lit seat, what can go down
  // is raised, the clock sits by the pile — the line is for screen readers only
  // (picking a target keeps it: it carries the [취소])
  if (phase === "play" && !picking) status = { ...status, quiet: true };
  const turnUntil = phase === "play" && pub.turnDeadline ? pub.turnDeadline + skew : null;

  /* ---------- dock ---------- */
  let dock: ReactNode = null;
  if (!seated) dock = null;
  else if (phase === "roundEnd") {
    dock = (
      <ActionDock>
        <Button kind="primary" size="lg" className="ao-next" loading={busy} onClick={() => act(ALLOUT_ACTIONS.nextRound)}>
          {isFinal ? t("allout.result.finish") : t("allout.roundEnd.next")}
        </Button>
      </ActionDock>
    );
  } else if (phase === "play" && colorPick && !covered) {
    // naming the colour after an Exchange: the new hand stays in view above
    dock = (
      <ActionDock>
        {ALLOUT_COLORS.map((color) => (
          <button
            key={color}
            type="button"
            className={`ao-colorbtn ao-color--${color}`}
            data-color={color}
            disabled={busy}
            onClick={() => act(ALLOUT_ACTIONS.color, { color })}
          >
            <ColorShape color={color} />
            <span>{t(`allout.color.${color}`)}</span>
          </button>
        ))}
      </ActionDock>
    );
  } else if (phase === "play" && acting && !covered) {
    dock = (
      <ActionDock>
        {/* the one move left becomes the primary button; 내기 stays, locked */}
        {drawn ? (
          <Button size="lg" className="ao-pass" disabled={busy || picking} onClick={() => act(ALLOUT_ACTIONS.pass)}>
            {t("allout.play.pass")}
          </Button>
        ) : (
          <Button size="lg" kind={onlyMove ? "primary" : undefined} className="ao-draw" disabled={busy || picking} onClick={() => act(ALLOUT_ACTIONS.draw)}>
            {underAttack ? fmt(t("allout.play.take"), { n: pending }) : t("allout.play.draw")}
          </Button>
        )}
        <Button kind={onlyMove ? undefined : "primary"} size="lg" className="ao-play" disabled={!canPlay} loading={busy} onClick={submitPlay}>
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
          drawnId={drawnId}
          upOf={raised}
          interactive={acting && !picking}
          revealKey={`${turnSig}|${drawnId ?? ""}`}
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

  return (
    <>
      <GameFrame
        {...frame}
        round={{ current: pub.roundNumber, total: pub.totalRounds }}
        spectator={!seated}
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
        menu={vote.menu}
        endVote={vote.endVote}
        forfeit={{ available: phase !== "ended" }}
      >
        {phase === "play" ? (
          <div className={`ao-table${around ? " ao-table--around" : ""}${picking ? " is-picking" : ""}`} data-gf-main="" data-only={onlyMove ?? undefined} data-attack={pending} data-color={activeColor}>
            {around
              ? aroundSeats(order, seated ? currentPlayerId : null).map((pos) => {
                  const seat = seats.find((s) => s.id === pos.id);
                  if (!seat) return null;
                  const pickable = candidates.includes(seat.id);
                  // still holding cards: the count is a little card, not words
                  const gp = pubOf(seat.id);
                  const inPlay = gp && !gp.finished && !gp.bankrupt ? gp : null;
                  return (
                    <div
                      className="ao-seat"
                      key={seat.id}
                      style={{ "--ao-x": pos.x, "--ao-y": pos.y } as CSSProperties}
                    >
                      <StageSeat
                        seat={inPlay ? { ...seat, count: undefined } : seat}
                        shape="row"
                        size="sm"
                        onPress={picking && !seat.me ? () => onPickTarget(seat.id) : undefined}
                        disabled={picking && !pickable}
                        disabledReason={picking && !pickable ? reasonFor(seat) : undefined}
                      />
                      {inPlay ? <SeatCards count={inPlay.handCount} label={cardsLabel(inPlay.handCount)} /> : null}
                    </div>
                  );
                })
              : null}
            <Center around={around} fitKey={`${band}|${underAttack ? 1 : 0}`}>
              <StageFeed feed={feed} />
              <div className="ao-center__cards">
                {/* the pile looks like the thing you draw from, so on my turn it IS:
                    the same action (and the same lock) as the dock's 뽑기 */}
                {phase === "play" && acting && !covered && !drawn ? (
                  <button
                    type="button"
                    className="ao-deck ao-deck--btn"
                    disabled={busy || picking}
                    aria-label={`${underAttack ? fmt(t("allout.play.take"), { n: pending }) : t("allout.play.draw")} · ${fmt(t("allout.pile"), { n: pub.drawPileCount })}`}
                    onClick={() => act(ALLOUT_ACTIONS.draw)}
                  >
                    <DeckPile count={pub.drawPileCount} />
                  </button>
                ) : (
                  <div className="ao-deck" role="img" aria-label={fmt(t("allout.pile"), { n: pub.drawPileCount })}>
                    <DeckPile count={pub.drawPileCount} />
                  </div>
                )}
                {/* a colour-changing card takes the colour that was named */}
                {/* (not while an Exchange's colour is still being named) */}
                {topCard ? (
                  <span className="ao-topwrap">
                    <AlloutCardFace key={topCard.id} card={topCard} chosen={pub.colorPendingPlayerId ? undefined : pub.top?.color} size="table" className="ao-top" />
                    {/* the stacked attack: a big "+n" that pops on the pile each time it grows */}
                    {underAttack ? (
                      <span key={pending} className="ao-attack" role="img" aria-label={fmt(t("allout.attack"), { n: pending })}>
                        +{pending}
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </div>
              <div className="ao-chips">
                <span
                  className="ao-dirchip"
                  role="img"
                  aria-label={t(pub.direction === 1 ? "allout.dir.cw" : "allout.dir.ccw")}
                  title={t(pub.direction === 1 ? "allout.dir.cw" : "allout.dir.ccw")}
                >
                  <DirectionIcon clockwise={pub.direction === 1} />
                </span>
                {turnUntil ? <Timer until={turnUntil} /> : null}
              </div>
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
              onClick={() => doSend(color)}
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

/** The draw pile: a thick stack of backs (thinner as it runs down) with the
    count above it in grey. */
const DeckPile = ({ count }: { count: number }) => {
  const layers = Math.max(1, Math.min(5, Math.ceil(count / 8)));
  return (
    <>
      <span className="ao-deck__n" aria-hidden="true">
        {count}
      </span>
      <span className="ao-pile" data-layers={layers} style={{ "--ao-layers": layers - 1 } as CSSProperties}>
        {Array.from({ length: layers }, (_, i) => (
          <span key={i} className="ao-pile__slot" style={{ "--ao-i": layers - 1 - i } as CSSProperties}>
            <CardBack className="ao-card ao-card--table ao-pile__card" />
          </span>
        ))}
      </span>
    </>
  );
};

/** A seat's hand count around the table: a little card with the number on it
    (the word is for screen readers). */
const SeatCards = ({ count, label }: { count: number; label: string }) => (
  <span className="ao-seatcards" role="img" aria-label={label}>
    <span aria-hidden="true">{count}</span>
  </span>
);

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
   A carousel: cards overlap just enough to fit and never show less than 44px
   each; past that the row swipes sideways. What can go down now is raised, and
   a raised card is never covered by the next one. */
const GAP = 6;
/** a little past the cards' slide (--motion-duration-fast) */
const SETTLE_MS = 200;
const AlloutHand = ({
  cards,
  selected,
  drawnId,
  upOf,
  interactive,
  revealKey,
  onTap,
}: {
  cards: TCard[];
  selected: string[];
  drawnId: string | null;
  upOf: (card: TCard) => boolean;
  interactive: boolean;
  /** changes when a new decision starts: the first raised card scrolls into view */
  revealKey: string;
  onTap: (card: TCard) => void;
}) => {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ width: 0, card: 52 });

  useLayoutEffect(() => {
    if (!el) return;
    let raf = 0;
    const measure = () => {
      const card = el.querySelector<HTMLElement>(".ao-card")?.offsetWidth ?? 52;
      setBox((prev) => (prev.width === el.clientWidth && prev.card === card ? prev : { width: el.clientWidth, card }));
    };
    measure();
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [el, cards.length]);

  const up = cards.map((card) => interactive && upOf(card));
  // a raised card keeps its full width: the card after it does not overlap it
  const fullWidth = up.slice(0, -1).filter(Boolean).length;
  // a fanned card shows its left strip only: keep that strip wide enough for a
  // two-character value ("12", "+2") on the 76px tablet / wide card too
  const step =
    box.width > 0
      ? handStep(box.width - 4 - fullWidth * (box.card + GAP), box.card, cards.length - fullWidth, Math.max(44, Math.round(box.card * 0.7)), GAP)
      : box.card + GAP;
  const fanned = step < box.card;

  // a new decision (my turn, a drawn card): bring the first raised card into view,
  // once the cards have settled (they slide while the raised set changes) and
  // the row has been measured
  const firstUp = cards.find((_, i) => up[i])?.id ?? null;
  const reveal = useLatest({ el, firstUp, drawnId });
  const measured = box.width > 0;
  useEffect(() => {
    if (!measured) return;
    const timer = window.setTimeout(() => {
      const { el, firstUp, drawnId } = reveal.current;
      const id = drawnId ?? firstUp;
      if (!el || !id) return;
      const node = el.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`);
      if (!node) return;
      const left = node.offsetLeft - el.offsetLeft;
      if (left < el.scrollLeft || left + node.offsetWidth > el.scrollLeft + el.clientWidth) {
        el.scrollTo({ left: Math.max(0, left - GAP), behavior: "smooth" });
      }
    }, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [revealKey, measured, reveal]);

  return (
    <div
      ref={setEl}
      className={`ao-hand${fanned ? " is-fan" : ""}`}
      data-cards={cards.length}
      data-step={Math.round(step)}
      style={{ "--ao-step": `${step - box.card}px`, "--ao-gap": `${GAP}px` } as CSSProperties}
    >
      {cards.map((card, i) => (
        <AlloutCardFace
          key={card.id}
          card={card}
          selected={selected.includes(card.id)}
          up={up[i]}
          drawn={card.id === drawnId}
          onClick={interactive ? () => onTap(card) : undefined}
        />
      ))}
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
  const lang = useLangStore((s) => s.lang);
  const totalOf = (id: string): number => pub.players.find((p) => p.playerId === id)?.cumulativeScore ?? 0;
  const overallOf = (id: string): number => 1 + pub.players.filter((p) => p.cumulativeScore < totalOf(id)).length;
  // a stalled round ranks by hand count, so seats can share a place
  const rankOf = (id: string, i: number): number => pub.players.find((p) => p.playerId === id)?.rank ?? i + 1;
  const marks = resultMarks(ranking.map((id, i) => ({ playerId: id, rank: rankOf(id, i) })));
  const rows: ResultRowData[] = ranking.map((id, i) => {
    return {
      ...rowFace(roomState, id, meId),
      rank: rankOf(id, i),
      first: marks.first.has(id),
      last: marks.last.has(id),
      // where the summed places stand now (lower sum = higher, ties share)
      value: <span className="hk-score">{fmt(t("allout.result.total"), { rank: rankLabel(lang, overallOf(id)) })}</span>,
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
