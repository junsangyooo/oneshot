import { isActingHost } from "../../room/members";
import { useEffect, useRef, useState } from "react";
import type { DiceMode, DicePlayerPublic, DicePublicState, DiceRoll } from "@oneshot/shared";
import {
  DICE_ACTIONS,
  DICE_MODES,
  DICE_MODE_DEFAULT,
  DICE_ROUNDS_DEFAULT,
  DICE_ROUNDS_MAX,
  DICE_ROUNDS_MIN,
  diceValue,
} from "@oneshot/shared";
import { fmt, useT } from "../../i18n";
import { Avatar, Button, Chip, Icon, Segmented, Stepper } from "../../ui/kit";
import {
  ActionDock,
  FitBox,
  GameFrame,
  RoundResult,
  SetupRow,
  SetupStage,
  markEnds,
  useFrame,
  useRevealHold,
} from "../frame";
import type { FrameStatus, ResultRowData, SizeBand } from "../frame";
import { isIntIn, isOneOf, useSetupMemory } from "../frame/useSetupMemory";
import { useActionLock, useSendGameAction } from "../frame/useGameAction";
import { useEndVote } from "../frame/useEndVote";
import type { GameScreenProps } from "../registry";

const REDUCED_MOTION =
  typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

/* dice choreography (ms): die A lands, die B lands, the sum appears, and the
   reveal hold ends (ranks / round result may show) */
const DIE_A_MS = 900;
const DIE_B_MS = 1400;
const LAND_MS = 2100;
const SETTLE_MS = 2450;
/* a round result anyone can advance stays up at least this long */
const RESULT_MIN_MS = 3000;

/* pip layout per face value on a 3×3 grid (cells 1..9, row-major) */
const PIP_CELLS: Record<number, number[]> = {
  1: [5],
  2: [3, 7],
  3: [3, 5, 7],
  4: [1, 3, 7, 9],
  5: [1, 3, 5, 7, 9],
  6: [1, 3, 4, 6, 7, 9],
};

/** the sign between the two dice: d1 + d2 or d1 × d2 */
const opOf = (mode: DiceMode): string => (mode === "product" ? "×" : "+");
/** a game state from before the mode existed counts as "sum" */
const modeOf = (pub: DicePublicState): DiceMode => (pub.mode === "product" ? "product" : "sum");
/** what a throw scores (the server sends it; older states only had the sum) */
const valueOf = (pub: DicePublicState, roll: DiceRoll): number =>
  typeof roll.value === "number" ? roll.value : diceValue(modeOf(pub), roll.d1, roll.d2);

/* One flat die. value=null → the empty "?" face; rolling → tumbling through
   random faces until the real value is shown. */
const Die = ({ value, rolling = false }: { value: number | null; rolling?: boolean }) => {
  const [face, setFace] = useState(1);
  useEffect(() => {
    if (!rolling || REDUCED_MOTION) return;
    const timer = setInterval(() => setFace(1 + Math.floor(Math.random() * 6)), 110);
    return () => clearInterval(timer);
  }, [rolling]);
  const shown = rolling ? face : value;
  return (
    <span className={`dc-die${rolling ? " is-rolling" : ""}${shown == null ? " is-empty" : ""}`} aria-hidden="true">
      {shown == null ? (
        <span className="dc-die__q">?</span>
      ) : (
        PIP_CELLS[shown]!.map((cell) => (
          <span
            key={cell}
            className="dc-die__pip"
            style={{ gridArea: `${Math.ceil(cell / 3)} / ${((cell - 1) % 3) + 1}` }}
          />
        ))
      )}
    </span>
  );
};

/* reveal stage of one player's throw: 0 nothing landed · 1 die A · 2 die B ·
   3 sum shown. A roll that is already there on mount (reconnect, late join)
   starts settled so nothing replays. */
