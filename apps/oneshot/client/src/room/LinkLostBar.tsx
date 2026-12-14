import { useRoomStore } from "../app/useRoomStore";
import { useT } from "../i18n";
import { Banner, Button } from "../ui/kit";

/* The lobby / results top bar while the socket is being recovered (the store
   retries for 30 s). Same words and the same way out as the game frame's
   banner: nothing can be sent meanwhile, so the screen must say so instead of
   letting [게임 시작] / [한 판 더] do nothing. Going home keeps the seat
   (resume by the same name), unlike ⋯ → 방 나가기. */
export const LinkLostBar = () => {
  const t = useT();
  const leave = useRoomStore((s) => s.leave);
  const goHome = () => {
    window.history.replaceState(null, "", "/");
    void leave();
  };
  return (
    <header className="ui-topbar hub-reconnect">
      <Banner
        icon="replay"
        action={
          <Button size="sm" className="hub-reconnect__home" onClick={goHome}>
            {t("frame.reconnect.home")}
          </Button>
        }
      >
        {t("frame.reconnect.title")}
      </Banner>
    </header>
  );
};
