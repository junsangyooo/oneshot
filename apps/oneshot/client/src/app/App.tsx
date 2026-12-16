import { useEffect, useMemo, useState } from "react";
import { HomeScreen } from "../lobby/HomeScreen";
import { JoinScreen } from "../lobby/JoinScreen";
import { RoomScreen } from "../room/RoomScreen";
import { ResultsScreen } from "../room/ResultsScreen";
import { manifestOf } from "../games/manifests";
import { preloadGameScreens, useLoaded } from "../games/registry";
import { Toast } from "../ui/kit";
import { useKeyboardInset } from "../ui/useKeyboardInset";
import { useWakeLock } from "../ui/useWakeLock";
import { useTheme } from "../theme";
import { loadBoldFonts } from "../theme/fonts";
import { StateScreen, StatesGallery, kindForCode } from "../ui/states";
import { useIdentity } from "./identity";
import { storage } from "./storage";
import { useRoomStore } from "./useRoomStore";

const loadFrameGallery = () => import("../games/frame/FrameGallery").then((m) => m.FrameGallery);

export const App = () => {
  const roomState = useRoomStore((state) => state.roomState);
  const joinResult = useRoomStore((state) => state.joinResult);
  const privateGameState = useRoomStore((state) => state.privateGameState);
  const reconnecting = useRoomStore((state) => state.reconnecting);
  const reconnect = useRoomStore((state) => state.reconnect);
  const toast = useRoomStore((state) => state.toast);
  const screenError = useRoomStore((state) => state.screenError);
  const clearToast = useRoomStore((state) => state.clearToast);
  const clearScreenError = useRoomStore((state) => state.clearScreenError);

  useEffect(() => {
    void reconnect();
  }, [reconnect]);

  // (the address bar follows the room in the store, on every room:state)
  const currentRoomCode = roomState?.roomCode ?? null;

  // Back / Forward change the address without a reload: re-read the route.
  const [, setHistoryTick] = useState(0);
  useEffect(() => {
    const onPop = () => setHistoryTick((n) => n + 1);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Game screens are separate chunks. Fetch them all as soon as this device is
  // in a room (or shortly after the home screen settles), so starting a game
  // never waits on the network and a deploy mid-party cannot strand a tab.
  const inRoom = currentRoomCode !== null;
  useEffect(() => {
    const timer = setTimeout(preloadGameScreens, inRoom ? 0 : 2000);
    return () => clearTimeout(timer);
  }, [inRoom]);
  // the body's bold weight is left out of the home screen's fonts (theme/fonts.ts)
  useEffect(() => {
    if (inRoom) loadBoldFonts(useTheme.getState().theme);
  }, [inRoom]);
  const activeGameId = roomState?.activeGame?.gameId;
  const screenLoader = manifestOf(activeGameId)?.screen;
  const GameScreen = useLoaded(screenLoader);
  const ownResultLoader = manifestOf(activeGameId)?.resultScreen;
  const OwnResult = useLoaded(ownResultLoader);
  // the frame preview (/_frame) is a dev page: its code never rides with the app
  const Gallery = useLoaded(window.location.pathname === "/_frame" ? loadFrameGallery : undefined);
  // shown for the moment a screen's chunk is still on its way
  const loadingScreen = <main className="scr" aria-busy="true" />;

  // keep the screen awake while a game is on (preference in settings)
  useWakeLock(roomState?.phase === "game");
  // keep the focused field and its action above the on-screen keyboard
  useKeyboardInset();

  const path = window.location.pathname;
  const routeRoomCode = useMemo(() => {
    const match = path.match(/^\/r\/([A-Za-z0-9]{4,6})\/?$/);
    return match?.[1]?.toUpperCase() ?? "";
  }, [path]);
  const isStatesRoute = path === "/_states";
  const isFrameRoute = path === "/_frame";
  const isKnownRoute = path === "/" || routeRoomCode.length > 0;

  const goHome = () => {
    clearScreenError();
    if (window.location.pathname !== "/") window.location.href = "/";
  };

  // Invite links / QR scans land on a focused join page, not the full home.
  let screen = routeRoomCode ? <JoinScreen roomCode={routeRoomCode} /> : <HomeScreen />;
  if (isStatesRoute) {
    screen = <StatesGallery />;
  } else if (isFrameRoute) {
    screen = Gallery ? <Gallery /> : <main className="scr" aria-busy="true" />;
  } else if (!roomState && screenError) {
    const kind = kindForCode(screenError.code);
    screen = (
      <StateScreen
        kind={kind}
        onHome={() => {
          // "home" on the taken-over page declines taking the seat back: the
          // page must not come back on every visit (app/reclaimOffer.ts)
          if (kind === "takenOver") {
            // the token a resume pushed out is dead as a seat token too
            if (storage.getReconnectToken() === storage.getReclaimToken()) storage.clearReconnectToken();
            storage.clearReclaimToken();
          }
          goHome();
        }}
        onRetry={() => {
          // "continue here": deliberately take the seat back — from another tab
          // of this browser (same token), or from the device that resumed it
          // by name (the token it pushed out reclaims the seat)
          if (kind === "takenOver" && (storage.getReclaimToken() || storage.getReconnectToken())) {
            void reconnect({ force: true, reclaim: true });
          } else if (kind === "takenOver") goHome();
          else if (kind === "outdated" || kind === "outdatedNew") window.location.reload();
          // the seat was kept (no answer in time): try it again
          else if (kind === "reconnectFailed" && storage.getReconnectToken()) void reconnect({ force: true });
          // the room ended while away: [새 방 만들기] opens a new one under the same name
          else if (kind === "roomGone") {
            const { nickname, avatarId } = useIdentity.getState();
            clearScreenError();
            if (nickname.trim()) {
              void useRoomStore
                .getState()
                .createRoom(nickname.trim(), { avatarKey: avatarId, themeId: useTheme.getState().theme });
            } else goHome();
          } else clearScreenError();
        }}
      />
    );
  } else if (!roomState && reconnecting) {
    // boot-time token reconnect: back into the room this device was sitting in
    screen = <StateScreen kind="reconnecting" onHome={goHome} onRetry={() => clearScreenError()} />;
  } else if (!roomState && !isKnownRoute) {
    screen = <StateScreen kind="notFound" onHome={goHome} onRetry={goHome} />;
  } else if (roomState?.phase === "lobby") {
    screen = <RoomScreen roomState={roomState} currentPlayerId={joinResult?.playerId ?? null} />;
  } else if (roomState?.phase === "game" && roomState.activeGame) {
    if (GameScreen) {
      screen = (
        <GameScreen
          roomState={roomState}
          privateState={privateGameState}
          currentPlayerId={joinResult?.playerId ?? null}
        />
      );
    } else {
      // its chunk is on the way (every listed game has a screen: games/assembly.test.ts)
      screen = loadingScreen;
    }
  } else if (roomState?.phase === "results") {
    // a game may draw its own results phase (chess, gomoku: final board, then the cards)
    screen = OwnResult ? (
      <OwnResult roomState={roomState} privateState={privateGameState} currentPlayerId={joinResult?.playerId ?? null} />
    ) : ownResultLoader ? (
      loadingScreen
    ) : (
      <ResultsScreen roomState={roomState} currentPlayerId={joinResult?.playerId ?? null} />
    );
  }

  return (
    <div className="app-shell">
      {screen}
      <Toast message={toast} onClose={clearToast} passive={roomState?.phase === "game"} />
    </div>
  );
};
