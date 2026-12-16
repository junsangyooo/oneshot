import type { ReactNode } from "react";
import type { GameId, PublicPlayerState } from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, useT } from "../../i18n";
import { Avatar, Icon } from "../../ui/kit";
import { LobbySetupCard } from "../lobbySetup";
import type { LobbySetupProps } from "../lobbySetup";

/* The lobby card of a two-seat game: the shared lobby setup card, plus who
   plays when more than two are in the room (the rest watch). */

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

/** Who would play if the game started now. The server says so in
 * `roomState.tableIds` (its own rule: a rematch keeps the last two, then the
 * host, then seat order); an older server without it falls back to that rule
 * without the rematch memory. */
export const useSeated = (): { members: PublicPlayerState[]; seated: PublicPlayerState[] } => {
  const roomPlayers = useRoomStore((s) => s.roomState?.players);
  const tableIds = useRoomStore((s) => s.roomState?.tableIds);
  const members = Object.values(roomPlayers ?? {}).sort((a, b) => a.seatIndex - b.seatIndex);
  if (Array.isArray(tableIds)) {
    return { members, seated: members.filter((p) => tableIds.includes(p.id)) };
  }
  const willing = members.filter((p) => !p.sittingOut);
  if (willing.length <= 2) return { members, seated: willing };
  const chosen = [...willing].sort((a, b) => Number(b.isHost) - Number(a.isHost)).slice(0, 2);
  return { members, seated: willing.filter((p) => chosen.includes(p)) };
};

/** Who plays: the members as chips; the host taps two (the same room:sitOut). */
const WhoPlays = ({ readOnly }: { readOnly: boolean }) => {
  const t = useT();
  const send = useRoomStore((s) => s.send);
  const { members, seated } = useSeated();
  // two play, the rest watch: with more than two in the room the host may say who plays
  if (members.length <= 2 && seated.length === members.length) return null;
  const playing = new Set(seated.map((p) => p.id));
  /* Make exactly `ids` the table: everyone else sits out, so nobody slides
     into a seat the host just emptied. */
  const setTable = (ids: string[]) => {
    for (const p of members) {
      const sitOut = !ids.includes(p.id);
      if (!!p.sittingOut !== sitOut) send({ type: "room:sitOut", playerId: p.id, sitOut });
    }
  };
  const toggle = (p: PublicPlayerState) => {
    const table = seated.map((x) => x.id);
    if (playing.has(p.id)) setTable(table.filter((id) => id !== p.id));
    else if (table.length < 2) setTable([...table, p.id]);
    // both seats taken: the newcomer takes the second one
    else setTable([table[0]!, p.id]);
  };
  return (
    <div className="du-lobby__who" role="group" aria-label={t("duel.setup.who")}>
      <p className={cx("du-lobby__seats", seated.length !== 2 && "is-bad")}>
        <Icon name="eye" />
        <span>
          {seated.length === 2
            ? fmt(t("duel.setup.watchN"), { n: members.length - 2 })
            : fmt(t("duel.setup.pick2"), { n: seated.length })}
        </span>
      </p>
      <div className="du-lobby__members">
        {members.map((p) => {
          const on = playing.has(p.id);
          const body = (
            <>
              <Avatar avatarKey={p.avatarKey} size="sm" />
              <span className="du-member__name">{p.nickname}</span>
              <span className="du-member__role">{on ? t("duel.setup.playing") : t("duel.setup.watching")}</span>
            </>
          );
          return readOnly ? (
            <div key={p.id} className={cx("du-member is-static", on && "is-on")} data-member={p.nickname}>
              {body}
            </div>
          ) : (
            <button
              key={p.id}
              type="button"
              className={cx("du-member", on && "is-on")}
              data-member={p.nickname}
              aria-pressed={on}
              onClick={() => toggle(p)}
            >
              {body}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export const DuelLobbyCard = ({
  readOnly = false,
  ...props
}: LobbySetupProps & {
  gameId: GameId;
  options: object;
  chips: ReactNode;
  sheetTitle: string;
  children: ReactNode;
}) => <LobbySetupCard {...props} readOnly={readOnly} extra={<WhoPlays readOnly={readOnly} />} />;
