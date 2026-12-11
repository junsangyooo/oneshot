import { isActingHost } from "../../room/members";
import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import type {
  KingCustomEntry,
  KingGameMode,
  KingGamePrivateState,
  KingGamePublicState,
  MissionTemplatePart,
} from "@oneshot/shared";
import {
  fixLeadingJosa,
  KING_ACTIONS,
  KING_CUSTOM_POOL_MAX,
  KING_CUSTOM_TEXT_MAX,
  KING_CUSTOM_TEXT_MIN,
  KING_REVEAL_DELAY_MS,
  missionById,
  missionsBySpice,
  parseMissionTemplate,
} from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, lookup, useLangStore, useT } from "../../i18n";
import type { Lang } from "../../i18n";
import { canShare, useInviteActions } from "../../room/Invite";
import { Avatar, Button, Chip, ConfirmDialog, IconButton, Segmented, Sheet, TextField } from "../../ui/kit";
import {
  ActionDock,
  ChoiceCard,
  ChoiceGroup,
  FitBox,
  GameFrame,
  SetupStage,
  seatsFromRoom,
  useFrame,
  useRevealHold,
  useSizeBand,
} from "../frame";
import type { FrameMenuItem, FrameStatus } from "../frame";
import { useLockRelease } from "../frame/useLockRelease";
import type { GameScreenProps } from "../registry";
import { OpenCard, SecretCard } from "../secret/SecretCard";
import { readSetupMemory, useSetupMemory, writeSetupMemory } from "../frame/useSetupMemory";

const cx = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(" ");

const MODES: KingGameMode[] = ["free", "mild", "spicy", "custom"];
/* from this many players the number cards become a keypad grid */
const KEYPAD_FROM_PLAYERS = 17;
const SNAP_BACK_MS = 160;
/* on a landscape phone, from this many number cards they open in a keypad sheet */
const PAD_SHEET_FROM_NUMBERS = 11;

const numLabel = (n: number, lang: Lang): string => fmt(lookup(lang, "king.num") ?? "{n}", { n });

/* ---------- mission text ----------
   A preset is a per-language template with {A} / {B}. A host-typed mission is
   one raw string; when it names its targets as [A] / [B] the blanks sit in the
   sentence, otherwise they follow it. */
type MissionView = { parts: MissionTemplatePart[]; trailing: boolean; adult: boolean };

const missionView = (
  lang: Lang,
  mission: { missionId?: string; missionRaw?: string; slots: number },
): MissionView => {
  if (mission.missionRaw == null) {
    const preset = mission.missionId != null ? missionById(mission.missionId) : undefined;
    return { parts: parseMissionTemplate(preset ? preset[lang] : ""), trailing: false, adult: preset?.spice === "spicy" };
  }
  const raw = mission.missionRaw;
  const parts = parseMissionTemplate(raw.split("[A]").join("{A}").split("[B]").join("{B}"));
  const named = new Set(parts.flatMap((part) => (part.type === "slot" ? [part.index] : [])));
  const complete =
    Array.from({ length: mission.slots }, (_, i) => named.has(i)).every(Boolean) &&
    [...named].every((index) => index < mission.slots);
  return complete
    ? { parts, trailing: false, adult: false }
    : { parts: [{ type: "text", value: raw }], trailing: true, adult: false };
};

/* In Korean the particle after a blank depends on what fills it ("1번이" / "2가"),
   so the text right after each blank is corrected for that blank's word. `word`
   is what the blank reads as; presets and host-typed missions both go through it. */
const MissionText = ({
  view,
  slots,
  fill,
  word,
  className,
}: {
  view: MissionView;
  slots: number;
  fill: (index: number) => ReactNode;
  word?: (index: number) => string;
  className?: string;
}) => (
  <p className={cx("kg-mission", className)}>
    {view.parts.map((part, i) => {
      if (part.type === "slot") return <span key={`s${i}`}>{fill(part.index)}</span>;
      const before = view.parts[i - 1];
      const text = word && before?.type === "slot" ? fixLeadingJosa(word(before.index), part.value) : part.value;
      return <span key={`t${i}`}>{text}</span>;
    })}
    {view.trailing ? (
      <span className="kg-mission__tail">
        {Array.from({ length: slots }, (_, i) => (
          <span key={i}>{fill(i)}</span>
        ))}
      </span>
    ) : null}
  </p>
);

