import { Fragment, useEffect, useRef, useState } from "react";
import type { StopwatchClock, StopwatchMode, StopwatchPlayerPublic, StopwatchPublicState } from "@oneshot/shared";
import {
  STOPWATCH_ACTIONS,
  STOPWATCH_CLOCKS,
  STOPWATCH_HIDE_AFTER_MS,
  STOPWATCH_MODES,
  STOPWATCH_TARGETS_S,
  STOPWATCH_TARGET_DEFAULT_S,
  defaultStopwatchSettings,
  formatStopwatch,
  stopwatchDigit,
} from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, useT } from "../../i18n";
import { isActingHost } from "../../room/members";
import { Button, Chip, Segmented } from "../../ui/kit";
import { useCountdown } from "../../ui/useCountdown";
import {
  ActionDock,
  ChoiceCard,
  ChoiceGroup,
  FitBox,
  GameFrame,
  RoundResult,
  SetupRow,
  SetupStage,
  isOneOf,
  markEnds,
  seatsFromRoom,
  useFrame,
  useSetupMemory,
} from "../frame";
import type { FrameMenuItem, FrameStatus, ResultRowData } from "../frame";
import { useLockRelease } from "../frame/useLockRelease";
import type { GameScreenProps } from "../registry";

type T = (key: string) => string;

/** "10" · "10.123" — what a finished player scored (short: it ends a row) */
export const stopwatchValue = (t: T, pub: StopwatchPublicState, p: StopwatchPlayerPublic): string => {
  if (p.skipped) return t("stopwatch.skipped");
  if (!p.done || p.score === null) return "–";
  if (pub.mode === "target") return formatStopwatch(p.runs[0] ?? 0);
  return String(p.score);
};

/** "7 + 3" · "7 × 0" — how the digits made the score */
export const stopwatchFormula = (pub: StopwatchPublicState, p: StopwatchPlayerPublic): string => {
  const [a, b] = p.runs.map(stopwatchDigit);
  return `${a} ${pub.mode === "sum" ? "+" : "×"} ${b}`;
};

/** target mode: "+0.123" over / "−0.045" under */
export const stopwatchOffset = (pub: StopwatchPublicState, p: StopwatchPlayerPublic): string => {
  const run = p.runs[0] ?? 0;
  const diff = run - pub.targetMs;
  return `${diff >= 0 ? "+" : "−"}${formatStopwatch(Math.abs(diff))}`;
};

/** the clock text with its last (millisecond) digit set apart */
const ClockText = ({ ms }: { ms: number }) => {
  const text = formatStopwatch(ms);
  return (
    <>
      {text.slice(0, -1)}
      <b className="sw-last">{text.slice(-1)}</b>
    </>
  );
};

const nowMs = () => performance.now();

