import { isActingHost } from "../../room/members";
import { useEffect, useState } from "react";
import type {
  LiarCategoryId,
  LiarConfigurePayload,
  LiarPrivateState,
  LiarPublicState,
} from "@oneshot/shared";
import {
  FOOL_LIAR_ACTIONS,
  LIAR_ACTIONS,
  LIAR_CATEGORIES,
  LIAR_CATEGORY_IDS,
} from "@oneshot/shared";
import { useRoomStore } from "../../app/useRoomStore";
import { fmt, gameRules, useLangStore, useT } from "../../i18n";
import { Button, Chip, ConfirmDialog, Stepper } from "../../ui/kit";
import {
  ActionDock,
  ChoiceCard,
  ChoiceGroup,
  GameFrame,
  SetupRow,
  SetupStage,
  playerVariantFor,
  seatsFromRoom,
  useSizeBand,
} from "../frame";
import type { FrameMenuItem, FrameRules } from "../frame";
import { isIntIn, useSetupMemory } from "../frame/useSetupMemory";
import { useLockRelease } from "../frame/useLockRelease";
import type { GameScreenProps } from "../registry";
import { NoCard, SecretCard } from "../secret/SecretCard";

type CategoryPick = LiarCategoryId | "any";
const isCategoryPick = (value: unknown): value is CategoryPick | null =>
  value === null || value === "any" || (LIAR_CATEGORY_IDS as readonly unknown[]).includes(value);

/* 라이어 · 바보 라이어. One screen for both: the server deals the cards, so the
   only differences are the action namespace and the rule text.
   Contract C4: status line, dock, stage and card markup are the same for every
   role — only the word inside the opened card differs. */