const useRollStage = (hasRoll: boolean): number => {
  const [stage, setStage] = useState(hasRoll ? 3 : 0);
  const hadRoll = useRef(hasRoll);
  useEffect(() => {
    if (!hasRoll) {
      hadRoll.current = false;
      setStage(0);
      return;
    }
    if (hadRoll.current) return;
    hadRoll.current = true;
    if (REDUCED_MOTION) {
      setStage(3);
      return;
    }
    const t1 = setTimeout(() => setStage(1), DIE_A_MS);
    const t2 = setTimeout(() => setStage(2), DIE_B_MS);
    const t3 = setTimeout(() => setStage(3), LAND_MS);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, [hasRoll]);
  return stage;
};

type CellSize = "big" | "regular" | "mini" | "micro";

/* One player's cell in the result grid. */
const DiceCell = ({
  roll,
  op,
  value,
  size,
  isMe,
  name,
  avatarKey,
  offline,
  host = false,
  tempHost = false,
  onPress,
}: {
  roll: DiceRoll | null;
  /** "+" or "×": how the two dice make the value */
  op: string;
  /** what the throw scores in this game's mode */
  value: number | null;
  size: CellSize;
  isMe: boolean;
  name: string;
  avatarKey: string | undefined;
  offline: boolean;
  /** the room's host: the same flag the frame's seats carry */
  host?: boolean;
  /** standing in for a disconnected host: flag + '임시' */
  tempHost?: boolean;
  /** the host's seat menu (kick / nudge / skip) for this player */
  onPress?: () => void;
}) => {
  const t = useT();
  const stage = useRollStage(roll != null);
  const rolling = roll != null && stage < 3;
  const done = roll != null && stage >= 3;
  const waiting = roll == null;
  const className = [
    "dc-cell",
    `dc-cell--${size}`,
    isMe ? "is-me" : "",
    waiting ? "is-must" : "",
    rolling ? "is-rolling" : "",
    done ? "is-done" : "",
    offline ? "is-off" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const mark = done ? (
    <span className="dc-cell__mark dc-cell__mark--done">
      <Icon name="check" />
    </span>
  ) : offline ? (
    <span className="dc-cell__mark dc-cell__mark--off" title={t("frame.seat.offline")}>
      <Icon name="offline" />
    </span>
  ) : rolling ? null : isMe && size === "big" ? (
    <Chip kind="warning" icon="clock" className="dc-cell__must">
      {t("dice.cell.must")}
    </Chip>
  ) : (
    <span className="dc-cell__mark dc-cell__mark--must" title={t("frame.seat.must")}>
      <Icon name="clock" />
    </span>
  );

  const head = (
    <div className="dc-cell__head">
      <Avatar avatarKey={avatarKey} size="sm" />
      {isMe ? <Chip kind="me">{t("seat.me")}</Chip> : null}
      <span className="dc-cell__name">{name}</span>
      {host || tempHost ? (
        <span className="dc-cell__host" title={t(tempHost && !host ? "role.temp" : "role.host")}>
          <Icon name="flag" />
          {tempHost && !host ? <span className="dc-cell__temp">{t("frame.seat.temp")}</span> : null}
        </span>
      ) : null}
    </div>
  );
  // the whole cell opens the host's seat menu; a real button laid over it
  const press = onPress ? (
    <button type="button" className="dc-cell__press" aria-label={name} onClick={onPress} />
  ) : null;

  if (size === "mini" || size === "micro") {
    return (
      <div className={className}>
        {head}
        <div className="dc-cell__line">
          {done ? (
            <>
              <b className="dc-cell__sum">{value}</b>
              {size === "mini" ? (
                <span className="dc-cell__parts">
                  {roll.d1}
                  {op}
                  {roll.d2}
                </span>
              ) : null}
            </>
          ) : rolling ? (
            <Die value={null} rolling />
          ) : size === "mini" ? (
            <span className="dc-cell__todo">{t("frame.seat.must")}</span>
          ) : null}
        </div>
        {mark}
        {roll?.auto && done ? <span className="dc-auto dc-cell__auto">{t("dice.cell.autoTag")}</span> : null}
        {press}
      </div>
    );
  }

  return (
    <div className={className}>
      <div className="dc-cell__top">
        {head}
        {rolling ? <span className="dc-cell__rolling">{t("dice.cell.rolling")}</span> : mark}
      </div>
      <div className="dc-cell__dice">
        <Die value={stage >= 1 ? (roll?.d1 ?? null) : null} rolling={roll != null && stage < 1} />
        <span className="dc-cell__op" aria-hidden="true">
          {op}
        </span>
        <Die value={stage >= 2 ? (roll?.d2 ?? null) : null} rolling={roll != null && stage < 2} />
        <span className="dc-cell__eq">
          {isMe || size === "big" ? <span className="dc-cell__eqsign">=</span> : null}
          <b className="dc-cell__sum">{done ? value : rolling ? "?" : "–"}</b>
        </span>
      </div>
      {roll?.auto && done ? (
        <span className="dc-auto dc-cell__note">{t("dice.cell.auto")}</span>
      ) : offline && waiting ? (
        <span className="dc-cell__note">{t("dice.cell.autoPending")}</span>
      ) : null}
      {press}
    </div>
  );
};

/* grid density: how big the other players' cells are, and how many columns */
const gridShape = (band: SizeBand, count: number): { size: CellSize; cols: number; meOnTop: boolean } => {
  if (count <= 1) return { size: "big", cols: 1, meOnTop: true };
  if (band === "phone") {
    if (count <= 6) return { size: "regular", cols: 2, meOnTop: true };
    // up to 10 the stage has rows to spare: two columns keep 4-character names whole
    if (count <= 10) return { size: "mini", cols: 2, meOnTop: true };
    if (count <= 16) return { size: "mini", cols: 3, meOnTop: true };
    return { size: "micro", cols: 5, meOnTop: true };
  }
  if (band === "landscape") {
    // two columns, not three: at three a cell had ~120px and cut even a
    // two-syllable name behind the avatar, the 나 chip and the state mark
    if (count <= 6) return { size: "regular", cols: 2, meOnTop: false };
    if (count <= 12) return { size: "mini", cols: 3, meOnTop: false };
    if (count <= 16) return { size: "mini", cols: 4, meOnTop: false };
    return { size: "micro", cols: 8, meOnTop: false };
  }
  if (count <= 6) return { size: "big", cols: Math.min(3, Math.max(1, count)), meOnTop: false };
  if (count <= 30) return { size: "regular", cols: band === "wide" ? 6 : 4, meOnTop: false };
  return { size: "mini", cols: band === "wide" ? 8 : 5, meOnTop: false };
};

const DiceGrid = ({
  pub,
  currentPlayerId,
  players,
  nameOf,
  hostId,
  tempHostId,
}: {
  pub: DicePublicState;
  currentPlayerId: string | null;
  players: GameScreenProps["roomState"]["players"];
  nameOf: (id: string) => string;
  hostId: string | null;
  tempHostId: string | null;
}) => {
  const { band, openSeatMenu } = useFrame();
  const count = pub.players.length;
  const shape = gridShape(band, count);
  // my cell is always first
  const ordered = [...pub.players].sort(
    (a, b) => Number(b.playerId === currentPlayerId) - Number(a.playerId === currentPlayerId),
  );
  const mine = shape.meOnTop ? ordered.find((p) => p.playerId === currentPlayerId) : undefined;
  const rest = mine ? ordered.filter((p) => p !== mine) : ordered;
  const cell = (p: DicePlayerPublic, size: CellSize) => (
    <DiceCell
      key={p.playerId}
      roll={p.roll}
      op={opOf(modeOf(pub))}
      value={p.roll ? valueOf(pub, p.roll) : null}
      size={size}
      isMe={p.playerId === currentPlayerId}
      name={nameOf(p.playerId)}
      avatarKey={players[p.playerId]?.avatarKey}
      offline={players[p.playerId]?.connectionStatus !== "online"}
      host={hostId === p.playerId}
      tempHost={tempHostId === p.playerId}
      onPress={openSeatMenu && p.playerId !== currentPlayerId ? () => openSeatMenu(p.playerId) : undefined}
    />
  );
  return (
    <FitBox fitKey={`${band}-${count}-${shape.size}`} className={`dc-fit${count === 1 ? " dc-fit--solo" : ""}`}>
      <div className="dc-board" data-size={shape.size} data-count={count}>
        {mine ? <div className="dc-mine">{cell(mine, "big")}</div> : null}
        {rest.length > 0 ? (
          <div className="dc-grid" style={{ gridTemplateColumns: `repeat(${shape.cols}, minmax(0, 1fr))` }}>
            {rest.map((p) => cell(p, shape.size))}
          </div>
        ) : null}
      </div>
    </FitBox>
  );
};

export const DiceGameScreen = ({ roomState, privateState, currentPlayerId }: GameScreenProps) => {
  void privateState; // dice has no secrets
  const t = useT();
  const sendGameAction = useSendGameAction();

  // setup controls (host)
  const [rounds, setRounds] = useSetupMemory<number>("dice.rounds", DICE_ROUNDS_DEFAULT, isIntIn(DICE_ROUNDS_MIN, DICE_ROUNDS_MAX));
  const [mode, setMode] = useSetupMemory<DiceMode>("dice.mode", DICE_MODE_DEFAULT, isOneOf(DICE_MODES));
  // the in-flight lock on [굴리기] / [시작]: released when the server answers it
  // (ack, refusal, STALE) or goes quiet (lost on a dropped link)
  const { busy: rollPending, run } = useActionLock();

  const pub = roomState.activeGame?.publicState as DicePublicState | undefined;
  const isHost = isActingHost(roomState, currentPlayerId);
  const me = pub?.players.find((p) => p.playerId === currentPlayerId) ?? null;
  const iRolled = me?.roll != null;

  const sendAction = (type: string, payload?: unknown) => sendGameAction(type, payload, { gated: true });

  /* Reveal hold: ranks / the round result only appear once every die that
     started tumbling on this screen has landed. Armed DURING render (not in an
     effect): the broadcast that carries the final roll also flips the phase to
     roundEnd, so an effect-armed gate would let the result paint for one frame
     first. Rolls already present at mount (reconnect / late join) do not arm it. */
  const [settleAt, setSettleAt] = useState(0);
  const [mySettleAt, setMySettleAt] = useState(0);
  const prevHad = useRef<Record<string, boolean> | null>(null);
  if (pub) {
    const first = prevHad.current == null;
    const seen = (prevHad.current ??= {});
    let latest = 0;
    let mine = 0;
    for (const p of pub.players) {
      const had = seen[p.playerId] ?? false;
      const has = p.roll != null;
      if (has && !had && !first && !REDUCED_MOTION) {
        latest = Date.now() + SETTLE_MS;
        if (p.playerId === currentPlayerId) mine = Date.now() + LAND_MS;
      }
      seen[p.playerId] = has;
    }
    // render-phase state adjustment (guarded, so it cannot loop)
    if (latest > settleAt) setSettleAt(latest);
    if (mine > mySettleAt) setMySettleAt(mine);
  }
  const boardSettled = useRevealHold(settleAt);
  const mySettled = useRevealHold(mySettleAt);

  const showResult = pub?.phase === "roundEnd" && boardSettled;
  // a result anyone can advance stays readable for a moment before "next" unlocks
  const [resultAt, setResultAt] = useState<{ round: number; at: number } | null>(null);
  if (showResult && pub && resultAt?.round !== pub.roundNumber) {
    setResultAt({ round: pub.roundNumber, at: Date.now() + (settleAt > 0 ? RESULT_MIN_MS : 0) });
  }
  const nextReady = useRevealHold(showResult ? (resultAt?.at ?? 0) : 0);

  const vote = useEndVote({
    vote: pub?.endVote,
    cooldownUntil: pub?.endVoteCooldownUntil,
    seated: !!me,
    open: pub?.phase === "rolling" || pub?.phase === "roundEnd",
    lockedReason: pub && pub.roundNumber < 2 ? t("dice.vote.lockedRound") : null,
    proposeType: DICE_ACTIONS.proposeEnd,
    voteType: DICE_ACTIONS.voteEnd,
    currentPlayerId,
  });

  const frame = { gameId: "dice" as const, roomState, currentPlayerId, className: "scr--dice" };

  if (!pub) {
    return <GameFrame {...frame} status={{ title: t("frame.loading") }} players={{ display: "stage" }} loading />;
  }

  const nameOf = (id: string): string => roomState.players[id]?.nickname ?? "—";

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
                className="dc-start"
                loading={rollPending}
                onClick={() => run(DICE_ACTIONS.configure, { totalRounds: rounds, mode }, { gated: true })}
              >
                {t("frame.setup.start")}
              </Button>
            </ActionDock>
          ) : null
        }
      >
        <SetupStage
          gameId="dice"
          isHost={isHost}
          summary={[{ icon: "users", label: fmt(t("frame.setup.players"), { n: pub.players.length }) }]}
        >
          <SetupRow label={t("dice.setup.mode")}>
            <Segmented<DiceMode>
              label={t("dice.setup.mode")}
              options={DICE_MODES.map((m) => ({ value: m, label: `${t(`dice.mode.${m}`)} ${m === "product" ? "×" : "+"}` }))}
              value={mode}
              onChange={setMode}
            />
          </SetupRow>
          <SetupRow label={t("dice.setup.rounds")} hint={`${DICE_ROUNDS_MIN}~${DICE_ROUNDS_MAX}`}>
            <Stepper
              label={t("dice.setup.rounds")}
              value={rounds}
              min={DICE_ROUNDS_MIN}
              max={DICE_ROUNDS_MAX}
              onChange={setRounds}
              decreaseLabel={t("stepper.decrease")}
              increaseLabel={t("stepper.increase")}
            />
          </SetupRow>
        </SetupStage>
      </GameFrame>
    );
  }

  /* ---------- play ---------- */
  const isFinal = pub.roundNumber >= pub.totalRounds;
  const inRound = pub.phase === "rolling" || pub.phase === "roundEnd";
  const total = pub.players.length;
  const rolledCount = pub.players.filter((p) => p.roll != null).length;
  const left = pub.waitingOn.filter((id) => id !== currentPlayerId).length;
  const myRolling = iRolled && !mySettled;

  const mode$ = modeOf(pub);
  const status: FrameStatus = showResult
    ? { title: fmt(t("dice.roundEnd.title"), { n: pub.roundNumber }), detail: t(`dice.roundEnd.sub.${mode$}`) }
    : pub.phase === "ended"
      ? { title: t("dice.ended") }
      : {
          title: myRolling
            ? t("dice.status.rollingMine")
            : me && !iRolled && pub.phase === "rolling"
              ? t("dice.status.toRoll")
              : pub.phase === "roundEnd" || (rolledCount >= total && left === 0)
                ? t("dice.status.rolledAll")
                : me?.roll
                  ? fmt(t("dice.status.rolled"), { sum: valueOf(pub, me.roll), n: left })
                  : fmt(t("dice.status.watch"), { n: left }),
          progress: fmt(t("dice.progress"), { n: rolledCount, N: total }),
        };

  const dock = showResult ? (
    me ? (
      <ActionDock>
        <Button
          kind="primary"
          size="lg"
          className="dc-next"
          disabled={!nextReady}
          onClick={() => sendAction(DICE_ACTIONS.nextRound)}
        >
          {isFinal ? t("dice.roundEnd.finish") : t("dice.roundEnd.next")}
        </Button>
      </ActionDock>
    ) : null
  ) : pub.phase === "rolling" && me && (!iRolled || myRolling) ? (
    <ActionDock>
      <Button
        kind="primary"
        size="lg"
        className="dc-roll"
        loading={rollPending || myRolling}
        onClick={() => run(DICE_ACTIONS.roll, undefined, { gated: true })}
      >
        {myRolling ? t("dice.cell.rolling") : t("dice.roll.cta")}
      </Button>
    </ActionDock>
  ) : null;

  return (
    <GameFrame
      {...frame}
      // 합 / 곱: the one rule that changes how every value on screen reads
      subtitle={t(`dice.mode.${mode$}`)}
      round={inRound ? { current: pub.roundNumber, total: pub.totalRounds } : null}
      status={status}
      players={{ display: "stage" }}
      dock={dock}
      menu={vote.menu}
      endVote={vote.endVote}
      forfeit={{ available: inRound }}
    >
      {showResult ? (
        <DiceRoundResult pub={pub} currentPlayerId={currentPlayerId} roomState={roomState} nameOf={nameOf} />
      ) : inRound ? (
        <DiceGrid
          pub={pub}
          currentPlayerId={currentPlayerId}
          players={roomState.players}
          nameOf={nameOf}
          hostId={roomState.hostPlayerId ?? null}
          tempHostId={roomState.temporaryHostPlayerId ?? null}
        />
      ) : null}
    </GameFrame>
  );
};