export const StopwatchGameScreen = ({ roomState, currentPlayerId }: GameScreenProps) => {
  const t = useT();
  const send = useRoomStore((s) => s.send);
  const pub = roomState.activeGame?.publicState as StopwatchPublicState | undefined;
  const isHost = isActingHost(roomState, currentPlayerId);
  const voteCooldown = useCountdown(pub?.endVoteCooldownUntil ?? null);
  const errorSeq = useRoomStore((s) => s.errorSeq);

  // setup (host), remembered for [한 판 더]
  const [mode, setMode] = useSetupMemory<StopwatchMode>("stopwatch.mode", defaultStopwatchSettings.mode, isOneOf(STOPWATCH_MODES));
  const [targetS, setTargetS] = useSetupMemory<number>("stopwatch.target", STOPWATCH_TARGET_DEFAULT_S, isOneOf(STOPWATCH_TARGETS_S));
  const [clock, setClock] = useSetupMemory<StopwatchClock>("stopwatch.clock", defaultStopwatchSettings.clock, isOneOf(STOPWATCH_CLOCKS));
  const [configuring, setConfiguring] = useState(false);
  useEffect(() => setConfiguring(false), [pub?.phase, errorSeq]);
  useLockRelease(configuring, () => setConfiguring(false));

  const me = pub?.players.find((p) => p.playerId === currentPlayerId) ?? null;

  /* my run: measured here (performance.now), shown every frame; the server
     keeps it if it is close to its own measurement */
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const [lastLocal, setLastLocal] = useState<number | null>(null);
  const runsDone = me?.runs.length ?? 0;
  const serverRunning = me?.running ?? false;
  // just stopped: the server has not answered yet, but the run is over here
  const running = startedAt !== null || (serverRunning && lastLocal === null);
  useEffect(() => {
    if (startedAt === null) return;
    let frame = 0;
    const loop = () => {
      setNow(nowMs());
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [startedAt]);
  // a start the server refused (a late or doubled tap): forget the local clock
  const seenError = useRef(errorSeq);
  useEffect(() => {
    if (seenError.current === errorSeq) return;
    seenError.current = errorSeq;
    if (!serverRunning) setStartedAt(null);
  }, [errorSeq, serverRunning]);
  // once the server has my new run, the local copy gives way to it
  useEffect(() => setLastLocal(null), [runsDone]);

  const act = (type: string, payload?: unknown) =>
    send({ type: "game:action", action: { type, payload, clientActionId: crypto.randomUUID() } });

  const canPress = !!me && pub?.phase === "play" && !me.done;
  const press = () => {
    if (!canPress || !pub) return;
    if (startedAt !== null) {
      const elapsed = Math.round(nowMs() - startedAt);
      setLastLocal(elapsed);
      setStartedAt(null);
      act(STOPWATCH_ACTIONS.stop, { elapsedMs: elapsed });
    } else if (serverRunning) {
      // reloaded mid-run: the server's own time stands
      act(STOPWATCH_ACTIONS.stop, {});
    } else {
      const at = nowMs();
      setStartedAt(at);
      setNow(at);
      act(STOPWATCH_ACTIONS.start);
    }
  };
  const pressRef = useRef(press);
  pressRef.current = press;

  // Space starts and stops (a focused button handles its own keys)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.closest("button, input, textarea, select, [contenteditable]") || el.isContentEditable)) return;
      e.preventDefault();
      pressRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const frame = { gameId: "stopwatch" as const, roomState, currentPlayerId, className: "scr--stopwatch" };
  if (!pub || !Array.isArray(pub.players)) {
    return <GameFrame {...frame} status={{ title: t("frame.loading") }} loading />;
  }

  const modeLabel = (m: StopwatchMode) => t(`stopwatch.mode.${m}`);
  const secs = (n: number) => fmt(t("stopwatch.seconds"), { n });

  /* ---------- setup ---------- */
  if (pub.phase === "setup") {
    const summary = [{ icon: "users" as const, label: fmt(t("frame.setup.players"), { n: pub.players.length }) }];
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
                className="sw-begin"
                loading={configuring}
                onClick={() => {
                  setConfiguring(true);
                  act(STOPWATCH_ACTIONS.configure, { mode, targetS, clock });
                }}
              >
                {t("frame.setup.start")}
              </Button>
            </ActionDock>
          ) : null
        }
      >
        <SetupStage gameId="stopwatch" isHost={isHost} summary={summary}>
          <ChoiceGroup label={t("stopwatch.setup.mode")}>
            {STOPWATCH_MODES.map((m) => (
              <ChoiceCard
                key={m}
                title={modeLabel(m)}
                sub={t(`stopwatch.mode.${m}.sub`)}
                selected={mode === m}
                onSelect={() => setMode(m)}
              />
            ))}
          </ChoiceGroup>
          {mode === "target" ? (
            <div className="sw-setup-target">
              <SetupRow label={t("stopwatch.setup.target")}>
                <Segmented<string>
                  label={t("stopwatch.setup.target")}
                  options={STOPWATCH_TARGETS_S.map((n) => ({ value: String(n), label: secs(n) }))}
                  value={String(targetS)}
                  onChange={(v) => setTargetS(Number(v))}
                />
              </SetupRow>
              <SetupRow label={t("stopwatch.setup.clock")}>
                <Segmented<StopwatchClock>
                  label={t("stopwatch.setup.clock")}
                  options={STOPWATCH_CLOCKS.map((c) => ({ value: c, label: t(`stopwatch.clock.${c}`) }))}
                  value={clock}
                  onChange={setClock}
                />
              </SetupRow>
            </div>
          ) : null}
        </SetupStage>
      </GameFrame>
    );
  }

  /* ---------- play ---------- */
  const target = pub.mode === "target";
  const targetText = formatStopwatch(pub.targetMs).replace(/\.000$/, "");
  const left = pub.players.filter((p) => !p.done).length;
  const doneCount = pub.players.length - left;

  // what my clock shows right now
  const elapsed = startedAt !== null ? now - startedAt : null;
  const shownRun = lastLocal ?? (me && runsDone > 0 ? me.runs[runsDone - 1]! : null);
  const hidden =
    target &&
    elapsed !== null &&
    (pub.clock === "hidden" || (pub.clock === "hide3" && elapsed >= STOPWATCH_HIDE_AFTER_MS));

  let status: FrameStatus;
  if (!me) {
    status = { title: fmt(t("stopwatch.status.watching"), { n: left }), progress: fmt(t("stopwatch.progress"), { n: doneCount, N: pub.players.length }) };
  } else if (me.done) {
    status = {
      title: me.skipped
        ? t("stopwatch.skipped")
        : target
          ? fmt(t("stopwatch.status.off"), { t: formatStopwatch(me.score ?? 0) })
          : fmt(t("stopwatch.status.score"), { n: me.score ?? 0 }),
      detail: left > 0 ? fmt(t("stopwatch.status.waiting"), { n: left }) : undefined,
      progress: fmt(t("stopwatch.progress"), { n: doneCount, N: pub.players.length }),
    };
  } else {
    status = {
      title: running
        ? t("stopwatch.status.running")
        : target
          ? fmt(t("stopwatch.target"), { t: targetText })
          : fmt(t("stopwatch.status.run"), { n: runsDone + 1, N: pub.runsNeeded }),
      progress: fmt(t("stopwatch.progress"), { n: doneCount, N: pub.players.length }),
    };
  }

  const vote = pub.phase === "play" ? pub.endVote : null;
  const connectedIds = pub.players.map((p) => p.playerId).filter((id) => roomState.players[id]?.connectionStatus === "online");
  const menu: FrameMenuItem[] =
    me && pub.phase === "play"
      ? [
          {
            id: "endVote",
            label: t("frame.menu.endVote"),
            icon: "flag",
            disabled: vote !== null || voteCooldown > 0,
            sub: vote ? t("error.detail.voteOpen") : voteCooldown > 0 ? fmt(t("frame.vote.cooldown"), { s: voteCooldown }) : undefined,
            onSelect: () => act(STOPWATCH_ACTIONS.proposeEnd),
          },
        ]
      : [];

  const seatCount = (id: string): string => {
    const p = pub.players.find((x) => x.playerId === id);
    if (!p) return "";
    if (p.skipped) return t("stopwatch.skipped");
    if (p.done) return target ? stopwatchOffset(pub, p) : p.score === 0 && pub.mode === "product" ? `0 · ${t("stopwatch.bust")}` : String(p.score ?? "");
    if (p.running) return t("stopwatch.seat.running");
    if (!target && p.runs.length > 0) return fmt(t("stopwatch.seat.runs"), { n: p.runs.length, N: pub.runsNeeded });
    return t("stopwatch.seat.waiting");
  };

  const dock =
    canPress ? (
      <ActionDock>
        <Button
          kind="primary"
          size="lg"
          className={`sw-press${running ? " is-running" : ""}`}
          // pointerdown, not click: the moment of the press is the time
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            press();
          }}
          onClick={(e) => {
            // keyboard (Enter/Space on the focused button) arrives as a click with detail 0
            if (e.detail === 0) press();
          }}
        >
          {running ? t("stopwatch.stop") : t("stopwatch.start")}
        </Button>
      </ActionDock>
    ) : null;

  return (
    <GameFrame
      {...frame}
      subtitle={modeLabel(pub.mode)}
      status={status}
      menu={menu}
      dock={dock}
      endVote={
        vote
          ? {
              agree: connectedIds.filter((id) => vote.votes[id] === true).length,
              connected: connectedIds.length,
              needed: Math.floor(connectedIds.length / 2) + 1,
              voted: !!currentPlayerId && currentPlayerId in vote.votes,
              onVote: me ? (agree) => act(STOPWATCH_ACTIONS.voteEnd, { agree }) : undefined,
            }
          : null
      }
      players={{
        unordered: true,
        seats: seatsFromRoom(roomState, currentPlayerId, (p) => ({ count: seatCount(p.id) })),
      }}
    >
      <div className="sw-stage">
        {me ? (
          <div className={`sw-watch${running ? " is-running" : ""}${me.done ? " is-done" : ""}`}>
            {target ? <Chip icon="clock" className="sw-target">{fmt(t("stopwatch.target"), { t: targetText })}</Chip> : null}
            <div className="sw-clock" aria-live={running ? "off" : "polite"}>
              {elapsed !== null ? (
                hidden ? (
                  <span className="sw-hidden">?.???</span>
                ) : (
                  <ClockText ms={elapsed} />
                )
              ) : lastLocal !== null ? (
                <ClockText ms={lastLocal} />
              ) : serverRunning ? (
                <span className="sw-hidden">–.–––</span>
              ) : shownRun !== null ? (
                <ClockText ms={shownRun} />
              ) : (
                <ClockText ms={0} />
              )}
            </div>
            {target ? (
              me.done && !me.skipped ? <div className="sw-formula">{stopwatchOffset(pub, me)}</div> : null
            ) : (
              <MyRuns pub={pub} me={me} />
            )}
          </div>
        ) : null}
        <LiveBoard pub={pub} roomState={roomState} currentPlayerId={currentPlayerId} />
      </div>
    </GameFrame>
  );
};