export const LiarGameScreen = ({ roomState, privateState, currentPlayerId }: GameScreenProps) => {
  const t = useT();
  const lang = useLangStore((s) => s.lang);
  const send = useRoomStore((s) => s.send);
  const errorSeq = useRoomStore((s) => s.errorSeq);
  const band = useSizeBand();

  // "한 판 더" opens setup again: the last category and liar count are still picked
  const [pick, setPick] = useSetupMemory<CategoryPick | null>("liar.pick", null, isCategoryPick);
  const [liarCount, setLiarCount] = useSetupMemory<number>("liar.count", 1, isIntIn(1, 99));
  const [endOpen, setEndOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const gameId =
    roomState.activeGame?.gameId === "fool-liar" ? ("fool-liar" as const) : ("liar" as const);
  const fool = gameId === "fool-liar";
  const actions = fool ? FOOL_LIAR_ACTIONS : LIAR_ACTIONS;
  const pub = roomState.activeGame?.publicState as LiarPublicState | undefined;
  const me = privateState as LiarPrivateState | null;
  const isHost = isActingHost(roomState, currentPlayerId);

  // a rejected action changes no state: release the in-flight lock on any server error too
  useEffect(() => {
    setBusy(false);
  }, [pub?.phase, errorSeq]);
  // …and so does a message that got no answer (reconnect / a few seconds)
  useLockRelease(busy, () => setBusy(false));

  const sendAction = (type: string, payload?: unknown) =>
    send({ type: "game:action", action: { type, payload, clientActionId: crypto.randomUUID() } });

  const rules: FrameRules | undefined = fool
    ? { paragraphs: gameRules(lang, "fool-liar") }
    : undefined;
  const frame = { gameId, roomState, currentPlayerId, className: "scr--liar", rules };

  if (!pub) return <GameFrame {...frame} status={{ title: t("frame.loading") }} loading />;

  const menu: FrameMenuItem[] = isHost
    ? [
        {
          id: "endGame",
          label: t("secret.end"),
          icon: "flag",
          danger: true,
          onSelect: () => setEndOpen(true),
        },
      ]
    : [];
  const endConfirm = (
    <ConfirmDialog
      open={endOpen}
      onClose={() => setEndOpen(false)}
      onConfirm={() => sendAction(actions.endGame)}
      title={t("secret.end.title")}
      body={t("liar.end.body")}
      confirmLabel={t("secret.end.confirm")}
      cancelLabel={t("secret.end.cancel")}
    />
  );

  /* ---------- setup ---------- */
  if (pub.phase === "setup") {
    const max = Math.max(1, pub.maxLiars);
    const count = Math.min(liarCount, max);
    const start = () => {
      if (pick == null) return;
      const categoryId =
        pick === "any"
          ? LIAR_CATEGORY_IDS[Math.floor(Math.random() * LIAR_CATEGORY_IDS.length)]!
          : pick;
      const payload: LiarConfigurePayload = { categoryId, liarCount: count };
      setBusy(true);
      sendAction(actions.configure, payload);
    };
    const sample = (id: LiarCategoryId) =>
      `${LIAR_CATEGORIES[id]
        .slice(0, 2)
        .map((word) => word[lang])
        .join(" · ")}…`;
    return (
      <>
        <GameFrame
          {...frame}
          subtitle={t("frame.setup.sub")}
          status={
            !isHost
              ? { title: t("frame.setup.hostSetting") }
              : pick == null
                ? { title: t("liar.setup.pick") }
                : { title: t("frame.setup.title") }
          }
          menu={menu}
          dock={
            isHost ? (
              <ActionDock>
                <Button
                  kind="primary"
                  size="lg"
                  className="li-start"
                  disabled={pick == null}
                  loading={busy}
                  onClick={start}
                >
                  {t("frame.setup.start")}
                </Button>
              </ActionDock>
            ) : null
          }
        >
          <SetupStage
            gameId={gameId}
            isHost={isHost}
            summary={[
              { icon: "users", label: fmt(t("frame.setup.players"), { n: pub.playerCount }) },
            ]}
          >
            {fool ? (
              <div className="li-note">
                <b>{t("foolliar.setup.noteTitle")}</b>
                <span>{t("foolliar.setup.note")}</span>
              </div>
            ) : null}
            <h3 className="li-label">{t("liar.reveal.category")}</h3>
            <ChoiceGroup label={t("liar.reveal.category")}>
              {LIAR_CATEGORY_IDS.map((id) => (
                <ChoiceCard
                  key={id}
                  title={t(`liarcat.${id}`)}
                  sub={sample(id)}
                  selected={pick === id}
                  onSelect={() => setPick(id)}
                />
              ))}
              <ChoiceCard
                title={t("liar.setup.any")}
                sub={t("liar.setup.anySub")}
                selected={pick === "any"}
                onSelect={() => setPick("any")}
              />
            </ChoiceGroup>
            <SetupRow
              label={t("liar.setup.liarCount")}
              hint={fmt(t("liar.setup.liarMax"), { n: pub.playerCount, max })}
            >
              <Stepper
                label={t("liar.setup.liarCount")}
                value={count}
                min={1}
                max={max}
                onChange={setLiarCount}
                decreaseLabel={t("stepper.decrease")}
                increaseLabel={t("stepper.increase")}
              />
            </SetupRow>
          </SetupStage>
        </GameFrame>
        {endConfirm}
      </>
    );
  }

  /* ---------- reveal ---------- */
  const categoryId = me?.categoryId ?? pub.categoryId;
  const card = me?.card ?? null;
  const word =
    card == null
      ? null
      : card.kind === "liar"
        ? t("liar.card.liarWord")
        : ((categoryId ? LIAR_CATEGORIES[categoryId][card.wordIndex]?.[lang] : undefined) ?? "—");

  // Speaking order = seat order, counted from 1. The frame's one-column rail
  // already prints "n번째" under each name, so the number is added only elsewhere.
  const ordered = Object.values(roomState.players).sort((a, b) => a.seatIndex - b.seatIndex);
  const railRows = playerVariantFor(band, ordered.length, false) === "rail" && band !== "landscape";
  const seats = seatsFromRoom(roomState, currentPlayerId, (p) =>
    railRows ? null : { nickname: `${ordered.findIndex((o) => o.id === p.id) + 1} ${p.nickname}` },
  );

  return (
    <>
      <GameFrame
        {...frame}
        status={{ title: t("liar.status") }}
        players={{ seats }}
        menu={menu}
        privateZone={
          word != null ? (
            <SecretCard value={word} resetKey={`${categoryId}`} />
          ) : (
            <NoCard>{t("liar.watch")}</NoCard>
          )
        }
        dock={null}
      >
        <div className="li-stage">
          <span className="li-stage__label">{t("liar.reveal.category")}</span>
          <b className="li-stage__cat">{categoryId ? t(`liarcat.${categoryId}`) : "—"}</b>
          <Chip icon="users" className="li-stage__count">
            {fmt(t("liar.count"), { n: pub.liarCount })}
          </Chip>
          <span className="li-stage__order">{t("liar.order")}</span>
        </div>
      </GameFrame>
      {endConfirm}
    </>
  );
};