/* ---------- the king's blanks ---------- */
type Composer = {
  assigned: (number | null)[];
  activeSlot: number | null;
  filled: number;
  assign: (slot: number, number: number) => void;
  assignNext: (number: number) => void;
  pressSlot: (slot: number) => void;
};

const BLANKS_KEY = "king.blanks";
type SavedBlanks = { key: string; values: (number | null)[] };
const isSavedBlanks = (value: unknown): value is SavedBlanks =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as SavedBlanks).key === "string" &&
  Array.isArray((value as SavedBlanks).values) &&
  (value as SavedBlanks).values.every((n) => n === null || (typeof n === "number" && Number.isInteger(n)));

const useComposer = (slots: number, numbers: number[], dealKey: string): Composer => {
  // the blanks the king already filled survive a refresh (same deal only)
  const [state, setState] = useState<{ key: string; values: (number | null)[]; active: number | null }>(() => ({
    key: dealKey,
    values: readSetupMemory(BLANKS_KEY, isSavedBlanks)?.key === dealKey ? readSetupMemory(BLANKS_KEY, isSavedBlanks)!.values : [],
    active: null,
  }));
  // a new deal starts empty (decided during render so an old pick never flashes)
  const current = state.key === dealKey ? state : { key: dealKey, values: [], active: null };
  // numbers can disappear mid-turn (a kicked subject): drop them from the blanks
  const assigned = Array.from({ length: slots }, (_, i) => {
    const value = current.values[i] ?? null;
    return value != null && numbers.includes(value) ? value : null;
  });
  const activeSlot = current.active != null && current.active < slots ? current.active : null;
  const write = (values: (number | null)[], active: number | null) => {
    writeSetupMemory(BLANKS_KEY, { key: dealKey, values });
    setState({ key: dealKey, values, active });
  };
  const assign = (slot: number, number: number) =>
    write(
      assigned.map((value, i) => (i === slot ? number : value === number ? null : value)),
      null,
    );
  return {
    assigned,
    activeSlot,
    filled: assigned.filter((value) => value != null).length,
    assign,
    assignNext: (number) => {
      const empty = assigned.findIndex((value) => value == null);
      assign(activeSlot ?? (empty === -1 ? 0 : empty), number);
    },
    pressSlot: (slot) => {
      if (assigned[slot] != null) write(assigned.map((value, i) => (i === slot ? null : value)), activeSlot);
      else write(assigned, activeSlot === slot ? null : slot);
    },
  };
};

type Drag = { number: number; x: number; y: number; back: boolean };

/* Mission sentence with blanks + the number cards. Drag a card onto a blank,
   or tap a card (it goes to the armed blank, else the first empty one), or use
   the keyboard: every card and blank is a real button (AGENTS §7). */