/* sum / product: the two runs as slots, then the formula */
const MyRuns = ({ pub, me }: { pub: StopwatchPublicState; me: StopwatchPlayerPublic }) => {
  const t = useT();
  const digits = me.runs.map(stopwatchDigit);
  const op = pub.mode === "sum" ? "+" : "×";
  return (
    <div className="sw-runs">
      {Array.from({ length: pub.runsNeeded }, (_, i) => (
        <Fragment key={i}>
          {i > 0 ? (
            <span className="sw-op" aria-hidden="true">
              {op}
            </span>
          ) : null}
          <span className={`sw-run${me.runs[i] !== undefined ? " is-set" : ""}`}>
            <small>{fmt(t("stopwatch.run"), { n: i + 1 })}</small>
            <b>{digits[i] ?? "?"}</b>
          </span>
        </Fragment>
      ))}
      <span className="sw-op" aria-hidden="true">=</span>
      <span className={`sw-run sw-run--total${me.done ? " is-set" : ""}`}>
        <small>{t(`stopwatch.total.${pub.mode}`)}</small>
        <b>{me.done && me.score !== null ? me.score : "?"}</b>
      </span>
      {me.done && pub.mode === "product" && me.score === 0 ? <Chip kind="warning">{t("stopwatch.bust")}</Chip> : null}
    </div>
  );
};

