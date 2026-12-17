import { useState } from "react";
import type { PartyRoomState, PublicPlayerState } from "@oneshot/shared";
import { gameCatalog } from "@oneshot/shared";
import { Button } from "../../ui/kit";
import { ActionDock, GameFrame } from "./GameFrame";
import { seatsFromRoom } from "./layout";
import type { PlayerDensity, PlayerVariant } from "./layout";

/* /_frame — the frame with made-up players, for checking the player-display
   variants and overlays without starting a game. Query: ?n=8 (players)
   &turn=1 (turn game) &vote=1 &watch=1 &select=1 &display=<variant>
   &density=chip|line|full (the auto display as a board / table / seats game;
   the page itself is a "table" game, so a phone shows the line)
   &wait=idle|off (host waiting on the actor: needs &host=1) &offer=1 &side=1.
   Dev aid only: its strings are not user copy. */
const NAMES = ["민수", "지수", "지우", "수아", "현우", "서연", "도윤", "건우", "소희", "하준", "예린", "지호", "유나", "시우", "채원", "다은", "은우", "하린", "서준", "지아", "하은", "준서", "태윤", "가온", "나은", "도현", "수빈", "예준", "라희", "민재", "아린", "로운"];

export const FrameGallery = () => {
  const query = new URLSearchParams(window.location.search);
  const n = Math.max(1, Math.min(32, Number(query.get("n") ?? 6)));
  const turnBased = query.get("turn") === "1";
  const [turn, setTurn] = useState(1 % n);
  const [vote, setVote] = useState<boolean | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [bornAt] = useState(() => Date.now());
  const waitKind = query.get("wait");

  const players: Record<string, PublicPlayerState> = {};
  for (let i = 0; i < n; i += 1) {
    players[`p${i}`] = {
      id: `p${i}`,
      nickname: NAMES[i % NAMES.length]!,
      avatarKey: String((i % 10) + 1).padStart(2, "0"),
      themeId: "pop",
      seatIndex: i,
      isHost: i === 0,
      connectionStatus: i === 4 ? "reconnecting" : "online",
      joinedAt: 0,
      lastSeenAt: 0,
    };
  }
  const meId = `p${Math.min(2, n - 1)}`;
  const roomState: PartyRoomState = {
    roomId: "gallery",
    roomCode: "K7QF",
    phase: "game",
    hostPlayerId: "p0",
    temporaryHostPlayerId: n > 5 ? "p5" : null,
    selectedGameId: "upstage",
    players,
    activeGame: null,
    catalog: gameCatalog,
    createdAt: 0,
    updatedAt: 0,
    turnWait: waitKind
      ? {
          actorId: `p${turn}`,
          since: bornAt,
          disconnectedSince: waitKind === "off" ? bornAt : null,
          timed: false,
          skipAllowedAt: bornAt + 8000,
          nudgeAllowedAt: waitKind === "off" ? null : bornAt + 3000,
        }
      : null,
  };
  const seats = seatsFromRoom(roomState, meId, (p) => ({
    state: turnBased ? (p.seatIndex === turn ? "turn" : null) : p.seatIndex % 3 === 0 ? "must" : "done",
    count: `${3 + ((p.seatIndex * 5) % 11)}장`,
    // a finished place for some seats: the chip's badges
    place: !turnBased && p.seatIndex % 3 === 1 ? p.seatIndex : null,
  }));
  const density = (query.get("density") ?? undefined) as PlayerDensity | undefined;
  const display = (query.get("display") ?? "auto") as PlayerVariant | "auto";
  const selecting = query.get("select") === "1";

  return (
    <GameFrame
      gameId="upstage"
      roomState={{ ...roomState, players: { ...players, [meId]: { ...players[meId]!, isHost: query.get("host") === "1" } } }}
      currentPlayerId={meId}
      className="scr--frame-gallery"
      round={{ current: 2, total: 5, unit: "game" }}
      status={{
        title: `${players[`p${turn}`]?.nickname ?? ""} 차례`,
        detail: picked ? `picked ${picked}` : selecting ? "누구를 고를까요?" : null,
        timerUntil: Date.now() + 41_000,
      }}
      players={{
        display,
        density,
        seats,
        turnBased,
        select: selecting
          ? { candidates: seats.filter((s) => !s.me && !s.offline).map((s) => s.id), onPick: setPicked, reasonFor: () => "끊김" }
          : null,
      }}
      spectator={query.get("watch") === "1"}
      offer={query.get("offer") === "1" ? <Button size="sm">무승부 제안 · 받기</Button> : undefined}
      side={query.get("side") === "1" ? <div className="gallery-side">1. e4 e5 2. Nf3 Nc6</div> : undefined}
      endVote={
        query.get("vote") === "1"
          ? { agree: 2 + (vote ? 1 : 0), reject: vote === false ? 1 : 0, connected: n - 1, needed: Math.floor((n - 1) / 2) + 1, voted: vote !== null, onVote: setVote }
          : null
      }
      dock={
        <ActionDock>
          <Button size="lg">패스</Button>
          <Button kind="primary" size="lg" className="gallery-next" onClick={() => setTurn((i) => (i + 1) % n)}>
            다음 차례
          </Button>
        </ActionDock>
      }
      privateZone={<div className="gallery-hand" />}
    />
  );
};