const KingComposer = ({
  view,
  slots,
  numbers,
  chip,
  composer,
  keypad,
}: {
  view: MissionView;
  slots: number;
  numbers: number[];
  chip: ReactNode;
  composer: Composer;
  keypad: boolean;
}) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const { band } = useFrame();
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hoverSlot, setHoverSlot] = useState<number | null>(null);
  const press = useRef({ x: 0, y: 0, moved: false });
  const backTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const endDrag = () => {
    if (backTimer.current) clearTimeout(backTimer.current);
    backTimer.current = null;
    setDrag(null);
    setHoverSlot(null);
  };
  // the browser taking the gesture (pointercancel) and Escape cancel the same way
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") endDrag();
    };
    window.addEventListener("pointercancel", endDrag);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointercancel", endDrag);
      window.removeEventListener("keydown", onKey);
      if (backTimer.current) clearTimeout(backTimer.current);
    };
  }, []);

  const used = new Set(composer.assigned.filter((n): n is number => n != null));
  const sayUsed = () => useRoomStore.setState({ toast: t("king.used") });
  const slotAt = (x: number, y: number): number | null => {
    const el = document.elementFromPoint(x, y)?.closest("[data-slot]");
    return el ? Number(el.getAttribute("data-slot")) : null;
  };

  const onCardDown = (e: ReactPointerEvent<HTMLButtonElement>, number: number) => {
    if (e.button > 0) return;
    if (used.has(number)) {
      sayUsed();
      return;
    }
    if (backTimer.current) clearTimeout(backTimer.current);
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = { x: e.clientX, y: e.clientY, moved: false };
    setDrag({ number, x: e.clientX, y: e.clientY, back: false });
  };
  const onCardMove = (e: ReactPointerEvent) => {
    if (!drag || drag.back) return;
    if (Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 6) press.current.moved = true;
    setDrag({ ...drag, x: e.clientX, y: e.clientY });
    setHoverSlot(slotAt(e.clientX, e.clientY));
  };
  const onCardUp = (e: ReactPointerEvent, number: number) => {
    if (!drag || drag.back) return;
    const slot = slotAt(e.clientX, e.clientY);
    setHoverSlot(null);
    if (slot != null) {
      composer.assign(slot, number);
      setDrag(null);
    } else if (!press.current.moved) {
      composer.assignNext(number);
      setDrag(null);
    } else {
      // dropped outside every blank: the card flies back to where it came from
      setDrag({ ...drag, x: press.current.x, y: press.current.y, back: true });
      backTimer.current = setTimeout(() => setDrag(null), SNAP_BACK_MS);
    }
  };

  const slotNode = (index: number) => {
    const value = composer.assigned[index] ?? null;
    return (
      <button
        type="button"
        data-slot={index}
        className={cx(
          "king-slot",
          value != null && "is-filled",
          composer.activeSlot === index && "is-active",
          hoverSlot === index && "is-hover",
          drag && !drag.back && value == null && "is-open",
        )}
        aria-label={value != null ? numLabel(value, lang) : fmt(t("king.slot.empty"), { n: index + 1 })}
        aria-pressed={composer.activeSlot === index}
        onClick={() => {
          composer.pressSlot(index);
          if (padSheet && value == null) setPadOpen(true);
        }}
      >
        {value ?? "?"}
      </button>
    );
  };

  /* Landscape phone with 12+ players: eleven or more cards cannot stay 44px
     beside the sentence, so they move into a keypad sheet (tap only) instead
     of shrinking. */
  const padSheet = band === "landscape" && numbers.length >= PAD_SHEET_FROM_NUMBERS;
  const [padOpen, setPadOpen] = useState(false);
  const filled = composer.assigned.slice(0, slots).filter((n) => n != null).length;
  useEffect(() => {
    if (padOpen && filled >= slots) setPadOpen(false);
  }, [padOpen, filled, slots]);
  useEffect(() => {
    if (!padSheet) setPadOpen(false);
  }, [padSheet]);

  // a landscape phone puts the cards beside the sentence, three to a row
  const cols = keypad
    ? band === "phone" ? 4 : band === "landscape" ? 8 : 6
    : Math.min(band === "landscape" ? 3 : 6, Math.max(1, numbers.length));
  return (
    <div className={cx("king-composer", keypad && "is-keypad")}>
      <div className="kg-card" data-state="compose">
        <div className="kg-card__chips">{chip}</div>
        <MissionText
          view={view}
          slots={slots}
          fill={slotNode}
          word={lang === "ko" ? (index) => (composer.assigned[index] != null ? String(composer.assigned[index]) : "번") : undefined}
          className="kg-mission--compose"
        />
      </div>
      {padSheet ? (
        <>
          <Button size="lg" icon="cards" className="king-pad-open" onClick={() => setPadOpen(true)}>
            {fmt(t("king.pad.open"), { n: filled, N: slots })}
          </Button>
          <Sheet
            open={padOpen}
            onClose={() => setPadOpen(false)}
            title={fmt(t("king.pad.title"), { n: filled, N: slots })}
            className="king-pad"
          >
            <div className="king-numbers king-numbers--pad" data-cols={8}>
              {numbers.map((n) => (
                <button
                  key={n}
                  type="button"
                  className={cx("king-num", used.has(n) && "is-used")}
                  aria-label={numLabel(n, lang)}
                  aria-disabled={used.has(n) || undefined}
                  onClick={() => {
                    if (used.has(n)) sayUsed();
                    else composer.assignNext(n);
                  }}
                >
                  {n}
                </button>
              ))}
            </div>
          </Sheet>
        </>
      ) : (
      <div
        className="king-numbers"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, ${keypad ? "1fr" : band === "landscape" ? "48px" : "64px"}))` }}
        data-cols={cols}
      >
        {numbers.map((n) => (
          <button
            key={n}
            type="button"
            className={cx("king-num", used.has(n) && "is-used", drag?.number === n && "is-dragging")}
            aria-label={numLabel(n, lang)}
            aria-disabled={used.has(n) || undefined}
            onPointerDown={(e) => onCardDown(e, n)}
            onPointerMove={onCardMove}
            onPointerUp={(e) => onCardUp(e, n)}
            // keyboard: Enter / Space arrive as a detail-0 click with no pointer
            // events (a pointer tap was already handled on pointerup)
            onClick={(e) => {
              if (e.detail !== 0) return;
              if (used.has(n)) sayUsed();
              else composer.assignNext(n);
            }}
          >
            {n}
          </button>
        ))}
      </div>
      )}
      {drag ? (
        <span className={cx("king-drag-ghost", drag.back && "is-back")} style={{ left: drag.x, top: drag.y }}>
          {drag.number}
        </span>
      ) : null}
    </div>
  );
};

/* ---------- setup: custom mission pool ---------- */
const entryInfo = (entry: KingCustomEntry, lang: Lang): { text: string; slots: number; adult: boolean } => {
  if (entry.kind === "custom") return { text: entry.text, slots: entry.slots, adult: false };
  const preset = missionById(entry.missionId);
  return {
    text: (preset?.[lang] ?? entry.missionId).split("{A}").join("[A]").split("{B}").join("[B]"),
    slots: preset?.slots ?? 1,
    adult: preset?.spice === "spicy",
  };
};

const CustomBuilder = ({ pool, onChange }: { pool: KingCustomEntry[]; onChange: (next: KingCustomEntry[]) => void }) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const [text, setText] = useState("");
  const [slots, setSlots] = useState<"1" | "2">("1");
  const full = pool.length >= KING_CUSTOM_POOL_MAX;
  const trimmed = text.trim();
  const canAdd = !full && trimmed.length >= KING_CUSTOM_TEXT_MIN && trimmed.length <= KING_CUSTOM_TEXT_MAX;

  const addPresets = (spice: "mild" | "spicy") => {
    const have = new Set(pool.flatMap((entry) => (entry.kind === "preset" ? [entry.missionId] : [])));
    const fresh = missionsBySpice(spice)
      .filter((mission) => !have.has(mission.id))
      .map((mission): KingCustomEntry => ({ kind: "preset", missionId: mission.id }));
    onChange([...pool, ...fresh].slice(0, KING_CUSTOM_POOL_MAX));
  };
  const addOwn = () => {
    if (!canAdd) return;
    onChange([...pool, { kind: "custom", text: trimmed, slots: slots === "2" ? 2 : 1 }]);
    setText("");
  };

  return (
    <div className="kg-pool">
      <div className="kg-pool__head">
        <b className="kg-pool__count">{fmt(t("king.custom.count"), { n: pool.length })}</b>
        <Button size="sm" icon="plus" className="kg-pool__mild" disabled={full} onClick={() => addPresets("mild")}>
          {t("king.custom.addMild")}
        </Button>
        <Button size="sm" icon="plus" className="kg-pool__spicy" disabled={full} onClick={() => addPresets("spicy")}>
          {t("king.custom.addSpicy")}
        </Button>
      </div>
      {pool.length === 0 ? (
        <div className="kg-pool__empty">
          <b>{t("king.custom.empty")}</b>
        </div>
      ) : (
        <ul className="kg-pool__list">
          {pool.map((entry, index) => {
            const info = entryInfo(entry, lang);
            return (
              <li className="kg-pool__item" key={entry.kind === "preset" ? entry.missionId : `own-${index}`}>
                <span className="kg-pool__text">{info.text}</span>
                {info.adult ? <Chip kind="adult">19+</Chip> : null}
                <span className="kg-pool__slots">{fmt(t("king.custom.targets"), { n: info.slots })}</span>
                <IconButton
                  icon="close"
                  label={t("king.custom.remove")}
                  className="kg-pool__x"
                  onClick={() => onChange(pool.filter((_, i) => i !== index))}
                />
              </li>
            );
          })}
        </ul>
      )}
      <form
        className="kg-pool__new"
        onSubmit={(e) => {
          e.preventDefault();
          addOwn();
        }}
      >
        <TextField
          label={fmt(t("king.custom.new"), { min: KING_CUSTOM_TEXT_MIN, max: KING_CUSTOM_TEXT_MAX })}
          value={text}
          onChange={setText}
          maxLength={KING_CUSTOM_TEXT_MAX}
          placeholder={t("king.custom.placeholder")}
          hint={full ? fmt(t("king.custom.full"), { max: KING_CUSTOM_POOL_MAX }) : `${text.length}/${KING_CUSTOM_TEXT_MAX}`}
        />
        <div className="kg-pool__row">
          <Segmented
            label={t("king.custom.targetsLabel")}
            options={[
              { value: "1", label: t("king.custom.target1") },
              { value: "2", label: t("king.custom.target2") },
            ]}
            value={slots}
            onChange={setSlots}
          />
          <Button kind="primary" size="sm" icon="plus" type="submit" className="kg-pool__add" disabled={!canAdd}>
            {t("king.custom.add")}
          </Button>
        </div>
      </form>
    </div>
  );
};

/* ---------- stage pieces ---------- */
const ModeChip = ({ mode, adult }: { mode: KingGameMode | null; adult?: boolean }) => {
  const t = useT();
  return mode === "spicy" ? (
    <Chip kind="adult">{t("king.chip.spicy")}</Chip>
  ) : (
    <>
      <Chip icon={mode === "free" ? "users" : undefined}>{t(`king.chip.${mode ?? "mild"}`)}</Chip>
      {adult ? <Chip kind="adult">19+</Chip> : null}
    </>
  );
};

const KingStage = ({ fitKey, children }: { fitKey: string; children: ReactNode }) => (
  <FitBox fitKey={fitKey} className="kg-fit">
    <div className="kg-stage">{children}</div>
  </FitBox>
);

const isModeOrNull = (value: unknown): value is KingGameMode | null =>
  value === null || (MODES as readonly unknown[]).includes(value);
const isPool = (value: unknown): value is KingCustomEntry[] =>
  Array.isArray(value) &&
  value.length <= KING_CUSTOM_POOL_MAX &&
  value.every((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return false;
    const e = entry as { kind?: unknown; missionId?: unknown; text?: unknown; slots?: unknown };
    if (e.kind === "preset") return typeof e.missionId === "string" && missionById(e.missionId) !== undefined;
    return e.kind === "custom" && typeof e.text === "string" && (e.slots === 1 || e.slots === 2);
  });

/* =========================================================
   왕게임
   ========================================================= */
export const KingGameScreen = ({ roomState, privateState, currentPlayerId }: GameScreenProps) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const send = useRoomStore((s) => s.send);
  const errorSeq = useRoomStore((s) => s.errorSeq);
  const invite = useInviteActions(roomState.roomCode);
  const band = useSizeBand();

  // "한 판 더" opens setup again: the last mode and the typed missions are still there
  const [mode, setMode] = useSetupMemory<KingGameMode | null>("king.mode", null, isModeOrNull);
  const [pool, setPool] = useSetupMemory<KingCustomEntry[]>("king.pool", [], isPool);
  const [endOpen, setEndOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const pub = roomState.activeGame?.publicState as KingGamePublicState | undefined;
  const me = privateState as KingGamePrivateState | null;
  const myPlayer = currentPlayerId ? roomState.players[currentPlayerId] : null;
  const isHost = isActingHost(roomState, currentPlayerId);
  const isKing = pub?.kingPlayerId != null && pub.kingPlayerId === currentPlayerId;
  const pending = isKing ? (me?.pendingMission ?? null) : null;

  const composer = useComposer(
    pending?.slots ?? 0,
    pub?.availableNumbers ?? [],
    `${pub?.round ?? 0}|${pending?.missionId ?? ""}|${pending?.missionRaw ?? ""}|${pending?.slots ?? 0}`,
  );

  /* Reveal hold: for 3 s after the king reveals, everyone sees the mission and
     the numbers but not WHO — no names, seat badges or highlight. Armed during
     render so the names never paint for a frame; a reveal that is already there
     on mount (refresh, late join) is not replayed. */
  const revealAt = pub?.command?.revealAt ?? 0;
  const [seenReveal, setSeenReveal] = useState<{ at: number; until: number } | null>(null);
  if (pub && (seenReveal === null || seenReveal.at !== revealAt)) {
    setSeenReveal({ at: revealAt, until: seenReveal === null || !revealAt ? 0 : Date.now() + KING_REVEAL_DELAY_MS });
  }
  const holdUntil = seenReveal?.at === revealAt ? seenReveal.until : 0;
  const holdOver = useRevealHold(holdUntil);

  // a rejected action changes no state: release the in-flight lock on any server error too
  useEffect(() => {
    setBusy(false);
  }, [pub?.phase, pub?.round, errorSeq]);
  // …and so does a message that got no answer (reconnect / a few seconds)
  useLockRelease(busy, () => setBusy(false));

  const sendAction = (type: string, payload?: unknown) =>
    send({ type: "game:action", action: { type, payload, clientActionId: crypto.randomUUID() } });
  const act = (type: string, payload?: unknown) => {
    setBusy(true);
    sendAction(type, payload);
  };

  const frame = { gameId: "kinggame" as const, roomState, currentPlayerId, className: "scr--king" };
  if (!pub) return <GameFrame {...frame} adult={false} status={{ title: t("frame.loading") }} loading />;

  const endConfirm = (
    <ConfirmDialog
      open={endOpen}
      onClose={() => setEndOpen(false)}
      onConfirm={() => sendAction(KING_ACTIONS.endGame)}
      title={t("secret.end.title")}
      body={t("secret.end.body")}
      confirmLabel={t("secret.end.confirm")}
      cancelLabel={t("secret.end.cancel")}
    />
  );
  const endItem: FrameMenuItem[] = isHost
    ? [{ id: "endGame", label: t("secret.end"), icon: "flag", danger: true, onSelect: () => setEndOpen(true) }]
    : [];
  const playerCount = Object.keys(roomState.players).length;

  /* ---------- setup ---------- */
  if (pub.phase === "setup") {
    const poolAdult = pool.some((entry) => entryInfo(entry, lang).adult);
    // a room of two has one number: it needs a mission with a single target
    const needsSolo = playerCount <= 2 && !pool.some((entry) => entryInfo(entry, lang).slots === 1);
    const customReady = pool.length > 0 && !needsSolo;
    const canStart = mode != null && (mode !== "custom" || customReady);
    const status: FrameStatus = !isHost
      ? { title: t("frame.setup.hostSetting") }
      : mode == null
        ? { title: t("king.setup.pick") }
        : mode !== "custom"
          ? { title: t("frame.setup.title") }
          : pool.length === 0
            ? { title: t("king.custom.needOne") }
            : {
                title: fmt(t("king.custom.title"), { n: pool.length }),
                detail: needsSolo
                  ? fmt(t("king.custom.needSolo"), { n: playerCount })
                  : poolAdult
                    ? t("king.custom.hasAdult")
                    : null,
              };
    const start = () => {
      if (!canStart || mode == null) return;
      act(KING_ACTIONS.configure, mode === "custom" ? { mode, customMissions: pool } : { mode });
    };
    return (
      <>
        <GameFrame
          {...frame}
          subtitle={t("frame.setup.sub")}
          adult={isHost && (mode === "spicy" || (mode === "custom" && poolAdult))}
          status={status}
          menu={endItem}
          dock={
            isHost ? (
              <ActionDock>
                <Button kind="primary" size="lg" className="kg-start" disabled={!canStart} loading={busy} onClick={start}>
                  {t("frame.setup.start")}
                </Button>
              </ActionDock>
            ) : null
          }
        >
          <SetupStage
            gameId="kinggame"
            isHost={isHost}
            summary={[{ icon: "users", label: fmt(t("frame.setup.players"), { n: playerCount }) }]}
          >
            {mode === "custom" ? (
              <>
                <Segmented
                  label={t("king.setup.mode")}
                  options={MODES.map((m) => ({ value: m, label: t(`king.mode.${m}`) }))}
                  value={mode}
                  onChange={setMode}
                />
                <CustomBuilder pool={pool} onChange={setPool} />
              </>
            ) : (
              <>
                <h3 className="kg-label">{t("king.setup.mode")}</h3>
                <ChoiceGroup label={t("king.setup.mode")}>
                  {MODES.map((m) => (
                    <ChoiceCard
                      key={m}
                      title={t(`king.mode.${m}`)}
                      sub={t(`king.mode.${m}.desc`)}
                      adult={m === "spicy"}
                      selected={mode === m}
                      onSelect={() => setMode(m)}
                    />
                  ))}
                </ChoiceGroup>
              </>
            )}
          </SetupStage>
        </GameFrame>
        {endConfirm}
      </>
    );
  }

  /* ---------- play ---------- */
  const players = roomState.players;
  const king = pub.kingPlayerId ? (players[pub.kingPlayerId] ?? null) : null;
  const random = pub.mode !== "free";
  const numbers = pub.availableNumbers;
  const command = pub.phase === "revealed" ? pub.command : null;
  const holding = command != null && !holdOver;
  const shown = command != null && holdOver;
  const myNumber = me?.role === "subject" ? (me.number ?? null) : null;
  const amTarget = command != null && myNumber != null && command.targets.some((target) => target.number === myNumber);
  const alone = playerCount <= 1;
  const kingGone = !alone && king == null;
  const kingOffline = pub.phase === "command" && king != null && !isKing && king.connectionStatus !== "online";
  const slots = pending?.slots ?? 0;
  // the round this press closes: a second press on the same turn is stale
  const nextTurn = () => act(KING_ACTIONS.nextTurn, { round: pub.round });
  const nextButton = (
    <Button kind="primary" size="lg" className="kg-next" loading={busy} onClick={nextTurn}>
      {t("king.command.nextTurn")}
    </Button>
  );

  let status: FrameStatus;
  let dock: ReactNode = null;
  let stage: ReactNode;
  let stageKey: string;

  const waitingCard = (
    <div className="kg-card" data-state={kingGone ? "gone" : "choosing"}>
      <div className="kg-card__chips">
        <ModeChip mode={pub.mode} />
      </div>
      {kingGone ? null : <p className="kg-mission">{t("king.stage.choosing")}</p>}
    </div>
  );
  const freeStage = (
    <div className="kg-free" data-state="free">
      <Chip icon="users">{t("king.chip.free")}</Chip>
      <span className="kg-free__label">{t("king.stage.range")}</span>
      <b className="kg-free__range">
        {numbers.length > 1 ? `${numbers[0]} ~ ${numbers[numbers.length - 1]}` : (numbers[0] ?? "–")}
      </b>
    </div>
  );

  if (alone) {
    status = { title: t("king.status.alone"), detail: t("king.status.aloneDetail") };
    stageKey = "alone";
    stage = (
      <div className="kg-alone" data-state="alone">
        <Avatar avatarKey={myPlayer?.avatarKey} size="lg" />
        <b className="kg-alone__me">{`${t("seat.me")} · ${myPlayer?.nickname ?? ""}`}</b>
        <span className="kg-alone__label">{t("king.alone.code")}</span>
        <b className="kg-alone__code">#{roomState.roomCode}</b>
      </div>
    );
    dock = (
      <ActionDock>
        {isHost ? (
          <Button size="lg" className="kg-end" onClick={() => setEndOpen(true)}>
            {t("secret.end.confirm")}
          </Button>
        ) : null}
        <Button
          kind="primary"
          size="lg"
          icon="share"
          className="kg-invite"
          onClick={canShare() ? invite.share : invite.copyLink}
        >
          {t("king.alone.invite")}
        </Button>
      </ActionDock>
    );
  } else if (command != null) {
    const view = missionView(lang, command);
    const nums = command.targets.map((target) => numLabel(target.number, lang));
    const names = command.targets.map((target) => players[target.playerId]?.nickname ?? "—");
    stageKey = `${holding ? "hold" : "shown"}-${command.revealAt}`;
    stage = (
      <div className="kg-card" data-state={holding ? "hold" : "revealed"}>
        <div className="kg-card__chips">
          <Chip>{t("king.chip.revealed")}</Chip>
          {view.adult ? <Chip kind="adult">19+</Chip> : null}
        </div>
        {shown ? (
          <p className="kg-who">
            {command.targets.map((target, i) => (
              <span className="kg-who__item" key={target.number}>
                <b className="kg-who__name">{names[i]}</b>
                <span className="kg-who__num">({nums[i]})</span>
              </span>
            ))}
          </p>
        ) : null}
        <MissionText
          view={view}
          slots={command.slots}
          fill={(index) => <b className="kg-mission__num">{nums[index]}</b>}
          word={lang === "ko" ? (index) => nums[index] ?? "번" : undefined}
        />
      </div>
    );
    const canNext = isKing || isHost;
    status = holding
      ? { title: fmt(t("king.status.who"), { nums: nums.join("·") }), timerUntil: holdUntil }
      : {
          title: amTarget
            ? t("king.status.mine")
            : fmt(t("king.status.doing"), { names: names.join("·") }),
          detail: canNext ? null : t("king.status.kingNext"),
        };
    dock = shown && canNext ? <ActionDock>{nextButton}</ActionDock> : null;
  } else if (kingGone) {
    status = {
      title: t("king.status.kingGone"),
      detail: isHost ? t("king.status.hostNextMe") : t("king.status.hostNext"),
    };
    stageKey = "gone";
    stage = waitingCard;
    dock = isHost ? <ActionDock>{nextButton}</ActionDock> : null;
  } else if (isKing && !random) {
    status = { title: t("king.status.kingFree") };
    stageKey = `free-${numbers.length}`;
    stage = freeStage;
    dock = <ActionDock>{nextButton}</ActionDock>;
  } else if (isKing && pending) {
    const left = slots - composer.filled;
    status = {
      title: t("king.status.kingFill"),
      // a landscape phone has one status line: the n/N chip already says it there
      detail: left > 0 && band !== "landscape" ? fmt(t("king.status.blanksLeft"), { n: left, a: composer.filled, b: slots }) : null,
      progress: `${composer.filled}/${slots}`,
    };
    const view = missionView(lang, pending);
    const keypad = playerCount >= KEYPAD_FROM_PLAYERS;
    stageKey = `compose-${pub.round}-${numbers.length}-${keypad ? 1 : 0}-${slots}`;
    stage = (
      <KingComposer
        view={view}
        slots={slots}
        numbers={numbers}
        chip={<ModeChip mode={pub.mode} adult={view.adult} />}
        composer={composer}
        keypad={keypad}
      />
    );
    dock = (
      <ActionDock>
        <Button
          kind="primary"
          size="lg"
          className="kg-reveal"
          disabled={left > 0}
          loading={busy}
          onClick={() => act(KING_ACTIONS.reveal, { targetNumbers: composer.assigned.filter((n): n is number => n != null) })}
        >
          {t("king.command.confirm")}
        </Button>
      </ActionDock>
    );
  } else if (isKing) {
    // no mission fits this head count: only the host can move the turn on
    status = { title: t("king.status.noMission"), detail: isHost ? null : t("king.status.hostNext") };
    stageKey = "none";
    stage = waitingCard;
    dock = isHost ? <ActionDock>{nextButton}</ActionDock> : null;
  } else {
    const kingName = king?.nickname ?? "";
    status = kingOffline
      ? {
          title: fmt(t("king.status.kingOff"), { name: kingName }),
          detail: t("king.status.hostSkip"),
          end: isHost ? (
            <Button size="sm" className="kg-skip" loading={busy} onClick={nextTurn}>
              {t("king.skip")}
            </Button>
          ) : undefined,
        }
      : {
          title: fmt(t("king.status.kingIs"), { name: kingName }),
        };
    stageKey = random ? "choosing" : `free-${numbers.length}`;
    stage = random ? waitingCard : freeStage;
  }

  // the host can always move a stuck turn on (the king walked away mid-pick)
  const menu: FrameMenuItem[] = [
    ...(isHost && !isKing && pub.phase === "command" && !alone && !kingGone
      ? [{ id: "skipTurn", label: t("king.menu.skip"), icon: "chevron" as const, onSelect: nextTurn }]
      : []),
    ...endItem,
  ];

  const seats = seatsFromRoom(roomState, currentPlayerId, (p) => {
    const target = shown ? command?.targets.find((entry) => entry.playerId === p.id) : undefined;
    return {
      king: p.id === pub.kingPlayerId,
      state: p.id === pub.kingPlayerId && pub.phase === "command" ? "turn" : null,
      count: target ? numLabel(target.number, lang) : null,
    };
  });

  const privateZone = alone ? undefined : isKing ? (
    <OpenCard>{t("king.me")}</OpenCard>
  ) : myNumber != null ? (
    <SecretCard value={numLabel(myNumber, lang)} resetKey={pub.round} pinned={shown && amTarget} />
  ) : undefined;

  return (
    <>
      <GameFrame
        {...frame}
        adult={pub.mode === "spicy"}
        round={{ current: pub.round, unit: "turn" }}
        status={status}
        players={{ seats }}
        menu={menu}
        privateZone={privateZone}
        dock={dock}
      >
        <KingStage fitKey={stageKey}>{stage}</KingStage>
      </GameFrame>
      {endConfirm}
    </>
  );
};