/* the scoreboard: finished players by rank, the rest below without a rank */
const LiveBoard = ({
  pub,
  roomState,
  currentPlayerId,
}: {
  pub: StopwatchPublicState;
  roomState: GameScreenProps["roomState"];
  currentPlayerId: string | null;
}) => {
  const t = useT();
  const { band } = useFrame();
  const done = pub.players.filter((p) => p.done && p.rank !== null);
  if (done.length === 0) return null;
  const ranked = markEnds(done.map((p) => ({ p, rank: p.rank! }))).sort((a, b) => a.rank - b.rank);
  const rows: ResultRowData[] = ranked.map(({ p, rank, first }) => ({
    id: p.playerId,
    rank,
    nickname: roomState.players[p.playerId]?.nickname ?? "—",
    avatarKey: roomState.players[p.playerId]?.avatarKey,
    me: p.playerId === currentPlayerId,
    first,
    last: false,
    offline: roomState.players[p.playerId]?.connectionStatus !== "online",
    value: stopwatchValue(t, pub, p),
    sub: pub.mode === "target" ? stopwatchOffset(pub, p) : stopwatchFormula(pub, p),
  }));
  return (
    <FitBox fitKey={`${band}-${rows.length}`} className="sw-board">
      <RoundResult rows={rows} />
    </FitBox>
  );
};