/* Round result: this round's ranking by the mode's value (ties share a rank), the running
   total when the game has several rounds, and why tied players are tied. */
const DiceRoundResult = ({
  pub,
  currentPlayerId,
  roomState,
  nameOf,
}: {
  pub: DicePublicState;
  currentPlayerId: string | null;
  roomState: GameScreenProps["roomState"];
  nameOf: (id: string) => string;
}) => {
  const t = useT();
  const { band } = useFrame();
  const roomy = band === "tablet" || band === "wide";
  const mode = modeOf(pub);
  const op = opOf(mode);
  const ranked = markEnds(
    pub.players.map((p, seat) => ({ player: p, rank: p.roundRank ?? pub.players.length, seat })),
  ).sort((a, b) => a.rank - b.rank || a.seat - b.seat);
  const rows: ResultRowData[] = ranked.map(({ player: p, rank, first, last }) => ({
    id: p.playerId,
    rank,
    nickname: nameOf(p.playerId),
    avatarKey: roomState.players[p.playerId]?.avatarKey,
    me: p.playerId === currentPlayerId,
    first,
    last,
    offline: roomState.players[p.playerId]?.connectionStatus !== "online",
    tag: p.roll?.auto ? t("dice.cell.autoTag") : null,
    value: p.roll ? (roomy ? `${p.roll.d1}${op}${p.roll.d2} = ${valueOf(pub, p.roll)}` : valueOf(pub, p.roll)) : "–",
    sub: pub.totalRounds > 1 ? fmt(t("dice.roundEnd.total"), { n: p.cumulativeScore }) : null,
  }));

  // the first group that shares a rank: show the dice behind the tie
  const tie = ranked.find((row) => ranked.filter((other) => other.rank === row.rank).length > 1);
  const tied = tie ? ranked.filter((row) => row.rank === tie.rank) : [];
  const note =
    tie && tie.player.roll ? (
      <div className="dc-tie">
        <span className="dc-tie__title">
          {fmt(t("dice.tie"), { n: tie.rank, mode: t(`dice.mode.${mode}`), v: valueOf(pub, tie.player.roll) })}
        </span>
        {tied.length <= 3 && rows.length <= 8
          ? tied.map(({ player: p }) =>
              p.roll ? (
                <span key={p.playerId} className="dc-tie__row">
                  <Avatar avatarKey={roomState.players[p.playerId]?.avatarKey} size="sm" />
                  <span className="dc-tie__name">{nameOf(p.playerId)}</span>
                  <Die value={p.roll.d1} />
                  <span>{op}</span>
                  <Die value={p.roll.d2} />
                  <b>= {valueOf(pub, p.roll)}</b>
                </span>
              ) : null,
            )
          : null}
      </div>
    ) : null;
  return (
    <FitBox fitKey={`${band}-${rows.length}-${note ? 1 : 0}`} className="dc-fit">
      <RoundResult rows={rows} note={note} />
    </FitBox>
  );
};
