# OneShot — 프로젝트 개발 가이드

친구들이 한 파티 방에 모여 여러 술/파티 게임을 갈아끼우며 즐기는 **웹 우선 실시간 게임 허브**.
실제 제품 코드는 **`apps/oneshot/`** 안에만 있다. 루트의 다른 폴더/프로토타입은 배포 대상이 아니다.

> 이 문서는 **이 프로젝트의 규칙**이다. 새 화면·게임을 만들 때 반드시 따른다.
> 특히 **"두 테마(pop·arcade)와 두 언어(ko·en)가 항상 같이 동작해야 한다"** 는 게 핵심 불변식이다.
> 테마 id는 `pop`(밝음) · `arcade`(어둠) 둘뿐이다. 예전 `cyber`·`cozy`는 없어졌고, 저장된 값은 `cyber→arcade`, `cozy→pop`으로 옮겨진다.
> 디자인 원본은 `product/인계.md`, `product/project.json`(토큰·화면 명세)이다.
> 게임 화면은 전부 **게임 틀(`games/frame`)** 위에 있고(§4-D), 방 수준 기능(나가기·방장 넘기기·구경·이어하기·재촉/건너뛰기)은 **§9**에 있다.
> QA는 화면 단위 렌더 검사(§5)로 끝나지 않는다 — **§6 유저 여정 QA**를 반드시 함께 돈다.
> (화면 단위 QA만 반복하다 Enter=엉뚱한 버튼, URL≠실제 방, 초대 링크에 풀 홈 노출을 전부 놓친 전적이 있다.)

---

## 1. 실행 / 검증

```bash
# 새 머신: 의존성 설치 + .env 생성 (한 번)
bash apps/oneshot/setup.sh

# 개발 서버 (각각 별 터미널)
corepack pnpm --filter @oneshot/server dev   # http://localhost:2567
corepack pnpm --filter @oneshot/client dev   # http://localhost:5173 (점유 시 5174)

# 검증
corepack pnpm -r typecheck
corepack pnpm -r test                        # shared + client + server 유닛
corepack pnpm --filter @oneshot/client build # 클라이언트는 빌드까지 통과시킨다

# e2e (서버 2개가 떠 있어야 한다) — 파일 단위로 나눠서 돌린다
cd apps/oneshot/e2e && npx playwright test rummikub

# e2e를 믿을 만하게 돌리는 법: 빌드본을 빈 포트에 띄운다 (HMR 흔들림 없음, dev 서버와 안 겹침)
cd apps/oneshot/client && VITE_WS_URL=ws://127.0.0.1:2611 VITE_API_URL=http://127.0.0.1:2611 \
  VITE_PUBLIC_ORIGIN=http://127.0.0.1:5211 npx vite build --outDir /tmp/oneshot-dist --emptyOutDir
cd ../server && SERVER_PORT=2611 PUBLIC_ORIGIN=http://127.0.0.1:5211 CREATE_ROOM_LIMIT_PER_MIN=100000 JOIN_LIMIT_PER_MIN=100000 ROOM_MISS_LIMIT_PER_MIN=100000 npx tsx src/index.ts &
cd ../client && npx vite preview --outDir /tmp/oneshot-dist --port 5211 --strictPort --host 127.0.0.1 &
cd ../e2e && E2E_BASE_URL=http://127.0.0.1:5211 npx playwright test tests/room-host.spec.ts
```

- pnpm은 `corepack pnpm`으로 호출한다(전역 pnpm 없을 수 있음).
- **pnpm 명령은 `apps/oneshot/` 안에서 실행한다.** workspace 루트가 여기다(리포 루트 아님). 리포 루트에서 돌리면 `vitest: command not found`로 실패한다.
- `.env`는 git-ignored다. `setup.sh`가 `*/.env.example`에서 생성한다.
- **모든 상태/에러 페이지는 `/_states` 라우트에서 한눈에 미리볼 수 있다.** 게임 틀은 `/_frame?n=8&turn=1&host=1&wait=off…`로 가짜 플레이어와 함께 띄운다(`games/frame/README.md`).
- `--outDir`을 따로 주는 이유: `client/dist`는 서버가 정적 서빙하는 배포 산출물이라, 테스트용 주소가 박힌 빌드로 덮지 않는다.
- 서버 코드를 고쳤으면 `tsx src/index.ts`(watch 아님)를 다시 띄운다. 클라이언트를 고쳤으면 다시 빌드한다 — **e2e가 도는 중에 빌드하면 그 스펙이 깨진다.**
- **토큰·아이콘은 손으로 치지 않고 생성한다.** `product/project.json`의 토큰이나 아이콘 목록이 바뀌면 `apps/oneshot/client`에서
  `node scripts/gen-tokens.mjs`(→ `src/design/tokens.generated.css`) · `node scripts/gen-icons.mjs`(→ `src/ui/icons.generated.ts`)를 다시 돌린다.
- **방 코드 길이는 서버 `ROOM_CODE_LENGTH`와 클라이언트 `VITE_ROOM_CODE_LENGTH`가 같아야 한다**(디자인 기준 4칸). 어긋나면 코드 칸에 코드를 다 넣을 수 없다.
- 글꼴은 `@fontsource/*`로 직접 서빙한다(Do Hyeon · Gothic A1 · IBM Plex Sans KR · Archivo Black · Press Start 2P). 외부 글꼴 CDN을 쓰지 않는다.
  제목 글꼴(Do Hyeon)만 기본 CSS에 들어가고, 본문·숫자 글꼴은 **테마별 CSS**(`client/src/theme/fonts.<theme>.ts`)다. 빌드본은 `<head>`의 부트 스크립트(`vite.config.ts`의 `themeFontBoot`)가 지금 테마 것만 건다 — 글꼴·굵기를 바꾸면 그 두 파일을 고친다.
- **본문 글꼴의 굵은 굵기는 방에 들어간 뒤에 받는다.** `client/src/theme/fonts.<theme>.bold.ts`가 그 테마의 본문 700을 import하고, App이 방에 들어가면 `loadBoldFonts()`(`theme/fonts.ts`)를 한 번 불러 그때부터 테마를 바꿔도 굵은 굵기까지 건다.
  홈·참여 화면은 굵은 글자가 버튼 라벨 두 개뿐이라 첫 화면 글꼴 전송량에서 뺐다. 굵기를 새로 쓰는 홈 화면 문구를 만들면 이 분리를 다시 본다.
- **성능 가드레일**: 빌드를 띄운 상태에서(위 e2e 레시피) `cd apps/oneshot/e2e && E2E_BASE_URL=… npx playwright test perf --project=mobile-chrome` —
  흐르는 시계 한 번에 컴포넌트 3개 이하, 루프 드래그 포인터 이동당 커밋 0.3 이하·커밋당 컴포넌트 10 이하, 홈 화면 글꼴 전송 175 KB 이하를 단언한다(시간·FCP/LCP는 `PERF {...}`로 기록만).
  번들 크기는 `node apps/oneshot/client/scripts/size-budget.mjs <빌드 폴더>`(gzip: 진입 JS 79 KB · vendor 120 · 진입 CSS 45 · 테마 글꼴 CSS 16 · 게임 청크 각 12, 넘으면 종료 코드 1).
  둘 다 `pnpm test`에 들어 있지 않다 — 화면·의존성·글꼴을 바꾸면 직접 돌린다. 틀의 `Seat`·`PlayerDisplay`·`Sheet`는 memo라 넘기는 props(콜백·배열)를 안정적으로 유지하고, 1초마다 바뀌는 시계는 잎 컴포넌트(`useCountdown`을 쓰는 작은 컴포넌트)에서만 돈다.
- **⚠️ e2e 전체를 한 번에 돌리지 마라.** 서버가 방 생성을 **분당 30개**로 제한하는데
  (`createRoomLimiter`, `server/src/app.ts` — **접속 주소별**, 로컬은 전부 127.0.0.1이라 한 통) 전체 스위트는 그보다 훨씬 많이 만든다 → 관계없는 스펙들이
  로비 대신 `SYS//ERR` 화면을 만나 무더기로 실패한다. 운영 서버에는 우회가 없지만,
  **테스트 서버는 `CREATE_ROOM_LIMIT_PER_MIN=100000 JOIN_LIMIT_PER_MIN=100000 ROOM_MISS_LIMIT_PER_MIN=100000`으로 띄우면 제한이 풀린다** — 그때는 간격 없이 파일 단위로 돌린다.
  입장(`/matchmake/*`)에도 접속 주소별 제한이 있다: 모든 입장 요청 분당 600(`JOIN_LIMIT_PER_MIN`), **없는 방 코드로 입장·미리보기 분당 30**(`ROOM_MISS_LIMIT_PER_MIN`, 코드 훑기 방지), 본문 16 KB.
  제한을 안 푼 서버(dev 서버 등)에서는 **파일 단위로, 사이에 ~70초를 두고** 돌려야 신뢰할 수 있는 신호가 나온다.
- e2e는 Pixel 7(`mobile-chrome`)과 데스크톱(`desktop-chrome`) 두 프로젝트로 돈다. 데스크톱 뷰포트(1280)는 **넓은 화면 구간**이라
  로비 도크가 없고 플레이어가 레일·둘러앉기로 바뀐다 — 폰 전용 배치를 단언하는 여정은 컨텍스트에 뷰포트를 직접 준다.
- 배포·환경변수·아키텍처 개요는 루트 [`README.md`](./README.md)에 있다.

---

## 2. 아키텍처 지도

| 영역 | 위치 |
|---|---|
| 디자인 토큰(생성물) | `client/src/design/tokens.generated.css` ← `client/scripts/gen-tokens.mjs` ← `product/project.json` |
| 토큰 파생값·문서 기본값·전역 리셋 | `client/src/design/base.css` (`--shadow-raised` 등 파생값, `body` 기본값, `box-sizing`, `.scr`·`.app-shell`) |
| 공용 UI 키트(컴포넌트 + CSS) | `client/src/ui/kit.tsx` + `client/src/design/kit.css` (`Button`·`IconButton`·`Chip`·`TextField`·`CodeField`·`Stepper`·`Segmented`·`Toggle`·`Avatar`·`PlayerSeat`·`TopBar`·`GameCard`·`Sheet`·`ConfirmDialog`·`Toast`·`Banner`·`Icon`) |
| UI 아이콘·게임 글리프(생성물) | `client/src/ui/icons.generated.ts` ← `client/scripts/gen-icons.mjs` (팝=Phosphor, 아케이드=Pixelarticons, 인라인 SVG) |
| 허브 화면 레이아웃 CSS (`.scr--home/join/lobby/results/state`) | `client/src/app/hub.css` |
| 허브 화면 | `client/src/lobby/HomeScreen.tsx`·`JoinScreen.tsx`(이어하기·구경 입장), `client/src/room/RoomScreen.tsx`(로비)·`GamePicker.tsx`·`GameDetailSheet.tsx`·`Invite.tsx`·`ResultsScreen.tsx`, 게임 표시 문구 헬퍼 `room/gameInfo.ts` |
| **방 메뉴·멤버 헬퍼** | `client/src/room/RoomMenu.tsx`(⋯ 메뉴: 방장 넘기기·방 닫기·이번 판은 구경·방 나가기·설정 — 로비·결과 공용, `leaveBodyFor`) · `client/src/room/members.ts`(`allMembers`·`memberOf`·`isWatching`·`isActingHost`·`successorOf`, 이름·얼굴 `faceOf`(좌석→관전자→떠난 사람→기권 순)·`playerName`·결과 줄 `rowFace`) — §9. 끊김은 `connectionStatus !== "online"`이다(상태는 `online`·`reconnecting` 둘뿐) |
| 방 상태 저장소·전송 | `client/src/app/useRoomStore.ts`(서버 이벤트 → 상태·토스트·상태 페이지, `leaveRoom`/`leave`, 주소창 동기화) · `client/src/app/seatLoop.ts`(자리 되찾기 루프 하나 — 켤 때·끊겼을 때 공용) · `client/src/transport/ColyseusRoomTransport.ts`(입장 두 단계·시간 제한·`leaving` 표시) · `client/src/transport/closeCodes.ts`(닫힘 코드 → 할 일) · `client/src/app/roomSummary.ts`(참여 전 방 미리보기 API, 모양은 shared `RoomSummary`) |
| 설정 시트 | `client/src/ui/SettingsSheet.tsx` (`SettingsModal`, 게임 화면도 이걸 쓴다) |
| **게임 틀(공용 게임 화면 껍데기)** | `client/src/games/frame/` (`GameFrame`·`PlayerDisplay`·`Seat`/`StageSeat`·`SetupFrame`(설정 단계 전체: 상태 줄·무대·[시작] 도크와 잠금)·`RoundResult`·`ResultRow`/`markEnds`(`resultRow.tsx`, 결과 화면도 쓰는 가벼운 모듈)·`FitBox`·`useHandCover`/`HandCover`·`WatchView`(실시간 순위 + 남의 판 보기)·`race.tsx`(`ElapsedChip`·`formatElapsed`·`RaceFinishBlock`/`RaceFinishChip`, 경주 게임 공용)·`PlayerChip`(상단바 칩)·줄 표시(`Seat shape="mini"`)·`notify()`(토스트 한 줄)·`useServerSkew()`(서버 시계 보정), CSS `frame.css`, 사용법 `README.md`, 미리보기 `/_frame`). **13개 게임 전부 이 틀 위에 있다** |
| 게임별 화면·CSS | `client/src/games/<id>/` (`<Id>GameScreen.tsx` + `<id>.css`, `main.tsx`에서 `frame.css` 아래에 import). 손패 게임 공용 부품 `games/hand/`(`handKit.tsx`·`hand.css`), 비밀 카드 `games/secret/`, 1:1 대국 공용 `games/duel/`(체스·오목: 제안 칩·⋯ 요청 훅 `useDuelRequests`·플레이어 줄 `DuelPlayerBar`·로비 카드 `DuelLobbyCard`·결과 `DuelResult`), 로비 옵션 카드 껍데기 `games/lobbySetup.tsx`(`LobbySetupCard`·`SetupGroup`·`SetupLine`, CSS `lobbySetup.css`). **게임 폴더끼리는 import하지 않는다**(공용은 `frame/`·`duel/`·`hand/`·`secret/`·`games/` 최상위 파일, `games/assembly.test.ts`가 막는다) |
| 테마 시스템 | `client/src/theme/index.ts` (`THEMES`, `useTheme`, `normalizeThemeId`) |
| 다국어 | `client/src/i18n/index.ts` (`useT`, `fmt`, `gameTitle`, `gameRules`) |
| 아바타 | `client/src/design/avatars.ts`(캐릭터 01~10 + 빈자리 00, 옛 키 매핑) + `public/themes/<theme>/avatars/` |
| 게임 표시 메타 | `client/src/design/games.ts` (`gameMeta`, `GAME_ORDER`, `ADULT_GAMES`, `gameThumb`, `GAME_THUMB_IDS`) — 전부 매니페스트에서 나온다(직접 적지 않는다) |
| **게임 매니페스트** | 게임마다 `client/src/games/<dir>/manifest.ts`(화면·결과 화면·로비 옵션 카드·결과 문구 로더, 기억한 옵션, 대체 글자, 19+, 굵게 쓸 방법 줄, 썸네일 여부, **필수 `layout.focus`**(플레이어 표시를 정한다, §3-9), 타입은 `games/manifest.ts`) + **목록 하나** `games/manifests.ts`(`GAME_MANIFESTS`, 표시 순서). `games/registry.tsx`는 이걸 읽어 청크를 받고(`useLoaded`·`preloadGameScreens`) `selectGameMessage`·`GameLobbySetup`을 만든다. `games/assembly.test.ts`가 판매 중인 게임마다 매니페스트·화면·글리프(두 테마)·썸네일·문구·CSS import를 확인한다 |
| 전체화면 | `client/src/ui/useFullscreen.ts` (`useAutoFullscreen`, `useFullscreenPref`) — 터치 기기에서만 자동 진입 |
| 스크롤 없는 레이아웃 fit | `client/src/games/rummikub/fit.ts` (`useFitTarget`, `useFitHand/Board/Rail`) — §8 |
| 상태/에러 페이지 | `client/src/ui/states.tsx` (`StateScreen`, `StateKind`) + `ui/StatusScreen.tsx` |
| 화면 켜두기 | `client/src/ui/useWakeLock.ts` (게임 중 Wake Lock, 미지원 기기는 설정 줄 자체가 없음) |
| 닉네임 한 줄 표시 | `ui/kit.tsx`의 `NickText` — 긴 이름은 말줄임하되 서버가 붙인 중복 번호("민수2")는 끝에 남긴다. 로비 좌석·게임 좌석·결과 행이 쓴다. 닉네임을 새로 그릴 때도 이걸 쓴다 |
| 가상 키보드 | `client/src/ui/useKeyboardInset.ts` — 입력칸에 포커스가 가면 그 칸과 다음 버튼이 보이게 스크롤하고, 아래 시트는 `--kb-inset`만큼 올린다 |
| 한국어 조사 | `shared/src/josa.ts`(`josa`·`fillTemplate`) — `fmt`의 `{name:이/가}` 토큰이 쓴다. 왕게임 미션 템플릿도 같은 토큰이다 |
| 화면 라우팅 | `client/src/app/App.tsx` (게임 phase면 매니페스트의 `screen`을 `useLoaded`로 받아 자동 렌더, 방에 들어오면 전부 미리 받음. `/_frame` 미리보기도 따로 받는 청크) |
| 서버 게임 규칙 | `server/src/games/<id>/`, 계약은 `server/src/games/GameModule.ts`, 등록은 `server/src/games/registry.ts`(카탈로그 `status: "available"`인 게임만 시작된다), **종료 투표는 방 수준**(`server/src/games/endVote.ts`의 `TableEndVote`, 방 메시지 `room:proposeEnd`/`room:voteEnd`, 게임은 `endVote` 훅만 — §4-B), 1:1 대국의 제안·무르기·접속 끊김 승 청구는 `games/duelOffers.ts`의 `DuelOffers` 하나(체스·오목), 올아웃·업스테이지의 "낼 수 있나" 판정은 `shared/src/games/alloutRules.ts`·`upstageRules.ts`(서버·클라이언트 공용), 루프 큰 문제는 `games/loop/loopPool.ts`가 워커 스레드에서 미리 만든다 |
| 서버 테스트 공용 | `server/tests/helpers/`(`players.ts`: `makePlayers(n, prefix?, first?)` · `act`/`actAs(hostId)` — 모듈 테스트의 좌석·액션 · `room.ts`: `createRoomHarness`/`joinRoom`/`sendAction`/`startRoomGame`/`lastErrorCode` · `vote.ts`: `tableVote`) — 새 테스트는 이걸 쓰고 사본을 만들지 않는다. **모든 게임 공통 규약은 `server/tests/Conformance.test.ts`**(봇이 끝까지 두기 · 단계마다 나감/추방/끊김/복귀 · 유령 id · 최소 인원 · 투표 재판정 · 메시지 크기·횟수 예산) |
| 서버 방(멤버·방장·관전·이어하기·건너뛰기) | `server/src/rooms/PartyRoomCore.ts`(규칙, 테스트 `server/tests/RoomFeatures.test.ts`·`TurnTimers.test.ts`) · `PartyRoom.ts`(Colyseus 접착) · `RoomRegistry.ts`(미리보기 요약) — §9 |
| 프로토콜 | `shared/src/protocol/messages.ts`(메시지·`RoomNotice`·`CLOSE_CODES`) · `protocol/errors.ts`(`ErrorCode`) · `schema/domain.ts`(`PartyRoomState`·`StartBlock`·`TurnWait`·`AVATAR_IDS`) |
| 서버 진입점·보안 | `server/src/app.ts`(`createOneshotServer`: helmet·**CSP**·compression·rate-limit·CORS·정적 서빙) + `server/src/index.ts`(기동·SIGTERM 처리), env는 `server/src/config/env.ts`. CSP는 `self` + Cloudflare 분석 비콘(`static.cloudflareinsights.com` 스크립트, `cloudflareinsights.com` 전송)만 허용한다 — 다른 외부 스크립트·글꼴·이미지·API 호스트를 쓰려면 여기 지시어부터 고친다(안 고치면 운영에서만 조용히 막힌다). 캐시: `/assets/*`(해시 파일)만 1년 immutable, 그 밖의 정적 파일은 1시간 |
| 서버 경계(실제 소켓) 규칙 | `server/src/rooms/PartyRoom.ts` — 방은 `POST /api/rooms`로만 생긴다(WS 생성 거부, 서버가 예약한 코드만) · 방 코드 없는 입장 거부 · **프로토콜 4 미만 클라이언트 거부(`CLIENT_OUTDATED`, 4010)** · 한 자리에 소켓 하나(같은 토큰의 두 번째 접속이 오면 옛 소켓을 `takenOver` 4103으로 닫는다) · 닫힘 코드는 shared `CLOSE_CODES` 표 하나(§9-8b) · 서버가 꺼질 때 `onBeforeShutdown`이 전원을 `serverRestart` 4105로 닫는다 · 아무도 앉지 않은 방은 60초 뒤 닫힌다(`NEVER_JOINED_ROOM_TTL_MS`, 한 번이라도 앉았으면 `EMPTY_ROOM_TTL_SECONDS`) · `hello`도 제한 · Colyseus 채널 조회는 프로토타입 없는 맵 · 거절된 입장은 빈 방 타이머를 끄지 않는다. Colyseus가 Express보다 먼저 받는 `/matchmake/*`는 `server/src/rooms/matchmakeGuard.ts`가 앞에서 막는다(같은 trust proxy·접속 주소, 입장 분당 600 · 없는 방 분당 30 · 본문 16 KB). 접속 주소는 `server/src/core/clientIp.ts`(Cloudflare에서 온 요청일 때만 `CF-Connecting-IP`를 믿는다). **이 경계는 가짜 emitter가 아니라 실제 서버·소켓으로 시험한다**: `server/tests/ServerBoundary.test.ts` |
| 게임 카탈로그 / 타입 | `shared/src/games/catalog.ts` (`gameCatalog`), `shared/src/schema/domain.ts` (`GameId`) |

**테마는 최상위 개념이다.** 토큰은 `tokens.generated.css`의 `[data-theme="pop"]` · `[data-theme="arcade"]` 두 블록으로 정의된다
(`pop.bg/default` → `[data-theme="pop"] { --bg-default: … }`, 접두어는 블록으로, `/`는 `-`로). `<html data-theme="...">` 한 줄로 전체가 바뀐다.
두 테마는 **의미 토큰 이름·컴포넌트·DOM이 완전히 같고**, 원시 값과 아이콘 세트(팝=Phosphor, 아케이드=Pixelarticons)만 다르다.
기본 테마는 `pop`이다.

**화면은 전부 새 키트 위에 있다.** 허브 화면(홈·참여·로비·고르기·상세·설정·결과·상태)은 `ui/kit.tsx`(`.ui-*`)로,
게임 화면 13개(왕게임·업스테이지·올아웃·타일·스도쿠·루프·체스·오목·주사위·룰렛·스톱워치·라이어·바보 라이어)는 게임 틀(`games/frame`, `.gf-*`) 위에서
무대와 내 비밀 칸만 직접 그린다. 예전 테마의 원자·토큰(`.btn`·`.modal`·`--ink` 등)은 지워졌다.

---

## 3. ⚠️ 테마·다국어 핵심 규칙 (모든 UI 코드에 적용)

1. **색·폰트·간격·라운드를 하드코딩하지 않는다.** 항상 생성된 의미 토큰을 쓴다.
   - 색: `var(--text-primary)` / `--text-muted` / `--text-disabled` / `--bg-default` / `--bg-raised` / `--bg-subtle` /
     `--accent-default` / `--highlight-default` / `--me-default` / `--status-error|warning|success`(+`-subtle`)
   - 테두리: `var(--border-width) solid var(--border-default)` (팝의 버튼·차례 칸은 이 테두리가 대비를 만든다 — 빼면 기준 미달)
   - 글꼴: `var(--type-display-family)`(제목) / `--type-body-family`(본문) / `--type-numeral-family`(숫자·방 코드)
   - 간격·크기: `--space-inline|control|block|section`, `--space-page-sm|md|lg`, `--size-touch`(44), `--size-control-sm|md|lg`
   - 그림자: `var(--shadow-raised)` / `--shadow-pressed` (팝=단단한 4px 그림자, 아케이드=파란 글로우. `base.css`가 토큰으로 조립)
   - ❌ `color: #ff5da2` / `border-radius: 12px` 같은 리터럴 금지. 원시 토큰(`--color-pink-400`)도 화면 CSS에서 직접 쓰지 않는다
     (테마마다 이름이 달라 한쪽에서 비어 버린다). `client/src/design/design.test.ts`가 색 리터럴과 정의 안 된 토큰을 잡는다.
   - `text/disabled`(비활성 컨트롤)와 `text/dimmed`(낼 수 없는 카드, 4.5:1 이상)는 역할이 다르니 섞지 않는다.

2. **화면 레이아웃은 고유 루트 클래스 `.scr--<name>` 로 스코프한다.** 화면은 한 번에 하나만 마운트되므로
   `.shell`, `.topbar` 같은 이름을 화면마다 다르게 쓰면 충돌한다 → 반드시 `.scr--foo .xxx` 식으로 감싼다.
   공용 컴포넌트는 `ui/kit.tsx`의 것을 **그대로 재사용**한다(클래스는 `.ui-*`). 화면 CSS는 배치만 하고, 생김새는 키트와 토큰이 정한다.
   게임 화면의 루트는 `GameFrame`이 그리고(`className="scr--foo"`를 넘긴다), 크기별 배치는 미디어쿼리 대신 `.gf[data-band="phone|landscape|tablet|wide"]`로 건다.
   예전 원자(`.btn`, `.field`, `.glyph`, `.modal`, `.readout`)와 예전 토큰(`--ink`, `--line`, `--accent`)은 지워졌다 — 쓰면 스타일이 안 걸린다.

3. **두 테마는 같은 DOM·같은 CSS 규칙을 쓴다.** 차이는 토큰 값이 만든다(팝=둥근 모서리·검정 테두리·단단한 그림자,
   아케이드=각진 모서리·파란 테두리·글로우·픽셀 아이콘). 테마별 셀렉터(`[data-theme="arcade"] .foo`)는
   토큰으로 표현할 수 없는 것(예: `image-rendering: pixelated`)에만 쓴다.
   - 새 화면을 만들면 **반드시 pop·arcade 둘 다 스크린샷으로 확인**한다. 한쪽만 보고 끝내면 다른 쪽이 깨진다.
   - 한국어 줄바꿈은 `word-break: keep-all`(문서 기본값, `base.css`)이다. 글자 단위로 끊기게 덮어쓰지 않는다.

4. **사용자 노출 텍스트를 JSX/마크업에 하드코딩하지 않는다.** `i18n/index.ts`의 `ko`/`en` dict에 키를 추가하고
   `const t = useT(); t("my.key")` 로 쓴다. 게임 이름은 `gameTitle(lang,id,fallback)`, 카드·상세 시트 문구는 `room/gameInfo.ts`(`gameMetaLine`·`gameHowto` 등)가 `gametime.<id>`·`howto.<id>.N` 키를 읽는다. 게임마다 붙이던 한 줄 꼬리표(`gamestyle`)는 없앴다 — 카드는 이름·인원·시간만 보여 준다.
   - 값이 들어가는 문구는 `fmt(t("lobby.players"), { n })`처럼 `{이름}` 자리표시를 쓴다. 한국어 조사는 자리표시 안에 쌍으로 적는다: `{name:이/가}` · `{game:은/는}` — `fmt`가 들어온 값의 받침을 보고 고른다(`shared/src/josa.ts`). 자리표시 뒤에 조사를 직접 붙여 쓰지 않는다("1번와 2번는"이 그렇게 나왔다).
   - **문구는 적을수록 좋다**(`product/_work/copy/rules.md`): 화면이 이미 보여 주는 걸 말로 반복하는 캡션, 사용법·안심 문구,
     마케팅 문장은 넣지 않는다. 잠긴 이유·오류와 해결 방법·되돌릴 수 없는 결과는 남긴다.
   - HUD 영문 플레이버 같은 장식 문구는 만들지 않는다.
   - **서버가 보내는 문장을 화면에 그대로 쓰지 않는다 — 한국어뿐이다.** 오류는 `error.<CODE>` 키로(`useRoomStore`의 `errorText`),
     방 알림은 `notice.*` 키로, 결과 문구는 게임 매니페스트의 `resultView`(`games/<dir>/results.ts`)가 공개 상태에서 직접 만든다. 서버의 `result.summary`는 화면에 쓰지 않는다.
   - 코드에서 직접 조사를 골라야 하면 `josa(word, "이/가")`(공유 헬퍼)를 쓴다. 숫자·영문 이름도 읽는 소리로 고른다. 영어 문구에는 `{n?player|players}`로 단·복수를 적는다.
   - **ko 화면 문구는 명사형으로 끝낸다**("방장 시작 대기", "코드 복사됨", "닉네임 필요"). `-요/-세요/-주세요` 문장은 룰 시트(`*.rules.p*`)에만 쓴다. 확인 창 제목만 질문형을 허용한다.

5. **플레이어 아이콘은 `<Avatar avatarKey={p.avatarKey} />`(키트) 로 그린다.** 게임 좌석은 틀의 `Seat`가 그린다.
   캐릭터는 10종(`01`~`10`) + 빈자리(`00`)이고 **보는 사람의 테마**로 그려진다(팝=스티커, 아케이드=32px 픽셀 + `image-rendering: pixelated`).
   캐릭터 뒤는 중립 바탕이고 캐릭터 색이 곧 그 사람 색이다. 직접 `<img>` 하드코딩 금지.
   - **방장 표시는 깃발**이다(`PlayerSeat`의 `host`). 임시 방장은 깃발 + '임시'. 왕관은 왕게임의 왕에게만 쓴다.
   - **한 방 안에서 캐릭터는 겹치지 않는다(10명까지).** 서버가 입장 때 배정한다(`PartyRoomCore.assignAvatarKey`):
     고른 캐릭터가 비어 있으면 그것, 아니면 남은 것. 11명째부터만 겹친다. 그래서 **화면은 `identity.avatarId`가 아니라
     방 상태의 `avatarKey`를 그린다.** 설정 시트는 남이 쓰는 캐릭터를 비활성으로 보여 준다. 빈자리는 `<Avatar empty />`(00).

6. **에러/상태 화면은 새로 만들지 말고 `states.tsx`를 쓴다.** 새 상태가 필요하면 `StateKind`에 추가하고
   `PRESETS`에 한 항목(아이콘/색/i18n 키/액션)만 넣는다. 자동으로 두 테마·`/_states`에 반영된다.

7. **게임은 테마 위에 "얹는다".** 테마는 배경·셸·디자인 토큰을 제공하고, 게임은 그 위에서 토큰만 써서 그린다.
   → **게임을 테마별로 두 번 만들지 않는다.** 한 번 만들고 토큰/오버라이드로 두 테마가 따라오게 한다.

8. **모달은 키트의 `Sheet`/`ConfirmDialog`만 쓴다(직접 만들지 않는다).** `Sheet`는 폰에서 아래 시트, 600px부터 가운데 모달,
   `variant="side"`는 1180px부터 오른쪽 패널이다. `max-height: 92svh` + 본문만 스크롤 + 머리/꼬리 고정이 내장돼 있어
   **내용이 길어도 확인 버튼이 화면 밖으로 나가지 않는다**(직접 짠 모달에서 실제로 터졌던 버그). Esc로 닫힌다.
   게임 화면의 룰·설정·전체 목록·좌석 메뉴·나가기 확인은 틀이 이미 `Sheet`로 갖고 있다 — 게임이 다시 만들지 않는다.
   - **그리고 "무엇을 모달로 만들지"가 더 중요하다: 여러 사람의 응답을 기다리는 상태(투표·대기)는 모달 금지.**
     모달은 "지금 이 사람의 결정"에만 쓴다(색 고르기·추방 확인). 투표를 모달로 덮으면 **무응답자 한 명이
     전원의 보드를 잠근다** — 실제로 올아웃·업스테이지 종료투표가 그랬고, 논블로킹 칩으로 전환했다.
     지금은 틀의 `endVote` 밴드(`.gf-vote`)와 `offer` 슬롯(무승부·무르기 제안)이 그 자리다. 열려 있는 동안 보드가 조작 가능한지 `elementFromPoint`로 확인한다.

9. **모바일/태블릿도 완료 기준이다.** 데스크톱만 보고 끝내지 않는다.
   - **크기 구간**(`games/frame/layout.ts`의 `bandFor`): 세로 폰 < 600 · 가로 폰(높이 < 500) · 태블릿 600~1199 · 넓은 화면 ≥ 1200
     (로비의 고르기 인라인만 1180부터). 넓은 화면은 폰을 늘린 배치가 아니라 열을 다시 놓는다.
   - 화면 루트는 `100svh`(주소창 대응). **허브 화면은 페이지가 세로로 스크롤해도 되고, 게임 화면은 스크롤하지 않는다(§8).**
   - **터치 타깃 ≥ 44px**(`--size-touch`). 예외는 타일·스도쿠·오목 보드 칸뿐이고, 대신 탭으로 고르기를 둔다.
     줄여서 44px 밑으로 내려가느니 **시트로 옮긴다**(왕게임 가로 폰 12명 이상의 번호 키패드 시트 `king-pad`가 선례).
   - **스코프된 툴바 안에 `position:fixed` 요소를 넣지 않는다.** 부모 밖으로 튀어나가 다른 버튼과 겹친다. 언어·테마 전환은 설정 시트 하나로 통일.
   - **1차 액션은 틀의 도크(`ActionDock`)에 둔다.** 손패가 길어져도 도크는 밀리지 않는다. 내 행동이 없으면 도크를 `null`로 접고 이유는 상태 줄이 말한다.
   - **플레이 화면은 인원과 상관없이 혼자 할 때처럼 크다**(소유자 결정). 플레이어 표시는 매니페스트의 `layout.focus`가 정한다(`games/frame/README.md` §3):
     `board`(스도쿠·루프·스톱워치) = 폰·가로 폰에서 다른 사람들은 **상단바 칩 하나**(`.gf-chip`, 44px, 누르면 전체 목록 시트 — 진행·방장 좌석 메뉴는 거기),
     `table`(업스테이지·올아웃) = 세로 폰에서 **상대만 한 줄**(`.gf-players--line`, 44px 칸, 나는 빠지고 차례인 사람은 늘 보인다),
     `seats`(왕게임·라이어) = 인원표, `stage`(주사위·룰렛)·`duel`(체스·오목) = 게임이 직접. 2명용 마주 보기(`duo`)는 없다 — 2명도 3~6명과 같다.
     폰에서 주 플레이 요소(`[data-gf-main]`)는 2명·8명에서도 혼자일 때의 95% 이상이다(`e2e/tests/frame-solo-size.spec.ts`). 커지는 건 끝내기 투표 띠(44px)뿐이다.
   - **한 줄에 몇 개 들어가는지는 재서 정한다.** 업스테이지 손패는 "한 줄 7묶음"을 가정했다가 2열 레일 옆(가로 폰 8명)에서 58px 넘쳐
     옆으로 스크롤됐다. 지금은 손패 폭을 `ResizeObserver`로 재서 줄당 묶음 수를 정한다(`UpstageCards.tsx`의 `HandStacks`).
   - **보조 트리거(설정 등)는 긴 라벨 대신 통용 아이콘 하나**로 둔다(설정=톱니바퀴). 라벨은 `aria-label`/`title`로 남기고
     버튼은 44px 이상. 라벨 텍스트에 의존하면 언어·테마마다 폭이 달라져 레이아웃이 흔들린다.

10. **게임마다 인게임 `?` 도움말이 있다 — 틀이 단다.** `GameFrame`의 상단바 `?`가 룰 시트를 열고, 내용은 i18n의
    `howto.<id>.1~3`(3줄 요약) + `gamehint.<id>`(반직관 규칙 한 줄) + `<id>.rules.p1..pN`(전체)에서 읽는다. 게임은 **문구만 ko·en으로 채운다.**
    핵심 반(反)직관 규칙(예: "낮은 숫자가 강함")은 도움말뿐 아니라 플레이 화면에도 상시 노출한다.

11. **⚠️ 테마는 "겉"만 바꾼다 — 기능은 두 테마가 항상 동일하다.** 디자인·이팩트·배치는 달라도 되지만
    **기능·정보·인터랙션은 완전히 같아야 한다.** 실제로 예전 밝은 테마에서 홈 게임 라이브러리 전체가 `display:none`이라
    "그 테마 유저는 어떤 게임이 있는지 볼 수조차 없는" 상태로 배포된 적이 있다.
    - ❌ **한 테마에서 기능 블록을 통째로 `display: none` 하지 않는다.** 테마 오버라이드의 `display:none`은
      **순수 장식**에만 허용된다. 정보·버튼·목록에 쓰면 그건 기능 삭제다. 새 키트·허브 CSS에는 테마별 `display:none`이 하나도 없다.
    - 레이아웃이 안 맞으면 **숨기지 말고 옮긴다** — 위치·크기·스타일을 바꿔 그 테마에 맞게 다시 배치한다.
    - 반대 방향도 같다: 한 테마에만 있는 버튼/정보를 새로 만들지 않는다. 새 기능은 **양쪽 테마에 동시에** 들어간다.
    - 테마별로 달라도 되는 것: 색·폰트·라운드·그림자·움직임(`--motion-easing`: 팝=스프링, 아케이드=`steps(4)`)·아이콘 세트.
    - 셀프 체크: `grep -n 'display: *none' client/src/design/*.css client/src/app/*.css` → `[data-theme=…]`가 붙은 각 히트가
      **장식인지 기능인지** 하나씩 확인한다. 그리고 두 테마에서 요소 개수를 세어 비교한다(아래 QA 레시피).
    - **블록 단위로 숨기지 말고 행/라벨 단위로 갈라낸다.** 실제로 6개 게임이 밝은 테마에서 상단 `.readout`을
      통째로 숨겼는데, 그 안에 **방 코드와 게임 정보(라이어 수·덱 구성)** 가 같이 들어 있었다.
      장식 플레이버 행만 숨기고 정보 행은 남긴다. HUD 라벨(`SECTOR_ID:` 등)은 `.readout__lbl`로
      감싸져 있어 라벨만 숨기고 값(`#CODE`)은 보여 줬다. 지금은 틀의 상단바가 방 코드·라운드·19+ 칩을 어떤 크기에서도 남긴다.
    - **크기 때문에 줄이는 것도 같은 규칙이다.** 폰에서 방장의 설정 단계는 룰 3줄 미리보기를 접지만(옵션이 무대를 다 쓴다),
      전체 규칙은 상단바 `?`로 한 탭 거리에 늘 있다(설정 카드에는 링크를 달지 않는다 — 카드 머리의 ✕가 로비로 돌아가는 길이다).
      접을 때는 **그 정보로 가는 길**을 반드시 남긴다.

12. **"눌릴 것처럼 생긴 건 실제로 눌려야 한다"(죽은 UI 금지).** 목록·카드·토글이 선택 가능해 보이면 실제 상태를 가져야 한다.
    - **기본 선택을 하드코딩하지 않는다.** `i === 0 ? "is-active" : ""` 같은 장식용 활성 표시는 금지 —
      "하나가 켜져 있는데 나머지는 눌러도 반응 없음"이 가장 나쁜 경험이다. 상태가 없으면 **아무것도 선택하지 않은 상태**로 시작한다.
    - 선택 가능한 행은 `<div>`가 아니라 `<button>`으로 만들고 `aria-expanded`/`aria-pressed`를 준다.
    - 펼침 패널은 오버레이가 아니라 **흐름(in-flow)** 에 넣어 아래 항목이 밀리게 한다(모바일에서 잘리지 않는다).

13. **장식은 클릭을 먹지 않는다 — `pointer-events: none` 필수.** 예전 테마의 코너 브래킷·스캔라인·비네트·글로우처럼
    `position: fixed/absolute`로 화면 위에 덮이는 요소는 **전부** `pointer-events: none`이어야 한다.
    (지금 테마에는 전체 화면 장식이 없다. 규칙은 새 장식을 만들 때 그대로 적용된다.)
    실제로 `.corner`에 이게 빠져 있어 **네 모서리 42×42 영역이 모든 화면에서 클릭을 삼켰고**, 그 자리에 놓인
    타일 게임의 덱 버튼이 아예 안 눌렸다.
    - 화면 **모서리·가장자리에 1차 액션**(뽑기·확인·나가기)을 두면 반드시 **실제로 눌리는지** 확인한다.
    - 증상: Playwright 클릭 로그에 `<span class="corner…"> intercepts pointer events`. 눈으로는 절대 안 보인다.
    - 셀프 체크: `grep -n 'position: *fixed' client/src/design/*.css client/src/app/*.css` → 장식인 히트에 `pointer-events: none`이 있는지
      (스크림·토스트처럼 눌려야 하는 것은 예외).

14. **기기 게이트(회전 안내 등)에는 반드시 탈출구를 둔다.** `(orientation: portrait)` 하나만 보고 화면을 덮으면
    **세로로 긴 데스크톱 창이 통째로 잠긴다** — 데스크톱 유저는 회전할 방법이 없다(실제로 타일에서 터졌다).
    - 조건은 `(orientation: portrait) and (pointer: coarse) and (max-width: …)` 처럼 **터치 + 폭**을 함께 건다.
    - 그리고 **"그대로 계속하기"를 항상 제공**한다. 어떤 게이트도 유저를 막다른 길에 두지 않는다.

15. **완료 기준 = 2 테마 × 2 언어 = 4 조합 + `/_states` + 모바일 폭.** 설정에서 테마/언어를 바꿔가며 확인하고, 창을 좁혀(또는 실기기) 모바일도 확인한다.

**4조합 스크린샷 QA 레시피(검증된 방법).** Chrome 자동화는 localhost에 못 닿고 창 리사이즈도 먹지 않는다 →
`apps/oneshot/e2e/`(Playwright가 설치된 곳)에서 임시 스크립트로 돌린다. 테마/언어는 **평문 localStorage 키**다:

```js
// apps/oneshot/e2e/_shot.mjs  — 확인 후 반드시 삭제한다(리포에 남기지 않음)
import { chromium } from "@playwright/test";
const b = await chromium.launch();
for (const theme of ["pop", "arcade"]) for (const lang of ["ko", "en"]) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(([t, l]) => {
    localStorage.setItem("oneshot.theme", t);   // 평문: "pop" | "arcade"
    localStorage.setItem("oneshot.lang", l);    // 평문: "ko" | "en"
  }, [theme, lang]);
  const p = await ctx.newPage();
  await p.goto("http://127.0.0.1:5173/");
  // 렌더만 보지 말고 기능 동등성을 수치로 뽑는다: 두 테마의 숫자가 같아야 한다
  console.log(theme, lang, await p.locator(".scr--home .ui-gamecard").count(),
    await p.evaluate(() => document.documentElement.scrollWidth > innerWidth));  // 가로 넘침
  await p.screenshot({ path: `/tmp/home-${theme}-${lang}.png` });
  await ctx.close();
}
await b.close();
```

> dev 서버가 5173을 못 잡고 5174/5175로 올라갈 수 있으니 **실제 출력된 포트**를 쓴다.
> 스크린샷만 보지 말고 **요소 개수·`is-me`/`is-selected` 개수·가로 넘침을 두 테마에서 비교**한다 — 그래야 "한 테마에서 안 보임"류를 잡는다.
> 디자인 목표 화면은 `product/_work/final/pop|arcade/SCR-*_<폭>.png`(390·820·1180·1440)이고, 구현 스크린샷은 같은 폭으로 찍어 나란히 본다.
> **조합을 바꿀 때 방을 새로 만들지 않는다.** 게임을 한 번 띄워 놓고 `localStorage`의 테마·언어를 바꾼 뒤 `page.reload()` 하면
> 토큰으로 같은 자리에 재접속한다(방 1개로 4조합 × 여러 폭). 방 생성 제한(분당 30개)을 아끼는 방법이기도 하다.

---

## 4. 새 게임 추가 — 완전 레시피 (자동 실행용)

> **새 세션에서 "○○게임 추가해줘" 요청을 받으면 이 절차를 처음부터 끝까지 따른다.**
> (0)에서 스펙을 먼저 확정하고, (A)~(E) 파일을 빠짐없이 채우고, (F) 보안을 검증하고, (G)로 자산을 만든다.
> 빠짐없이 하면 typecheck/test 통과 + 2 테마 × 2 언어 동작까지 완성된다. 모호하면 추측하지 말고 (0)에서 질문한다.

### (0) 먼저 확정할 게임 스펙 (코딩 전)

아래를 모두 정한다. 사용자가 안 준 항목은 **합리적 기본값을 제안하고 컨펌받은 뒤** 진행한다.

| 항목 | 설명 | 들어가는 곳 |
|---|---|---|
| `id` | kebab-case 식별자 (예: `"liar"`) | `domain.ts` `GameId`, 전체 |
| 이름 ko / en | 표시 이름 | i18n `game.<id>` (ko·en) + catalog `title`(ko fallback) |
| `glyph` | 유니코드 1자 아이콘 (예: `♔`) — 썸네일·글리프 SVG가 없을 때의 대체 글자 | 매니페스트 `glyph` |
| `minPlayers` / `maxPlayers` | 인원(무제한이면 `null`) | catalog |
| `complexity` | `1｜2｜3` | catalog |
| `supportsJoinInProgress` | 진행 중 입장 허용? | catalog |
| `defaultOptions` | 게임 옵션 기본값(없으면 `{}`) | catalog (+ 필요 시 shared 타입) |
| `status` | `"available"｜"coming_soon"` | catalog. **`available`일 때만 홈/로비에 노출** |
| 썸네일(선택) | 테마별 1장씩 | (G) 참고 |
| 규칙 설계 | phase / 액션 / 비밀정보 / 종료조건 | 서버 모듈 (B) |

### (A) 공유 타입 / 카탈로그
1. `shared/src/schema/domain.ts` — `GameId` 유니온에 `"foo"` 추가.
2. `shared/src/games/catalog.ts` — 카탈로그 항목 추가:
   `{ id: "foo", title: "푸게임", minPlayers, maxPlayers, complexity: 1|2|3, supportsJoinInProgress, defaultOptions, status: "available" | "coming_soon" }`
   - `status`가 `"available"`일 때만 홈/로비 게임 목록에 노출된다(`coming_soon`은 자동 숨김). 출시 준비가 되면 이 값만 바꾼다.
2b. (게임 전용 공유 타입 파일을 만들었다면) `shared/src/index.ts`에 `export * from "./games/foo";` 추가.

### (B) 서버 게임 규칙 (권위 서버)
3. `server/src/games/foo/FooModule.ts` — `GameModule<TOptions, TPublicState, TPrivateState>` 구현. 실제 계약(`GameModule.ts`):
```ts
interface GameModule<TOptions, TPublicState, TPrivateState> {
  readonly id: GameId;                     // 최소 인원은 카탈로그 minPlayers 하나뿐(모듈에 두지 않는다)
  start(input: { players: PublicPlayerState[]; options: TOptions; randomSeed: string }): void;
  handleAction(input: { playerId: string; action: GameAction; isHost: boolean }): ActionResult;  // ok는 { ok: true, privateOnly? }뿐
  getPublicState(): TPublicState;          // 전원 브로드캐스트 — 비밀 절대 금지
  getStateFor?(playerId: string): TPrivateState;  // 그 플레이어에게만. 비밀이 없는 게임(주사위·스톱워치·룰렛)은 빼고, 방은 비밀 메시지를 안 보낸다
  onPlayerLeave(playerId: string): void;   // 임시 끊김(재접속 가능) — 보통 no-op
  onPlayerReturn(playerId: string): void;  // 복귀
  onPlayerRemoved(playerId: string): void; // 영구 추방 — 상태에서 깔끔히 제거
  isOver(): GameResult | null;
  readonly endVote?: EndVoteHooks;         // 끝내기 투표가 있는 게임만 (아래)
}
```
   - 규칙·검증·랜덤은 **서버만**. 랜덤은 주입된 seed 기반 `Randomizer`만 쓴다(테스트 재현성).
   - 비밀정보는 `getStateFor(playerId)`로만. `getPublicState()`에 역할/패/정답/진행 중 미션을 넣지 않는다.
   - 호스트 전용 액션은 `isHost`로, 턴 전용은 `playerId`로 게이팅한다(`isHost`는 임시 방장도 반영됨).
   - 재사용 가능한 공통 모듈: `SecretDealer`(비밀 배정), `Randomizer`(seed 랜덤) 등 — `server/src/games/`·`core` 참고.

   **⚠️ 생명주기·끊김·추방 견고성 (게임이 멈추는 버그가 여기서 난다 — 실제로 다 터졌던 것들):**
   - **추방(`onPlayerRemoved`)이 phase 전이를 막으면 안 된다.** 어떤 phase가 **특정 액션으로만** 다음으로 넘어간다면(예: `tax`는 `taxReturn`으로만, `declare`는 `declare`로만), **그 액션의 주체를 추방했을 때 진행 조건을 재확인**해 다음 phase로 넘겨야 한다. 안 하면 아무도 행동할 수 없어 **영구 정지**한다. (정지 탈출 로직을 헬퍼로 빼고 정상 경로·추방 경로 둘 다 거기로 보낸다.)
   - **phase 임계 매핑은 "설정하는 순간" 스냅샷한다.** 받는이↔주는이 짝, 타깃, 턴 순서 같은 걸 나중에 **가변 상태(`this.order` 등)에서 재계산하지 마라** — 추방이 그 상태를 바꿔 매핑이 깨진다(엉뚱한 사람에게 반환되거나 상대를 못 찾아 정지). 짝을 만들 때 배열로 박아두고 그 스냅샷만 읽는다.
   - **유령 참조를 남기지 않는다.** 추방된 플레이어를 가리키는 `leadId`/`currentPlay`/현재턴/타깃이 `getPublicState()`에 남지 않게 정리한다(§4-F 체크).
   - **끝내기 투표는 방이 센다 — 게임은 `endVote: { canPropose(playerId), finish() }` 훅만 단다.** 방(`TableEndVote`)이 `room:proposeEnd`·`room:voteEnd { agree }`를 받아
     좌석·접속 인원으로 세고(엄격 과반), 끊김·복귀·추방·기권마다 다시 센다(추방은 모듈의 `onPlayerRemoved`보다 **먼저** 센다). 거절되면 30초 쿨다운, 제안자가 추방되면 쿨다운 없이 닫힌다.
     `canPropose`는 그 게임만의 "지금은 안 됨"(설정 단계·라운드 조건 등)을 `voteRefusal(message, key)`로 돌려준다. 통과하면 `finish()`를 한 번 부른다(점수가 있으면 결과, 없으면 `canceled`).
     표는 그 판의 좌석만 낸다(경주에서 이미 끝낸 사람도 좌석이라 낸다). 관전자의 표·엇갈린 제안/표는 STALE. 공개 상태는 방이 `activeGame.endVote`·`endVoteCooldownUntil`로 얹는다(화면 타입 `EndVoteView`).
     봇 규약은 `Conformance`의 `vote: true`가 훅과 맞는지까지 본다.
   - **아무것도 바꾸지 않는 액션은 `fail("STALE_ACTION")`이다** — `ok()`를 돌려주면 방이 브로드캐스트하고 `actionSeq`를 올린다.
     아직 안 끝난 올아웃·업스테이지 `timeout`, 시간 전·두 번째 룰렛 `reveal`, 두 번째 [다음 라운드]·[시작]이 그렇다(클라이언트는 STALE을 조용히 삼킨다).
     시계로 끝나는 건 방 시계(`tick`)가 한다 — 체스·오목은 클라이언트가 시간 초과를 보고하지 않는다(`chess:flag`·`gomoku:timeout` 없음).
   - **1:1 대국의 제안은 `DuelOffers`**(`server/src/games/duelOffers.ts`): 무승부 제안·무르기 요청(모양 `{ from }`, 한 자리에서 쪽마다 한 번)·접속 끊김 승 청구.
     상대 제안이 열려 있을 때 나도 제안하면 합의다(두 게임 같음). 끝난 이유는 추방=`kicked`, 오래 끊김 청구=`disconnect`(두 게임 같은 이름).
   - **순서가 중요한 짝은 공개 상태에 스냅샷으로 싣는다**: 업스테이지 `taxPairs`(세금 단계 = 지금 짝, 벌칙 있는 `handEnd` = 다음 판 짝). 화면은 그걸 읽고 다시 계산하지 않는다.
   - **"낼 수 있나"는 공용 판정 하나**: 올아웃 `alloutSetRefusal`·`alloutHasLegalPlay`, 업스테이지 `upstageFollowRefusal`·`upstageCanFollow`(`shared/src/games/*Rules.ts`). 서버와 화면이 같은 함수를 쓴다 — 거절 키(`detail.key`)도 같다.
   - **선택 훅**(`GameModule.ts`): `isInSetup()`(설정 단계인지 — 방이 phase 문자열을 추측하지 않는다) ·
     `finishEarly("notEnoughPlayers")`(인원이 최소 밑으로 떨어졌을 때 점수가 있으면 결과로, 없으면 `canceled`) · `forfeit(playerId)`(카탈로그 `forfeit: "module"`인 게임의 기권 — 스도쿠·루프=포기, 체스·오목=기권패).
   - **좌석이 카탈로그 `minPlayers`보다 적어지면 방이 게임을 끝낸다**(추방·나감·기권 뒤 `afterSeatLoss` → `enforceMinPlayers`): `finishEarly`가 있으면 그걸 부르고, 그래도 게임이면 로비로 보내며
     `game_canceled`(`reason: "notEnoughPlayers"`, 그 사람 자신의 기권 때문이면 `reason: "forfeit"` + `playerId`)를 보낸다. 모듈이 1명 남은 상태를 따로 처리할 필요가 없다.
     좌석이 빠지는 그 순간 모듈이 스스로 `canceled`로 끝나도(열린 투표가 통과하는 등) 좌석이 최소 밑이면 같은 이유다 — "vote"는 좌석이 충분한데 줄어든 정족수로 투표가 통과했을 때뿐이다.
   - **투표·정족수는 "접속 인원" 기준**으로 센다. 임시 끊김 플레이어는 좌석엔 남지만 **투표를 못 한다** → 전체 좌석 기준으로 과반을 따지면 **한 명만 끊겨도 영원히 안 닫혀 데드락**한다. `onPlayerLeave`/`onPlayerReturn`에서 `disconnected` 집합을 추적하고, 분모를 접속 인원으로 잡는다. (`onPlayerLeave`는 보통 no-op이지만, 투표 같은 정족수 로직이 있으면 끊김을 반영해야 한다.)
4. `server/src/games/registry.ts` — 모듈 등록(Map에 `["foo", () => new FooModule()]` + import).
5. `server/tests/`에 봇 테스트 추가(2~10명이 한 판을 끝까지 도는지). **추방/재접속 엣지를 반드시 포함**한다: phase 도중(특히 액션 대기 phase) 주체 추방 → 정지하지 않고 진행하는지, 끊김 중 투표가 데드락하지 않는지 회귀 테스트로 박는다.

### (C) 클라이언트 표시 메타 + 다국어
6. `client/src/games/foo/manifest.ts` — `fooManifest: GameManifest`(`screen` 로더, `glyph`, `keyLine`, `thumb`, **`layout: { focus }`**(`"board"｜"table"｜"seats"｜"stage"｜"duel"` — 무엇에 관한 화면인지, §3-9), 필요하면 `adult`·`resultScreen`·`lobbySetup`+`rememberedOptions`·`resultView`)를 만들고
   `games/manifests.ts`의 `GAME_MANIFESTS`에 한 줄 넣는다(그 자리가 목록 순서다). 표시 메타·레지스트리·라우팅은 여기서 나온다.
7. `client/src/i18n/index.ts` — `ko`·`en` 둘 다에 `game.foo`, 그리고 고르기 카드·상세 시트가 읽는
   `gametime.foo`(대략 시간) · `howto.foo.1`~`3`(게임 방법 3줄, "~합니다" 문장) 추가. 한 줄 꼬리표·태그라인은 만들지 않는다.
   전체 규칙 `<prefix>.rules.pN`도 "~합니다" 문장으로 쉽게 풀어 쓴다. 규칙이 너무 긴 게임(체스·렌주)은 `<prefix>.rules.link`·`.rules.linkLabel`로 외부 규칙 페이지를 단다(룰 시트·상세 시트 맨 아래).
   3줄 중 반직관 규칙이 몇 번째인지는 매니페스트 `keyLine`에 적는다(굵게 표시). 19+ 게임은 매니페스트에 `adult: true`.

### (D) 게임 화면 — 게임 틀 위에 (테마-세이프)

**게임은 무대(Stage)와 내 비밀 칸(PrivateZone)만 그리고, 나머지는 `GameFrame`에 데이터로 넘긴다.**
상단바·`?`·설정·⋯ 메뉴·플레이어 표시·상태 줄·도크·종료 투표 칩·재연결 배너·방 나가기 확인·방장 좌석 메뉴는 틀이 한다.
전체 계약은 `client/src/games/frame/README.md`, 선례는 `games/dice`(동시 진행)·`games/upstage`(차례·손패)·`games/chess`(1:1).

8. `client/src/games/foo/FooGameScreen.tsx`:
```tsx
import { ActionDock, GameFrame, seatsFromRoom } from "../frame";
import { isActingHost } from "../../room/members";
import type { GameScreenProps } from "../registry";

export const FooGameScreen = ({ roomState, privateState, currentPlayerId }: GameScreenProps) => {
  const t = useT();
  const pub = roomState.activeGame?.publicState as FooPublicState | undefined;
  const mine = privateState as FooPrivateState | null;      // 관전자는 null이다
  const isHost = isActingHost(roomState, currentPlayerId);  // 관전 중인 방장도 true
  const frame = { gameId: "foo" as const, roomState, currentPlayerId, className: "scr--foo" };
  if (!pub) return <GameFrame {...frame} status={{ title: "" }} loading />;

  return (
    <GameFrame
      {...frame}
      round={{ current: pub.round, total: pub.totalRounds }}
      status={{ title: whoseTurnText, detail: lockReason, timerUntil: pub.turnDeadline }}
      players={{
        turnBased: true,
        seats: seatsFromRoom(roomState, currentPlayerId, (p) => ({
          state: p.id === pub.turnId ? "turn" : null,   // "turn"은 한 명만
          count: `${pub.handSizes[p.id]}장`,
        })),
      }}
      privateZone={mine ? <FooHand hand={mine.hand} /> : undefined}
      dock={myTurn ? (
        <ActionDock>
          <Button size="lg">{t("foo.pass")}</Button>
          <Button kind="primary" size="lg" disabled={!canPlay}>{t("foo.play")}</Button>
        </ActionDock>
      ) : null}
    >
      <FooTable />
    </GameFrame>
  );
};
```
   - **설정 단계**가 있으면 공개 상태의 `phase`를 `"setup"`으로 두고 `GameFrame` 대신 `<SetupFrame {...frame} isHost summary start={{ type, payload, disabled?, className? }} hostStatus?>`를 그리고
     그 안에 `SetupRow`/`ChoiceGroup`을 넣는다. `SetupFrame`이 상태 줄(방장 "게임 설정"·참가자 "방장 설정 중"), 방장의 옵션 카드(머리 ✕ = 설정 닫기,
     `room:returnToLobby` 후 고르기 시트), 룰 미리보기, 도크의 [시작]을 그리고 [시작]을 서버 답(ack·거절·5초)까지 잠근다(`gated`). 게임이 [시작]·상태 줄을 따로 만들지 않는다.
     설정 화면에는 [규칙 전체 보기]·[다른 게임] 링크를 두지 않는다(규칙은 상단바 `?`).
   - **관전자**(늦게 온 사람·'이번 판은 구경')는 `roomState.players`에 없고 비밀 상태도 못 받는다. 틀이 '관전 중' 칩을 달고
     비밀 칸·도크를 떼지만, **게임 코드가 `privateState`가 `null`이어도 죽지 않아야 한다.** 방장 여부는 `isActingHost()`로 본다
     (`roomState.players[id]?.isHost`로 보면 관전 중인 방장의 설정 화면이 사라진다).
   - **무대에 좌석을 직접 그리면**(`players.display: "stage"` — 주사위 격자·룰렛 조각·올아웃 둘러앉기) `Seat` 대신 `StageSeat`를 쓴다.
     그래야 방장의 좌석 메뉴(재촉·건너뛰기·내보내기)가 사라지지 않는다.
   - **주 플레이 요소에 `data-gf-main`을 단다**(판·테이블·시계 상자·원판, `FitBox`면 `main`). focus가 고른 표시를 이 게임만 바꿔야 하면 `players.density`(`"chip"｜"line"｜"full"`) — 타일이 `"full"`이다.
     경주 게임은 좌석에 `place`(끝낸 순위)를 실으면 칩 배지가 숫자로 보인다. `WatchView`를 무대에 그리면 틀의 플레이어 표시는 저절로 비켜서고 목록은 ⋯ `[data-item="players"]`로 간다.
   - **손패 게임**은 `useHandCover()` + `HandCover`로 앱 복귀 시 손패를 가린다(`secret_covered`). 손패를 언마운트하면 안 되는 게임(드래그 상태·fit)은
     `privateCover`로 덮는다(타일).
   - **차례 시간이 없는 대기**(무제한·왕게임)에서 방장의 재촉·건너뛰기는 틀이 `roomState.turnWait`로 단다. 게임이 자기 건너뛰기를 가지면 `hostWait={false}`
     (왕게임: ⋯ [건너뛰기]가 유예 없이 바로 넘기므로 틀의 끊김 시계·늦은 [건너뛰기]를 끈다).
9. 게임 CSS — `games/foo/foo.css`에 `.scr--foo …` 스코프로, **생성된 의미 토큰만** 써서 한 번만 쓴다. `main.tsx`의 `frame.css` 아래에 import한다
   (캐스케이드 순서 때문에 import는 손으로 적는다 — 빠지면 `assembly.test.ts`가, 색 리터럴·없는 토큰은 `design.test.ts`가 `games/` 아래 CSS를 전부 훑어 잡는다).
```css
.scr--foo .foo-table { display: grid; place-items: center; gap: var(--space-block); }
.gf[data-band="landscape"].scr--foo .foo-table { gap: var(--space-inline); }   /* 크기별 배치는 data-band로 */
```
10. 테마별 규칙은 **토큰으로 표현할 수 없는 차이에만** 쓴다(대부분의 게임은 한 줄도 필요 없다):
```css
[data-theme="arcade"] .scr--foo .foo-piece img { image-rendering: pixelated; }
```
11. 매니페스트(6)의 `screen`이 화면 등록이다. (App.tsx는 매니페스트를 보고 자동 렌더하므로 라우팅 분기를 직접 손대지 않는다.)
```tsx
export const fooManifest: GameManifest = {
  id: "foo",
  screen: () => import("./FooGameScreen").then((m) => m.FooGameScreen), // 정적 import 금지
  glyph: "◆",
  keyLine: 2,
  thumb: true,
};
```
   - 게임 화면·로비 옵션 카드·결과 문구는 **각자 청크**다(홈 화면이 게임 코드를 미리 받지 않는다). 방에 들어오면 `preloadGameScreens()`가
     전부 미리 받아 두고, 받은 것은 `useLoaded`가 동기로 그린다. 매니페스트에서 화면·카드·결과 문구를 정적 import 하면 그 코드가 다시 본 번들에 들어간다
     (`rememberedOptions`만 동기다 — 작은 `options.ts`에서 읽는다). 공유 패키지(`@oneshot/shared`)는 `sideEffects: false`라 쓰지 않는 표는 빠지지만,
     **한 모듈은 한 청크에만 들어간다** — 로비가 옵션 값만 필요하면 그 값을 엔진과 다른 파일에 둔다(`chessOptions.ts`·`gomokuOptions.ts`가 선례).
   - 결과 화면: 순위가 있는 게임은 공용 `ResultsScreen`이 그린다. 문구를 바꿔야 하면 `games/foo/results.ts`에 뷰를 만들고 매니페스트 `resultView`로 단다
     (뷰는 줄마다 값·보조 값을 바꾼다 — 스도쿠 `games/sudoku/results.ts`는 완성 시간·"탈락"·채운 칸 수. 협동 게임이면 `hideChampion: true`로 트로피·꼴찌·순위를 뺀다).
     결과 버튼 규칙은 §9-6.

**룰 문구.** `howto.foo.1~3` · `gamehint.foo` · `foo.rules.p1..pN`을 ko·en으로 채우면 틀의 룰 시트와 설정 단계 미리보기가 읽는다(§3-10).

**스크롤 없는 무대(§8).** 무대는 `overflow: hidden`이다. 넘칠 수 있는 내용은 `<FitBox fitKey={…}>`로 감싸 필요한 만큼만 줄인다.
공개 연출 동안 결과를 숨기려면 `useRevealHold(until)`.

### (F) 보안·권위 서버 체크리스트 (필수 — 매 게임 검증)

- [ ] 규칙·검증·승패·랜덤이 **서버 모듈에만** 있다. 클라이언트는 UI/입력만.
- [ ] 비밀정보(역할/패/정답/진행 중 미션)는 `getStateFor()`로만. `getPublicState()`에 새지 않는다.
- [ ] 모든 액션 `payload`를 서버에서 **parse + 검증**(타입·범위·소유권). 클라가 보낸 값을 신뢰하지 않는다.
- [ ] 시간을 재는 입력(스톱워치)은 클라이언트가 잰 값을 **서버가 잰 시작→정지 시간 ±`STOPWATCH_TOLERANCE_MS`(500ms) 안에서만** 받고, 벗어나면 서버 값을 쓴다. 네트워크 지연이 순위를 가르지 않게 하되, 조작된 클라이언트도 그 폭 밖으로는 못 움직인다(그 폭 안의 밀리초 끝자리는 조작할 수 있다 — 알고 둔 한계).
- [ ] 권한 게이팅: 호스트 전용은 `isHost`, 턴 전용은 `playerId === 현재 턴` 확인.
- [ ] `onPlayerRemoved`에서 추방된 플레이어의 흔적(번호·좌석·타깃·`leadId`·`currentPlay`)이 public state에 **유령으로 남지 않는다**.
- [ ] **액션 대기 phase(tax/declare/투표 등)에서 그 주체를 추방해도 게임이 정지하지 않는다** — 진행 조건을 재확인해 다음 phase로 넘긴다(§4-B 견고성).
- [ ] phase 임계 매핑(교환 짝·턴 순서 등)은 **가변 상태에서 재계산하지 않고 스냅샷**을 읽는다.
- [ ] 투표·정족수는 **접속 인원** 기준이다(끊김 추적). 한 명 끊겨도 데드락하지 않는다. 끝내기 투표는 방의 것을 쓴다(`endVote` 훅만).
- [ ] 아무것도 안 바꾸는 액션(이미 지난 시간 초과 신호, 두 번째 [다음]·[시작])은 `STALE_ACTION`으로 답한다(§4-B).
- [ ] 카탈로그에 `forfeit`(`"module"|"remove"|"none"`)을 정했다. `"module"`이면 `forfeit()` 훅을 단다. 설정 단계가 있으면 `isInSetup()`을 단다.
- [ ] `server/tests/Conformance.test.ts`의 `SPECS`에 이 게임의 봇(액션 후보 목록)을 넣었고 통과한다 — 안 넣으면 "covers every available game"이 실패한다.
- [ ] **알고 둔 예외**: 룰렛은 돌아가는 중에 추방된 사람의 조각(`slots[].playerId`)과 미리 정해진 당첨자(`winnerId`)를 그대로 둔다(판이 바뀌면 공정성이 깨진다). 결과 화면에서 추방된 사람은 순위 줄을 남기고 이름·캐릭터는 `activeGame.departed`에서 읽는다.
- [ ] 새 HTTP 엔드포인트를 추가했다면 rate-limit를 검토한다(`server/src/app.ts`의 `createRoomLimiter` 패턴, 키는 `clientIp`). 게임 액션은 HTTP가 아니라 WS로.
- [ ] 사용자 입력 텍스트(커스텀 콘텐츠 등)는 길이 제한을 두고, 콘텐츠 정책은 UX로 안내한다.

### (G) 테마별 자산(썸네일·글리프) — 규격 + 생성 프롬프트

게임 카드·상세·선택된 게임 칸은 **썸네일 PNG**(48px 이상)를, 작은 자리는 **인라인 글리프 SVG**를 쓴다. 둘 다 두 테마 모두 만든다.
**썸네일이 있는 게임은 매니페스트에 `thumb: true`를 적는다.** 거기 없는 게임은 PNG를 요청하지 않고(404 없음) 인라인 글리프,
글리프도 없으면 매니페스트 `glyph` 글자로 그려진다 — 임시 상태일 뿐, 출시 전에 채운다.
지금은 13개 게임 모두 두 테마 썸네일이 있다(스톱워치·루프는 팝도 Claude가 PIL로 그렸다 — 사용자가 생성 이미지로 바꿀 수 있다). 새 게임은 두 테마 PNG를 넣고
`node scripts/optimize-images.mjs`(PNG → WebP, `cwebp` 필요)를 돌린 뒤 매니페스트에 `thumb: true`면 끝이다. 글리프는 판매 중인 게임이면 필수다(`gen-icons.mjs`가 카탈로그를 읽고 없으면 멈춘다).
아케이드 썸네일은 이미지 생성보다 **픽셀을 직접 찍는 편이 낫다**(사용자 결정, 스도쿠·체스·오목이 선례 — 32×32 문자 지도를 nearest-neighbor로 512까지 확대).
팝은 이미지 생성 결과를 받아 배경을 정확히 `#E6E0FF`로 맞추고, 생성기 워터마크를 지우고, 피사체 최대 변 408px로 가운데 맞춘다. 목록과 파일이 어긋나면(파일만 있거나 목록에만 있으면) `design.test.ts`가 실패한다.

- **썸네일 경로**: `client/public/themes/pop/games/<id>.webp` · `client/public/themes/arcade/games/<id>.webp` (원본 512×512 PNG를 같은 자리에 두고 `client/scripts/optimize-images.mjs`로 변환 — 팝은 256px 손실, 아케이드는 무손실. 아바타도 같은 스크립트, 팝 192px)
- **썸네일 규격(원본)**: **512×512 불투명 PNG, 풀블리드 정사각**, 중앙 단순·고대비 실루엣. 헬퍼 `gameThumb(id, theme)`가 경로를 만든다.
  - 팝: 배경 정확히 `#E6E0FF`, 검정 `#111111` 외곽선 + 오른쪽 아래 단단한 그림자, 밝은 스티커/장난감 느낌, 그라데이션 없음.
  - 아케이드: 배경 정확히 `#07071A`, **실제 32×32 픽셀 원본을 nearest-neighbor로 512까지 확대**(블록 16px, 보간색 없음).
    코인 노랑 `#FFE14D`·미로 파랑 `#2D5BFF`·시안·분홍. 화면에서는 `image-rendering: pixelated`.
- **글리프**: `product/_work/codex/icons2/<id>-glyph-pop.svg`(viewBox 48, 채움 도형) · `<id>-glyph-arcade.svg`(viewBox 24, 1×1 rect).
  채움은 `currentColor` 또는 `var(--icon-accent, currentColor)`. `client/scripts/gen-icons.mjs`의 `GAMES`에 id를 넣고 다시 돌리면 인라인으로 들어간다.
- **생성**: `visual-image-create` 스킬을 **게임당 2회**(테마별) 호출. 아래 템플릿의 `{GAME_CONCEPT}`만 그 게임을 상징하는 오브젝트로 바꾼다.
  **두 장은 같은 피사체·같은 구도로, 스타일만 다르게.** 팝 결과를 아케이드의 구도 참조로 쓴다. 선례와 제작 기록: `product/_work/codex/icons2/notes.md`.

`{GAME_CONCEPT}` 예: 왕게임=`a crown`, 라이어=`a theatrical mask`, 사칙연산=`plus minus multiply divide symbols`.

**POP 프롬프트**
```
A single square game thumbnail icon, 1024x1024, full-bleed flat background exactly #E6E0FF (not transparent), no text.
Subject: {GAME_CONCEPT}. POP sticker style: thick solid black (#111111) outline, hard offset drop shadow to the lower right
(no blur), bright flat toy colors (yellow, pink, blue), no gradients, no texture.
Bold simple high-contrast centered subject filling about 80% of the canvas. Flat vector sticker / toy icon style.
```

**ARCADE 프롬프트**
```
A single square game thumbnail icon, true 32x32 pixel art scaled up with nearest-neighbor, full-bleed flat background
exactly #07071A (not transparent), no text. Subject: {GAME_CONCEPT}, same subject and composition as the reference.
ARCADE style: coin yellow #FFE14D, maze blue #2D5BFF, cyan and pink accents, bright pixels with a blue edge instead of
blur or glow, crisp square pixels, no anti-aliasing, no gradients. Retro arcade cabinet sprite.
```

> 같은 톤 규칙이 아바타·favicon·OG에도 적용된다: **pop = 연보라 바탕 + 검정 외곽선 스티커, arcade = 남색 바탕 + 32px 픽셀**.
> 아바타 선례: `product/_work/codex/avatars/`(512×512 투명 PNG, 아케이드는 32×32 원본 확대). favicon·OG 이미지는 팝 톤이다(`client/public/favicon.svg`가 원본 — 연보라 바탕·검정 외곽선 잔 마크, PNG·ICO·`og-image.png`는 거기서 뽑는다).

### (E) 검증
12. `corepack pnpm -r typecheck` + 서버 테스트 (`apps/oneshot` 안에서). 클라이언트는 `pnpm --filter @oneshot/client build`로 빌드까지 통과시킨다.
13. 실제로 한 판 돌려 **pop·arcade × ko·en** 4조합 + `/_states` + **모바일 폭**(창 좁히기/실기기)을 확인한다. 깨지는 곳은 §3 규칙 위반이다.
14. **여정 e2e 스펙(`e2e/tests/<id>.spec.ts`)을 함께 만든다 — 이제 모든 게임이 갖고 있고, 새 게임도 예외가 아니다.**
    최소 세트: 시작→핵심 액션→진행이 서버에 반영되는가 + **비밀 정보 격리**(역할/패/제시어가 다른 플레이어
    화면에 *없다*는 부정 단언까지) + 그 게임 고유 제스처/투표 여정. 선례: `kinggame`·`liar`·`upstage`·`dice`·`allout-auto`·`rummikub`·`sudoku`·`chess`·`gomoku`·`stopwatch`·`loop`.
15. **관전자로도 한 번 들어가 본다.** 게임이 도는 중에 다른 컨텍스트로 `/r/CODE`에 들어가 [관전하며 대기] →
    `.gf[data-watching="1"]`, 나 표시 0개, 도크·비밀 칸 0개, 콘솔 오류 없음. (`privateState`가 `null`인 경로는 여기서만 밟힌다.)
    e2e는 `joinAsSpectator(browser, code)` + `expectWatching(page, problems)`(`helpers/room.ts`)로 쓰고, 비밀이 있는 게임은
    플레이어의 역할·제시어·패가 관전자 DOM에 *없다*는 단언을 더한다. 선례: 왕게임·라이어·룰렛·올아웃·업스테이지·스톱워치·루프·체스 스펙과 `room-spectators`(주사위·오목).

**로컬 멀티플레이(3인) 테스트 요령** — 한 브라우저 프로필에서도 3명을 앉힐 수 있다(이전 "불가" 추정은 틀렸다):
- 식별은 `localStorage`의 `oneshot.reconnectToken` 하나로 결정된다. 앱은 부팅 시 그 토큰으로 자동 `reconnect()`하므로, 새 탭이 같은 토큰을 읽으면 **같은 플레이어로 합류**해버린다.
- 따라서 **각 탭에서 join 직전에 `localStorage.removeItem('oneshot.reconnectToken')` 후 새로 Create/Join** 하면 별도 플레이어로 착석한다. 호스트 생성 → (호스트 탭에서 토큰 제거) → 탭2 Join → (토큰 제거) → 탭3 Join 순.
- `createRoom`/`joinByCode`는 토큰을 보내지 않고 새 좌석을 만든다(토큰은 새로고침 시 `reconnect()`에만 쓰임). 라이브 소켓은 토큰을 지워도 안 끊긴다.
- 브라우저 자동화 셸은 **샌드박스라 localhost(:2567/:5173)에 닿지 못한다**(curl/lsof 헛돎). dev 서버는 sandbox 해제로 띄우고, 죽으면 matchmake가 503 → 앱 버그가 아니라 서버 다운임을 먼저 의심한다. Chrome 최소 창폭이 ~500px라 360px는 OS 창으로는 안 되지만 `window.innerWidth`/미디어쿼리는 500px에서 ≤560 분기를 모두 발동하므로 `document.documentElement.scrollWidth > innerWidth`(가로 넘침)로 검증할 수 있다.

---

## 5. 완료 체크리스트 (PR 전)

- [ ] 색/폰트/간격을 **생성된 의미 토큰**으로만 썼는가? (하드코딩 hex 없음, 원시 토큰 직접 사용 없음)
- [ ] 레이아웃을 `.scr--<name>`로 스코프했는가?
- [ ] **pop·arcade 둘 다**에서 직접 확인했는가? 테마별 셀렉터를 토큰으로 대신할 수 없었는가?
- [ ] **테마 기능 동등성**: 두 테마에 같은 기능·정보·인터랙션이 다 있는가? 한 테마에서 `display:none`으로 **기능 블록을 숨기지** 않았는가(장식만 허용)? (§3-11)
- [ ] **죽은 UI 없음**: 선택 가능해 보이는 요소가 실제로 눌리는가? 기본 선택을 하드코딩(`i===0`)하지 않았는가? (§3-12)
- [ ] 사용자 텍스트가 i18n(ko·en) 양쪽에 있는가?
- [ ] 플레이어 아이콘에 키트의 `Avatar`를 썼는가? 방장은 깃발(왕관은 왕게임 전용)인가?
- [ ] 새 에러/상태가 필요하면 `states.tsx`에 kind로 추가했는가? 모달은 키트의 `Sheet`/`ConfirmDialog`를 썼는가(직접 모달 X)?
- [ ] **게임 화면을 `GameFrame` 위에 올렸는가?** 상단바·룰 시트·나가기 확인·좌석 메뉴를 게임이 다시 만들지 않았는가? (§4-D)
- [ ] **룰 문구(`howto.<id>.1~3`·`gamehint.<id>`·`<id>.rules.pN`)를 ko·en으로 채웠는가?** (§3-10)
- [ ] **관전자 경로**: `privateState`가 `null`이어도 화면이 뜨는가? 방장 여부를 `isActingHost()`로 보는가? 무대에 그린 좌석은 `StageSeat`인가? (§4-D, §9)
- [ ] **서버 문장을 그대로 쓰지 않았는가?** 오류·알림·결과 문구가 i18n 키에서 나오는가(영어 화면에 한국어가 안 섞이는가)? (§3-4)
- [ ] **모바일 확인**: 가로 넘침 없음 · 터치 타깃 44px(안 되면 시트로) · 1차 액션은 도크에 고정?
- [ ] **장식이 클릭을 안 먹는가**: 새로 덮은 오버레이에 `pointer-events: none`? 화면 모서리·가장자리의 1차 액션이 실제로 눌리는가? (§3-13)
- [ ] **기기 게이트에 탈출구**: 화면을 덮는 안내(회전 등)가 터치+폭 조건까지 보고, "계속하기"가 있는가? (§3-14)
- [ ] **게임 화면이면 §8**: 어느 영역도 스크롤하지 않는가(`overflow` 전수 확인) · 늦게 마운트되는 노드에 `useRef`+`useLayoutEffect` 조합을 쓰지 않았는가 · 플로팅 스택이 인셋 폭 안에 들어가고 1차 버튼이 `elementFromPoint`로 도달 가능한가 · **8인 × 568×320**에서 확인했는가?
- [ ] **드래그·홀드가 있으면 §7**: 드롭 실패 시 원위치 · `pointercancel`/Esc 취소 · 탭 대체 경로 · 비활성 버튼이 이유를 말하는가? 제스처를 **시간 수열로 계측**해 e2e에 박았는가?
- [ ] 게임 규칙/검증/비밀정보가 서버에만 있는가? (§4-F 보안 체크리스트 통과?)
- [ ] **추방/끊김 견고성**: 액션 대기 phase에서 주체 추방 시 정지 안 함 · 유령 참조 없음 · 투표는 접속 인원 기준? 회귀 테스트 추가했는가? (§4-B)
- [ ] 매니페스트를 만들고 `games/manifests.ts`에 넣었는가? (App.tsx 직접 분기 X, `assembly.test.ts` 통과)
- [ ] `coming_soon`/`available` status를 의도대로 설정했는가? (available만 노출)
- [ ] typecheck + 서버 테스트 + **클라이언트 빌드** 통과?
- [ ] **2 테마 × 2 언어 + `/_states` + 모바일 폭** 확인?

---

## 6. 유저 여정 QA (화면 단위 검사와 별개 — 필수)

> §5는 "이 화면이 잘 그려지는가"다. §6은 **"진짜 유저가 처음부터 끝까지 흘러가는가"**다.
> 실제로 §5만 반복하다 놓친 버그들: Enter가 코드를 입력했는데도 방 생성을 누름 ·
> 남의 초대 링크 위에서 방을 만들면 URL이 옛 방을 가리킴 · 코드 복사 버튼이 링크를 복사함 ·
> 초대 링크로 온 사람에게 "방 만들기"가 보임. 전부 화면 사이(키보드·URL·클립보드·진입 경로)에 있었다.

**여정을 바꾸는 변경(홈·조인·로비·라우팅·공유·게임 진입/이탈)이면 아래를 전부 돈다:**

- [ ] **진입 경로별 첫 화면**: 직접 URL(`/`) · 초대 링크(`/r/CODE`) · QR · 잘못된 코드 — 각각 그 맥락에 맞는 화면인가? 초대받은 사람에게 생성 UI가 보이면 안 된다.
- [ ] **키보드-온리 패스**: 모든 폼에서 Enter가 **사용자 의도대로의** 버튼을 누르는가? (코드가 채워져 있으면 참여, 아니면 생성) 탭 순서가 자연스러운가?
- [ ] **URL 불변식**: 주소창 == 실제로 앉아 있는 방. 방 생성/참여/이동 후 `page.url()`을 방 코드와 대조한다. 새로고침·주소 공유가 항상 "지금 그 방"으로 이어져야 한다.
- [ ] **클립보드 불변식**: 복사 버튼은 **라벨 그대로**를 복사한다(코드 버튼=코드, 링크 버튼=URL). e2e에서 `navigator.clipboard.readText()`로 실제 내용을 검증한다.
- [ ] **중간 이탈/복귀**: 게임 중 새로고침(reconnect) · 뒤로가기 · 방장 나감 · 추방당한 사람의 URL — 각각 유령 상태 없이 합리적인 화면에 떨어지는가?
- [ ] **나가기는 두 가지다**: ⋯ 메뉴의 [방 나가기]는 자리를 버린다(`room:leave` → 홈, URL `/`, 새로고침해도 안 돌아옴).
      재연결 배너의 [기다리지 않고 홈으로]는 자리를 남긴다(같은 이름으로 **이어하기** 가능). 둘을 섞지 않았는가?
- [ ] **이어하기**: 끊긴 자리와 같은 이름을 치면 참여 화면이 [이어하기](1차) / [새로 참여]를 묻는가? Enter는 1차를 누르는가?
      이어받은 뒤 **옛 기기**가 돌아오면 '다른 기기에서 이어하고 있어요' 페이지에 떨어지는가(자리를 되뺏지 않는가)?
- [ ] **게임 중 입장**: 참여 화면이 [구경하며 기다리기]를 1차로 내고, 들어가면 관전 화면인가? 다음 게임에는 좌석이 생기는가?
- [ ] **인원 초과**: 시작 버튼이 잠긴 이유와 푸는 방법("3명이 구경해야 시작돼요")이 방장·참가자 모두에게 보이고, [이번 판은 구경]이 그 자리에 있는가?
- [ ] **처음 보는 사람 시점**: 지금 화면에서 "다음에 뭘 해야 하는지"가 안내 없이 보이는가? 죽은 선택지(눌러도 의미 없는 버튼)가 없는가?

**작성 규칙:**
- 여정 e2e는 버튼 클릭 헬퍼만 재사용하지 말고 **Enter 경로·URL 대조·클립보드 읽기**를 섞는다. 같은 헬퍼만 돌리면 사각지대가 모든 스펙에 복제된다.
- 여정 버그를 고치면 그 여정을 **e2e로 박제**한다(`e2e/tests/home-enter.spec.ts`, `lobby-copy.spec.ts`가 선례).
- 방 수준 여정의 선례: `room-host.spec.ts`(나가기·방장 넘기기) · `room-spectators.spec.ts`(구경·시작 잠금·게임 중 입장) ·
  `room-resume.spec.ts`(이어하기·옛 기기·재촉·건너뛰기) · `room-network.spec.ts`(서버 재시작 → '끝난 방', 답 없는 매치메이크 → 35초 안에 포기, 끊긴 채 나가기, [한 판 더] 메시지 하나). 공용 헬퍼는 `e2e/tests/helpers/room.ts`
  (`createRoom`·`joinRoom`·`openSeats`·`gameContext`(전체화면 끔)·`closeAll`·`pickGame`(좁은 화면의 옵션 시트까지)·`openRoomMenu`·`openGameMenu`·`duelRequest`·`joinAsSpectator`·`expectWatching`·`toast`) —
  스펙에 사본을 만들지 않는다. 새 헬퍼는 두 스펙 이상이 쓸 때만 여기에 넣는다.
- **소켓을 끊는 여정은 `context.routeWebSocket`으로 소켓을 쥐고 닫는다**(`room-network.spec.ts`의 `wireLink`). colyseus.js가 먼저 Node식 `new WebSocket(url, {headers})`를 시도하므로, 가로챈 소켓이 브라우저처럼 그 자리에서 던지게 감싼다(안 감싸면 입장이 조용히 멈춘다).
- **"연결이 끊긴 사람"은 `page.goto("about:blank")`로 만든다.** `context.setOffline(true)`는 이미 열린 웹소켓을 끊지 않는다.
- 시간 유예가 있는 여정(건너뛰기 10초, 재촉 60초)은 `test.setTimeout`을 늘리고 실제로 기다린다 — 서버 시계를 속이는 스위치는 없다.

---

## 7. 직접 조작(드래그·홀드) 게임 — 공통 규칙

> 타일(Rummikub)이 첫 사례다. 손패를 끌어다 놓는 카드 게임은 전부 이걸 물려받는다.
> 아래는 전부 **실제로 터졌던 것**이고, 화면 렌더 QA(§5)로는 하나도 안 잡혔다.

### 7-1. 드래그는 "취소"가 있어야 완성이다

- **드롭에 실패하면 원래 자리로 되돌아간다.** 드롭존 밖에서 손을 떼거나 불법 이동이면
  타일이 **출발 지점으로 날아가 복귀**(스냅백)해야 한다. 조용히 사라지거나 엉뚱한 데 남으면 유저는 잃어버린 줄 안다.
- **Esc 와 `pointercancel` 도 같은 취소 경로**를 탄다. 특히 모바일에서 브라우저가 스크롤을 가져가면
  `pointerup` 없이 `pointercancel`만 오므로, 이걸 안 다루면 드래그가 허공에 멈춘 채 남는다.
- **드래그 중에 어디로 갈지 보여준다.** 놓을 수 있는 곳은 강조, 불가능한 곳은 거부 표시.
  출발한 자리에는 **반투명 자국**을 남겨 "옮기는 중"임이 읽히게 한다.
- 취소 경로에서 **예약된 타이머를 반드시 정리**한다. 안 그러면 제스처가 끝난 뒤에 타이머가 늦게 발동해 선택이 되살아난다.

### 7-2. 타이밍 제스처(홀드·롱프레스)의 3원칙

1. **즉시 반응한다.** 누르는 순간 눌린 대상이 시각적으로 변해야 한다. 임계 시간까지 무반응이면
   유저는 **"안 눌렸다"** 고 판단하고 손을 뗀다 — 기능이 멀쩡해도 없는 것과 같다.
2. **떼는 경로가 타이머 발동 여부를 알아야 한다.** 롱프레스가 이미 선택을 했는데 `pointerup`이
   그걸 모르고 "탭"으로 처리하면 **방금 한 선택을 되돌린다.** (실제 버그: 세트가 잡혔다가 누른 한 장만 빠져
   항상 한 장 모자란 상태로 끝났다.) `autoSelected` 같은 플래그를 press 상태에 달고 릴리즈에서 분기한다.
3. **누적형이면 유저가 양을 고르게 한다.** 한 번에 다 집지 말고 시간에 따라 하나씩 늘리고,
   **드래그가 시작되면 그 시점에서 동결**한다. 그래야 "3을 잡고 5까지 들렸을 때 끌면 6은 안 온다"가 성립한다.
   (타일: 첫 스텝 750ms, 이후 250ms — `GRAB_FIRST_MS` / `GRAB_STEP_MS`)

### 7-3. 드래그 없이도 되는 길을 반드시 남긴다

- **모든 드래그 동작에 탭 대체 경로**를 둔다(골라서 목표를 탭). 드래그가 어려운 환경·보조기술 유저가 막힌다.
- **키보드 경로도 함께 둔다.** 포인터 핸들러만 단 `<button>`은 키보드로 아무것도 못 한다 —
  Enter/Space는 pointer 이벤트 없이 **`detail === 0`인 click**으로만 도착하므로, `onClick`에서
  `e.detail === 0`일 때 탭 제스처를 미러한다(마우스 클릭은 detail ≥ 1이라 이중 발화 없음).
  `<span role="button">`은 Enter로 click이 **아예 안 생기니** `onKeyDown`을 직접 달거나 진짜 버튼으로 만든다.
  (타일 손패/보드, 왕게임 숫자 카드·슬롯이 선례.)
- **`touch-action`은 "그 영역이 스크롤되는가"를 그대로 따라간다.** 둘 다 틀리면 조용히 망가진다.
  - 스크롤되는 행이면 `touch-action: none` **금지** — 아이템이 제스처를 다 삼켜 **손패를 스크롤할 수 없게 된다.**
    가로 스크롤 행이면 `pan-x`로 가로 스와이프는 스크롤, 세로 이동은 드래그로 갈라준다.
  - 스크롤되지 **않는** 영역이면 반대로 `pan-x`/`pan-y`가 **금지**다. 브라우저가 그 축의 제스처를 가져가
    **타일을 집어 올리는 드래그 자체를 뺏는다.** 여기선 `touch-action: none`이 정답이다.
  - 즉 스크롤 여부를 바꾸면 `touch-action`도 **반드시 같이** 바꾼다. (타일에서 실제로 이 짝이 어긋났다.)
- 드롭 타깃(`＋` 자리 등)은 **탭도 받는 버튼**으로 만든다.

### 7-4. 클라이언트 스테이징에는 "편의"까지 얹는다

서버가 유효로 받아주는 배치가 **사람 눈엔 고장으로 보인다.** 규칙 미러링만으로는 부족하다.

- **자동 분리**: 이미 놓인 세트 사이에 끼워 넣어 무효가 되면, 유효한 두 세트로 알아서 쪼갠다
  (5·6·7·8·9 + 7 → 5·6·7 / 7·8·9). 자를 위치는 **드롭 지점에서 가장 가까운 곳**부터 시도한다.
- **순서 정규화**: 배치 순서대로 두면 `12 13 11` 같은 게 그대로 남는다. 유효한 세트는
  런=오름차순(조커는 메우는 자리에), 그룹=색 순서로 재정렬한다. **무효인 세트는 건드리지 않는다**
  (유저가 고치는 중인 걸 흩뜨리면 안 된다).
- **감춰진 값을 드러낸다**: 조커가 무엇을 대신하는지 등, 엔진이 이미 계산하는 정보는 화면에 표시한다.

### 7-5. 비활성 1차 버튼은 이유를 말한다

- `턴 종료`처럼 조건부로 잠기는 버튼을 **회색으로만 두면 "고장"으로 읽힌다.**
  상시 노출되는 안내 줄(코치 라인)에 **왜 못 누르는지 / 지금 뭘 해야 하는지**를 쓴다.
- 눌러도 아무 일 없는 무반응도 금지다(§3-12). 못 하는 동작이면 **왜 못 하는지 알려준다**
  (예: "첫 등록 전에는 보드를 건드릴 수 없어요").
- **되돌릴 수 없는 동작은 라벨/보조문구로 미리 알린다.** 타일의 `＋`(뽑기)는 그 자리에서 턴이 끝나므로
  코치 라인이 그 사실을 상시 노출한다.
- **전송 중 잠금(busy/pending)은 서버 거절로도 풀려야 한다.** 서버 상태 변화(serverSig·phase·round)로만
  해제하면, 액션이 **거절될 때는 상태가 안 변해** 버튼이 턴/라운드 내내 죽는다(무제한 모드면 영구).
  그래서 잠금은 액션 id 단위로 스토어가 든다(아래 §9-8b `sendGameAction`): `game:ack`·같은 id의 오류(STALE 포함)·5초(`ACTION_LOCK_MS`) 중 먼저 오는 것이 푼다.
  화면은 `useActionLock()`(`{busy, run}`)이나 `useActionPending(id)`만 읽는다 — 게임마다 잠금을 다시 짜지 않는다.

### 7-6. 검증 방법 — 렌더 스크린샷으로는 못 잡는다

제스처는 **시간 축**이 있어서 정적 QA로 안 잡힌다. `apps/oneshot/e2e/`에서 Playwright로 **계측**한다.

```js
// 홀드 누적을 시간으로 찍어본다 (임시 스크립트, 확인 후 삭제)
await page.mouse.move(cx, cy);
await page.mouse.down();
for (const _ of [0,1,2,3]) {
  await page.waitForTimeout(250);
  console.log(await page.$$eval(".rk-tile.is-sel", (e) => e.length));
}
await page.mouse.move(cx, cy - 80, { steps: 6 });   // 드래그 시작 → 동결돼야 함
await page.waitForTimeout(1500);
console.log("ghost:", await page.$$eval(".rk-ghost .rk-tile", (e) => e.length));
```

- **숫자로 확인한다.** "되는 것 같다"가 아니라 `0 → 2 → 3 → 4`, 릴리즈 후 `0`, 드래그 후 동결 같은 수열로.
- 고친 제스처는 **e2e로 박제**한다(`e2e/tests/rummikub.spec.ts`가 선례 — 누적·드래그 동결·스냅백·회전 게이트).
- **테마별로도 돌린다.** 제스처는 CSS 히트 영역에 걸리므로 pop/arcade 양쪽에서 같은 수열이 나와야 한다.

---

## 8. 스크롤 없는 게임 레이아웃 (fit-to-fit)

> 타일(Rummikub)이 이 방식의 기준 구현이다. `client/src/games/rummikub/fit.ts` 참고.
> 다른 게임은 틀의 `FitBox`(`games/frame/FitBox.tsx`)로 무대 내용을 필요한 만큼만 줄인다. 원칙은 같다.
> **게임 화면은 스크롤하지 않는다.** 스크롤해야 보이는 타일은 없는 타일이고, 스크롤 제스처는
> 그 타일을 내는 드래그 제스처와 정면으로 싸운다.

### 8-1. 넘치면 스크롤이 아니라 "줄인다"

- 보드·손패·플레이어 레일은 `overflow: hidden` + **내용 축소**로 맞춘다.
  축소는 **필요한 만큼만** — 넓은 화면에서 억지로 줄이지 않는다.
- 축소로도 안 되면 **마지막 수단으로만** 스크롤을 되살린다(`is-scroll` 클래스).
  **잘라내기(clip)는 절대 금지** — 좌석·타일이 사라지는 건 정보 삭제다(§3-11).
- 플로팅 UI는 화면을 덮되, 보드는 같은 크기의 **padding 인셋**을 예약해 드롭 영역이 겹치지 않게 한다.
  "겹쳐 보이지만 안 겹친다"가 아니라 **실제로 안 겹쳐야** 한다.
- **미디어쿼리가 fit의 스케일 변수를 무력화하지 않게 한다.** 스케일 곱(`calc(26px * var(--rk-seat-scale))`)으로
  줄어들던 속성을 브레이크포인트에서 고정 px로 덮으면 fit이 더 못 줄여 **조용히 스크롤 폴백으로 전락**한다
  (8인 레일이 568×320에서 실제로 그랬다). 브레이크포인트에서도 스케일 곱을 유지한 채 기준값만 바꾼다.
- **`viewport-fit=cover`라서 노치 밑까지 그려진다.** 플로팅 컨트롤의 엣지는 고정 px 대신
  `max(var(--edge), env(safe-area-inset-*))`를 per-side 변수(`--rk-edge-l/r/t/b` 선례)로 두고,
  보드 인셋도 같은 변수로 계산한다. 노치 없는 기기에서는 수치가 완전히 동일해야 한다(e2e로 확인).

### 8-2. 늦게 마운트되는 노드에 `useRef` + `useLayoutEffect`를 쓰지 마라

**이번에 실제로 터진 버그다.** 보드/레일은 `phase === "play"`가 되어야 마운트되는데,
인원수·보드 시그니처 같은 deps는 **setup 단계에서 이미 확정**돼 있다. 그래서

```tsx
const ref = useRef(null);
useLayoutEffect(() => { if (!ref.current) return; fit(ref.current); }, [seatCount]);
```

는 **ref가 null인 채로 한 번 돌고 다시는 실행되지 않는다.** 8인 방에서 레일이 180px 넘쳐
좌석이 잘려 사라졌는데도 조용했다. 노드를 **state에 담는 콜백 ref**를 쓰고 deps에 노드를 넣는다.

```tsx
const [el, setEl] = useState(null);      // useFitTarget()
useLayoutEffect(() => { ... }, [el, seatCount]);
<div ref={setEl} />
```

### 8-3. ResizeObserver는 "넘치는 쪽"을 관찰해야 한다

컨테이너가 `position: absolute` / 고정 높이면 **컨테이너 크기는 영원히 안 변한다.**
변하는 건 안쪽 내용(좌석 합류, 아바타 이미지 로드, 세트 착지)이다.
→ `ro.observe(el)` 뿐 아니라 **`ro.observe(el.firstElementChild)`** 도 해야 한다.
자기 자신이 유발한 변경으로 무한 루프가 돌지 않게 `requestAnimationFrame` 한 프레임으로 묶는다.

### 8-4. 계산하지 말고 **재라**

타일 폭을 산술로 구하면 테두리·서브픽셀·폰트 메트릭 때문에 **1px씩 어긋나고, 그 1px이 3번째 줄을 만든다.**
산술은 초기 추정으로만 쓰고, 그 뒤 **실제 렌더된 박스**(`offsetTop`으로 센 줄 수, `scrollHeight`)로 보정한다.

### 8-5. 플로팅 컨트롤 스택에는 폭 계약이 있다

`--rk-hud-w` 같은 인셋 변수는 **그 안에 들어가는 가장 넓은 행보다 커야 한다.**
안 그러면 스택이 화면 오른쪽 밖으로 밀리고, **1차 버튼이 뷰포트 밖이라 클릭이 아예 안 된다.**
눈으로는 멀쩡해 보인다 — 반드시 아래처럼 **좌표로** 검증한다.

```js
// 버튼이 진짜 눌리는가: 화면 안에 있고, 무엇에도 안 가려졌는가
const r = el.getBoundingClientRect();
const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
// hit === null  → 뷰포트 밖으로 밀려남 (가장 잘 놓치는 케이스)
// !el.contains(hit) → 다른 요소가 덮고 있음
```

### 8-6. 레이아웃 QA는 스크린샷이 아니라 **숫자**로 한다

`apps/oneshot/e2e/`에서 임시 스크립트로 돌리고(확인 후 삭제), **테마 2종 × 여러 뷰포트**에서
같은 수치가 나오는지 본다. 최소 뷰포트는 **568×320(iPhone SE 가로)** 까지 본다.

```js
// 넘치는 요소를 전수 열거 — 클래스명을 미리 알 필요가 없다
[...document.querySelectorAll(".scr--foo, .scr--foo *")]
  .filter((el) => el.scrollHeight - el.clientHeight > 1 || el.scrollWidth - el.clientWidth > 1)
  .map((el) => [el.className, getComputedStyle(el).overflowY]);
```

- 함께 뽑을 수치: 좌석 수 · `is-turn` 개수(차례 진행 중이면 화면 전체에서 정확히 1 — 단 세로 폰의 상대 줄(`line`)에서는 내가 차례일 때 0, 아닐 때 1) ·
  `is-me` 개수(표시가 나를 그리는 변형 `strip`·`rows2`·`window`·`compact`·`grid`·`rail*`에서 정확히 1, 상단바 칩(`chip`)·상대 줄(`line`)·관전자는 0 — 내 정보는 상태 줄과 비밀 칸) · 주 요소(`[data-gf-main]`) 크기 ·
  손패 줄 수 · 타일 폭 · 가로 넘침 · 1차 버튼 도달 가능 여부.
- **말줄임(`…`)은 넘침이 아니다.** `scrollable: false`면 스크롤바가 생길 수 없으니 오탐으로 걸러낸다.
- 극단값을 반드시 넣는다: **최대 인원(8인) × 최소 화면**, **손패를 계속 뽑아 키운 상태**.
- **"내 차례인 사람"의 화면도 잰다.** 도크가 있을 때만 무대·손패가 좁아진다 — 차례가 아닌 자리만 재면 넘침을 놓친다
  (업스테이지 8인 가로 폰이 그랬다: 8자리 중 차례인 1자리만 58px 넘쳤다).
- **예외로 둔 스크롤**: 설정 단계 무대(`.gf-setup`, 가로 폰에서 옵션이 많을 때) · 시트 본문(`.ui-sheet__body`) · 허브 화면의 페이지 스크롤.
  플레이 화면에는 예외가 없다.

### 8-7. 미디어쿼리에서 `display: none`으로 도망가지 마라

좁은 화면에서 안 들어간다고 코치 라인·정보 블록을 숨기는 건 §3-11 위반이다(기능 삭제).
줄이거나 옮긴다. 특히 **floating 요소는 숨겨도 공간이 안 생긴다** — 숨길 이유조차 없다.

### 8-8. 전체화면

- `useAutoFullscreen`은 **터치 기기(`pointer: coarse`)에서만** 발동한다. 데스크톱에서 게임 진입만으로
  화면을 삼키면 빠져나갈 길을 못 찾는다. 데스크톱은 설정 모달의 수동 토글만.
- `requestFullscreen()`은 **유저 제스처 안에서만** 성공한다. 마운트 시 한 번 시도하고, 거부되면
  다음 `pointerdown` 한 번에 재시도한다.
- **아이폰 사파리는 이 API가 아예 없다.** `fullscreenSupported()`가 false면 토글을 **숨긴다**(죽은 버튼 금지).
- ⚠️ **전체화면이면 Playwright의 `setViewportSize`가 실패한다.** e2e 컨텍스트는
  `localStorage.setItem("oneshot.fullscreen", "off")`로 **반드시 옵트아웃**한다(`e2e/tests/rummikub.spec.ts`의 `gameContext`).

### 8-9. 디자인을 바꾸면 e2e 스펙도 그 변경의 일부다

UI를 갈아엎으면 옛 셀렉터·옛 라벨을 검증하던 스펙이 무더기로 깨진다. 이건 회귀가 아니라 **계약 갱신**이다.
다만 **깨진 스펙을 지우지 말고 새 계약으로 다시 쓴다** — 그 스펙이 지키던 불변식은 여전히 유효하다.

**단언은 "우연"이 아니라 "불변식"에 건다.** 예: "타일이 줄어든다"는 넓은 화면에서 **줄일 필요가 없어서 틀린다.**
올바른 불변식은 *"넓은 폭보다 좁은 폭에서 타일이 더 작다 + 항상 2줄 + 스크롤 0"* 이다.
"필요한 만큼만"이 요구사항이면 테스트도 그렇게 써야 한다.

---

## 9. 방 수준 기능 — 나가기·방장·구경·이어하기·재촉/건너뛰기

> 규칙은 전부 서버(`server/src/rooms/PartyRoomCore.ts`)에 있고 `server/tests/RoomFeatures.test.ts`가 박제한다.
> 클라이언트는 `roomState`의 필드를 **읽어서 그릴 뿐** 같은 판단을 다시 하지 않는다(시작 가능 여부·건너뛰기 가능 시각을 직접 계산하지 않는다).

### 9-1. 멤버는 두 군데에 있다

| 어디 | 누구 | 받는 것 |
|---|---|---|
| `roomState.players` | 게임 중에는 **그 판의 좌석**만. 로비·결과에서는 모든 멤버 | 공개 + 자기 비밀 상태 |
| `roomState.spectators` | 게임 중의 관전자: 늦게 온 사람 + '이번 판은 구경'(`sittingOut`) | 공개 상태만 |

- 게임이 끝나면(결과·로비) 관전자는 다시 `players`로 돌아온다. 늦게 온 사람은 **다음 게임 시작 때** 좌석을 받는다.
- 멤버 전체가 필요하면 `allMembers(roomState)`, 내 기록은 `memberOf()`, 관전 여부는 `isWatching()`, 방장 여부는 `isActingHost()`를 쓴다
  (`client/src/room/members.ts`). **`roomState.players[id]`만 보면 관전 중인 사람(특히 방장)을 놓친다.**
- 관전 중인 방장도 방장 권한(설정·다음 라운드·다른 게임)은 그대로다. 서버가 그 액션을 받는다.

### 9-2. 나가기 두 가지

| 동작 | 메시지 | 자리 | 화면 |
|---|---|---|---|
| **방 나가기**(⋯ 메뉴, 결과 화면, 게임 틀) | `room:leave` → 서버가 닫힘 코드 `left`(4104)로 닫는다(이벤트 없음) | 없어진다(영구) | 홈, URL `/`, 토큰 삭제 |
| **기다리지 않고 홈으로**(재연결 배너) · 탭 닫기 · 네트워크 끊김 | 소켓만 닫힘 | 남는다(끊김 상태) | 같은 이름으로 **이어하기** 가능 |

- 스토어는 `leaveRoom()`(영구)과 `leave()`(소켓만)로 나뉜다. 헷갈리게 섞지 않는다.
- **연결이 끊긴 채로 [방 나가기]**(확인 창을 연 채 끊겼거나, 1.5초 안에 `left`로 안 닫힘): 화면은 바로 홈으로 가고, 토큰을 `localStorage`의 `oneshot.pendingLeave`에 남긴 뒤
  입장 옵션 `{ roomCode, reconnectToken, leave: true }`로 방에 알린다 — 지금 한 번, 그리고 **켤 때마다** 방이 받거나 방이 없어질 때까지. 서버는 그 자리를 접속시키지 않고 바로 내보낸다(알림은 `player_left` 하나, 토큰은 그 뒤 무효).
- 방장이 나가면 **들어온 순서로 다음 사람**이 방장이 된다(`successorOf()`). 확인 창이 "진행은 ○○에게 넘어가요"라고 미리 말한다.
- 마지막 사람이 나가면 방이 닫힌다.
- **초대 링크가 기억한 자리보다 우선이다.** 다른 방의 `/r/CODE`로 켜면 저장된 자리로 되돌아가지 않고 그 방의 참여 화면을 보인다(`useRoomStore`의 `linkedElsewhere`). 거기서 앉으면 **한 브라우저에 자리 하나** — 옛 방의 자리는 `leave: true`로 놓는다(옛 방에 끊긴 유령이 남지 않게). `/`로 켜면 예전처럼 기억한 방으로 돌아간다.
- 확인 창은 결과를 바꾸는 사실만 말한다(방장일 때 "다음 방장 · 민수", 대국의 "나가면 이 판 복귀 불가"). "자리 비움"·"마지막 사람이 나가면 방 종료"·"되돌리기 불가" 같은 안내는 넣지 않는다 — 기권·포기는 "관전 화면으로 이동" 한 줄.
- 공유 버튼은 `navigator.share({ url })` — 링크만 보낸다(카카오톡이 `text`를 두 번째 메시지로 보냈다).

### 9-3. 방장

- `hostPlayerId`(진짜 방장) · `temporaryHostPlayerId`(방장이 끊긴 동안 대신하는 사람). 화면에서 권한은 `player.isHost`(= 지금 진행하는 사람)로 본다.
- **방장 넘기기**(`room:transferHost`)는 진짜 방장만, 로비·결과에서만, 접속 중인 사람에게만 된다. 메뉴는 그 조건이 안 맞으면 항목 자체를 안 보인다.
- 좌석 표시: 방장 = 깃발, 임시 방장 = 깃발 + '임시'. '임시' 글자는 아바타 위에 얹어서 **손패 수 같은 다른 표시를 밀어내지 않는다.**
- 로비·결과 화면에서 소켓이 끊기면 상단바가 게임 화면과 같은 재연결 배너(`room/LinkLostBar.tsx`)로 바뀌고 시작·한 판 더 버튼이 잠긴다(눌러도 조용히 무시되던 버그).
- 방장이 바뀌면 서버가 `room:notice`(`host_changed`)를 보내고 토스트가 뜬다("민수 끊김 · 지우 임시 방장" 등).
  **임시 방장 승격은 즉시지만 알림은 `HOST_NOTICE_GRACE_MS`(3초) 뒤에 간다** — 방장이 새로고침만 한 경우(0.2초)에는 아무 토스트도 안 뜬다.

### 9-4. 구경과 시작 잠금

- `room:sitOut`으로 다음 판을 쉰다(자기 자리, 방장은 남의 자리도). 로비·결과에서만 바꿀 수 있다.
  **한 판만 유효하다**: 게임이 끝나거나 게임을 바꾸면 서버가 푼다(`releaseSitOuts`). 정원 초과라 누군가 꼭 쉬어야 하는 동안만 유지된다.
- **시작 가능 여부는 `roomState.startBlock`이 말한다**(`null`이면 시작 가능). `NOT_ENOUGH_PLAYERS` / `TOO_MANY_PLAYERS`와
  `seated`·`minPlayers`·`maxPlayers`가 온다. 로비는 이유 + 푸는 방법을 **방장과 참가자 모두에게** 보여 준다:
  "타일은 8명까지 · 지금 11명 / 3명이 구경해야 시작돼요" + `구경 n / 3명` + [이번 판은 구경] 토글.
- 구경 중인 사람은 로비 좌석에 눈 표시가 붙고(좌석 배치가 바뀌어 상태 글자가 안 보여도 남는다), 참가자 제목 옆에 "구경 중 n명"이 뜬다.
- 1:1 게임(체스·오목)은 3명 이상이어도 **시작이 잠기지 않는다**: 아무도 안 골랐으면 방장 + 먼저 들어온 사람이 두고 나머지는 자동 관전이다
  (서버 `tableFor`). 고르기 목록에는 "2명 대국 · n명 관전"으로 뜬다. 방장은 로비 카드의 멤버 칩으로 두 사람을 바꾼다(`games/duel/DuelLobby.tsx`의 `DuelLobbyCard`, 같은 `room:sitOut`).
- 로비 설정 카드(스도쿠·루프·체스·오목)는 껍데기 하나(`games/lobbySetup.tsx`의 `LobbySetupCard`, e2e는 `.ls-card[data-game=<id>]`·`.ls-card__edit`·`.ls-card__chips`, 방장 시트 `.ls-sheet`)이고 **게스트에게도 읽기 전용으로 보인다.** 고른 옵션은 방 상태 `selectedGameOptions`에 있고,
  카드는 방 값과 다를 때만 `room:selectGame`을 보낸다(마운트할 때마다 보내면 [한 판 더] 직후 `GAME_ALREADY_RUNNING` 토스트가 뜬다 — 실제로 그랬다).
  **고를 때 이 탭이 기억하는 옵션을 같이 싣는다**: `room:selectGame`은 `games/registry.tsx`의 `selectGameMessage(gameId)`로 만든다(로비 고르기, 홈에서 게임을 열고 방 만들기). 새 로비 옵션 게임은 `GAME_REMEMBERED_OPTIONS`에 한 줄 넣는다.
- **새 방은 아무 게임도 고르지 않은 채 시작한다**(`selectedGameId: null`). 로비 카드는 '게임 미선택' + 방장에게 [게임 고르기](1차, 폰·태블릿 — 넓은 화면은 옆 목록), 시작은 "게임 선택 필요"로 잠기고 참가자는 "방장 게임 선택 중"을 본다.
  `selectedGameId`를 읽는 곳은 `null`을 견뎌야 한다(결과 화면·참여 미리보기 포함).
- **오래 끊긴 사람은 자동으로 구경한다**: 게임을 시작할 때 60초 이상 끊겨 있던 멤버(`LONG_DISCONNECTED_MS`)는 이번 판을 쉰다. 그 때문에 최소 인원이 모자라면 아무도 쉬게 하지 않는다. 게임이 끝나면 다른 구경처럼 풀린다.

### 9-4b. 기권 (`room:forfeit`)

- 메시지 `{ type: "room:forfeit", clientActionId? }`. **게임 중에만**(설정 단계·로비·결과·관전자는 `INVALID_ACTION`, 게임이 없으면 `STALE_ACTION`) 받는다.
  이미 기권한 사람의 두 번째 `room:forfeit`(연타·엇갈린 전송)도 `STALE_ACTION`이다.
- 정책은 카탈로그 `forfeit`이 정한다: `"none"`(왕게임·라이어·바보 라이어·룰렛) 거절 · `"module"`(스도쿠·루프·체스·오목) 게임의 `forfeit()` 훅 ·
  `"remove"`(업스테이지·올아웃·주사위·스톱워치, 타일) 그 좌석을 게임에서 빼고 관전자로 옮긴다(`onPlayerRemoved`와 같은 경로) → 그 사람에게 바로 비밀 상태 `null`(또는 관전 상태).
- `"remove"` 기권은 `activeGame.forfeits`(`{id, nickname, avatarKey, at}`)에 남고, 결과 순위 맨 아래에 `forfeited: true`로 붙는다(**늦게 기권한 사람이 위**). 당첨자에서는 빠진다.
- 기권 뒤에도 최소 인원 규칙(§4-B)이 적용된다. 전원에게 `player_forfeited` 알림, 보낸 사람에게 `game:ack`.
  그 기권으로 게임이 로비로 끝나면 `game_canceled { reason: "forfeit", playerId }` — 본인에게는 "내 기권으로 게임 종료", 다른 사람에게는 "{name} 기권 · 인원 부족으로 게임 종료".
- 결과 화면의 기권 줄은 순위 칸에 숫자 대신 **"—"**를 그린다(`ResultRow`의 `forfeited`), 맨 아래.
- 경주 게임(스도쿠·루프)에서 **포기한 사람(기권 포함)·탈락한 사람은 당첨자가 아니다.** 아무도 못 푼 판은 아직 푸는 중인 단독 선두만 이긴다(투표로 끝났을 때) — 혼자 하다 포기한 판·선두가 포기한 판은 당첨자 없음.

### 9-5. 게임 중 입장과 이어하기 (참여 화면)

- 참여 화면은 `GET /api/rooms/:code/summary?nickname=`으로 방을 미리 본다: `hostNickname`("지은님의 방") · `phase` · `playerCount` ·
  `spectatorCount` · `joinsAsSpectator` · `resumeCandidate`.
- **방장이 막 시작해 아직 게임 안 설정 단계(`setup`)면** 새로 온 사람은 좌석을 받는다: 아무것도 나눠 주지 않았으므로 서버가 모듈을 다시 시작한다(`PartyRoomCore`의 `setupTakesNewcomer`). 정원이 찬 게임·1:1 게임은 예전처럼 관전. 참여 화면은 서버의 `joinsAsSpectator`를 따르고 "○○ 준비 중"을 보인다.
- **게임 중이면** 1차 버튼이 [관전하며 기다리기]가 되고 "다음 게임부터 참여"를 말한다. 들어가면 관전 화면이고, 관전 칩이 같은 말을 계속 보여 준다
  (홈 코드 칸으로 바로 들어온 사람도 본다). 테이블에는 "{이름} 관전 중" 토스트가 간다.
- 코드 칸은 초대 링크·`#CODE`·공백 섞인 값을 붙여 넣어도 코드만 뽑는다(`lobby/roomCode.ts`의 `parseRoomCode`). 입력에 `maxLength`를 걸지 않는다 — 브라우저가 먼저 잘라 "HTTP"가 됐었다.
- 홈·참여의 1차 버튼은 비워 둔 채로 **잠그지 않는다**: 누르면 이유("닉네임 필요")를 보여 주고 그 칸에 포커스를 준다(Enter도 같다).
- **친 이름이 끊긴 자리와 같으면**(`resumeCandidate`) 카드가 묻는다: [이어하기](1차, Enter) / [새로 참여](2차, "새로 들어오면 민수2로 앉아요").
  이어하기는 `join`에 `resume: true`를 붙인다. 홈의 코드 칸으로 들어와도 같은 이름이면 참여 화면으로 보내 같은 질문을 한다.
- 이어받으면 **옛 기기의 토큰은 보통 재접속에는 무효**가 된다. 옛 기기는 닫힘 코드 `takenOver` 4103(소켓이 살아 있을 때도, 재접속이 거절될 때도 같다)으로
  `SEAT_TAKEN_OVER` 상태 페이지('다른 기기에서 이어하고 있어요')에 떨어진다. 자리를 되뺏는 재연결 루프를 돌리지 않는다.
- **되찾기(reclaim)**: 밀려난 토큰은 그 멤버가 방에 있는 동안 **되찾기 토큰**으로만 살아 있다. 입장 옵션 `{ roomCode, reconnectToken, reclaim: true }`로 들어오면
  자리를 돌려받고, 나중 기기는 `takenOver` 4103으로 닫힌다. **되찾을 수 있는 건 그 자리의 원래 토큰(`reclaimHashes[0]`)뿐이다** — 이어받았다가 다시 밀려난 토큰은
  절대 못 되찾는다(이름을 가로챈 사람이 탭을 닫은 뒤 주인이 새 폰으로 이어받으면, 가로챈 사람은 그 폰에서 자리를 못 뺏는다). 원래 토큰이 되찾으면 그 뒤의 토큰은 전부 죽는다.
  `reclaim` 없는 보통 재접속은 여전히 `SEAT_TAKEN_OVER`다. 되찾으면 전원에게 `seat_reclaimed` 알림. 추방·나가기로 멤버가 사라지면 되찾기도 사라진다.
- **한 방의 멤버는 40명까지**(`MAX_ROOM_MEMBERS`) — 새 입장만 막고(`ROOM_FULL`, 닫힘 `joinRejected` 4100) 이어하기·재접속은 막지 않는다.
  꽉 찬 방에 새 사람이 오면 **그때만** 판에 앉아 있지 않은 멤버 중 가장 오래 끊긴 한 명을 내보내고(`player_left`) 자리를 준다. 끊긴 사람이 없으면 `ROOM_FULL`. 40명 미만에서는 끊긴 자리를 지우지 않는다.
- **⚠️ 서버가 `onJoin`에서 거절한 입장은 오류 이벤트가 클라이언트에 도착하지 않는다**(핸드셰이크가 끝나기 전에 닫힌다).
  닫힘 코드만 온다 → 서버는 `joinRejected` 4100의 닫힘 이유에 `ErrorCode`를 싣고, 클라이언트는 `transport/closeCodes.ts`의 `refusalFor`로 `JoinRefusedError(code)`를 만든다. 새 거절 사유를 만들면 `NAMED_REFUSALS`에도 넣는다.

### 9-6. 결과 화면 버튼

- **방장만** 다음 행동을 고른다: [다른 게임] + **[한 판 더](1차)**, 그 아래 [고르지 않고 로비로]. [한 판 더]는 `startBlock`이 있으면 잠긴다.
- **[한 판 더]는 메시지 하나다: `room:replay`**(결과 단계·방장만, 아니면 `STALE_ACTION`·`HOST_ONLY`). 서버가 한 번에 로비를 거쳐 같은 게임을 시작하고, 시작이 막히면 결과 화면에 남은 채 이유를 보낸다.
  1:1 대국의 흑백 바꾸기도 서버가 한다(`server/src/games/rematch.ts`: 체스 지정 색, 오목 `black` host↔guest). 클라이언트는 옵션을 고쳐 보내지 않는다.
- 참가자는 "방장 선택 중" 한 줄 + [방 나가기]. ⋯ 메뉴는 로비와 같다(`RoomMenu`).
- 루프(퍼즐 루프 방식)도 스도쿠와 같은 경쟁이다: 같은 문제(시드로 만든, 답이 하나뿐인 문제 — 보통은 추리만으로, 어려움은 가정이 필요)를 각자 판에서 풀고, 선이 답과 같아지는 순간 서버가 완성으로 친다. 진행 중에는 공개 상태에 "푸는 중/완성"만 있다(맞은 선 수를 보이면 한 줄씩 떠볼 수 있다). 투표로 끝나면 못 푼 사람은 맞은 선 − 틀린 선 순.
- **경주 게임(스도쿠·루프)의 종료 방식**은 방장이 로비 옵션에서 고른다(`finish`: `"all"` 모두 끝날 때(기본) · `"first"` 1등이 나올 때, `shared/src/games/race.ts`).
  `all`이면 다 풀거나 탈락하거나 **기권**(⋯ 메뉴, 확인 창)한 사람이 `WatchView`로 넘어가 순위에서 이름을 눌러 다른 사람의 판을 실시간으로 본다(폰은 왼쪽 아바타 레일 + 오른쪽 큰 판, 태블릿 이상은 짧은 행 목록 + 판). 모두 끝내거나 기권해야 끝난다.
  `first`면 처음 완성하는 순간 끝나고 나머지는 게임별 진행(스도쿠 채운 칸 · 루프 맞은 선 − 틀린 선)으로 순위가 난다.
  **남의 판은 아직 푸는 사람에게 절대 가지 않는다**: 서버 모듈의 `getStateFor`가 내 상태가 `playing`이 아닐 때만 `watch`를 싣고, 관전자는 `GameModule.getSpectatorState()`로 받는다.
  `privateOnly` 액션 뒤에는 방이 `getWatchers()`(판을 보는 좌석)와 관전자에게도 다시 보낸다(`PartyRoomCore.sendWatchStates`). 다른 게임에 관전 화면을 붙일 때도 이 두 훅과 `WatchView`를 쓴다.
- 스도쿠는 경쟁이다: 모두 같은 문제를 각자 판에서 푼다. 순위는 먼저 다 푼 순서, 그 아래는 탈락·미완성자를 채운 칸 수로. 모두 다 풀거나 탈락해야 끝나고, 오래 걸리면 끝내기 투표(다 푼 사람도 투표한다). 각자의 판은 비밀 상태로만 가고 공개 상태에는 진행 수만 있다.
- 1:1 게임은 자기 결과 화면(`DuelResult`)을 그리되 같은 버튼 규칙을 따른다. 색을 지정해 둔 대국은 [한 판 더]에서 흑백이 바뀐다(랜덤은 그대로).
- **[한 판 더]는 설정을 기억한다.** 게임 안 설정 단계의 값은 `games/frame/useSetupMemory.ts`(탭 단위 sessionStorage)로 되살린다 — 새 설정 항목을 만들면 여기에 넣는다.
- **끝내기 투표로 끝난 판**: 점수가 하나라도 났으면 결과 화면("투표로 종료")으로, 아니면 로비로 가면서 전원에게 `game_canceled` 알림이 뜬다. 말없이 로비로 보내지 않는다.
- 나가기 확인 창의 열림 상태는 스토어에 있다 — 창을 연 채로 방장이 게임을 시작해도 창이 남는다(예전에는 사라지고 게임에 끌려 들어갔다).

### 9-7. 재촉·건너뛰기 (`roomState.turnWait`)

- 서버가 "지금 누구를 기다리는지"를 준다: `actorId` · `since` · `disconnectedSince` · `timed` · `skipAllowedAt` · `nudgeAllowedAt`.
- **차례 시간이 도는 대기(`timed`)에는 방장 버튼이 없다** — 시간이 지나면 서버가 알아서 넘긴다. 무제한 설정만 해당한다(왕게임은 자기 ⋯ [건너뛰기]가 바로 넘긴다 — 틀은 `hostWait={false}`).
- 유예: 끊긴 사람은 10초 뒤 건너뛰기, 접속 중인데 가만히 있는 사람은 60초 뒤 재촉·건너뛰기(`SKIP_*_GRACE_MS`, 서버 강제).
- 틀이 방장에게만 그린다: 상태 줄에 "민수 끊김" + `끊김 0:07` 시계 → 유예가 지나면 [건너뛰기], 접속 중이면 [재촉하기](+[건너뛰기]).
  좌석 메뉴에는 두 버튼이 **잠긴 채로 남은 시간과 함께** 먼저 보인다("건너뛰기 · 0:42") — 왜 지금 못 누르는지 말한다(§7-5).
- 재촉(`room:nudge`)은 그 사람에게만 간다: 진동 + 토스트 "내 차례예요 · 방장이 기다려요". 건너뛰면 전원에게 `turn_auto` 알림이 간다.

### 9-7b. 프로토콜 4 — ack·버전·이유

- **`ROOM_PROTOCOL_VERSION = 4`**(닫힘 코드 표·`room:replay`·`leave: true`, 끝은 이벤트 대신 닫힘 코드로). 입장 옵션(shared `RoomJoinOptions`)의 `protocol`이 4보다 작거나 없으면 서버가 좌석을 잡기 전에 거절한다(`client.join`이 코드 **4010**·메시지 `CLIENT_OUTDATED`로 실패). 클라이언트는 이걸 "새 버전" 상태로 보여 준다.
- **`game:ack` `{ clientActionId, actionSeq }`**: 받아들여진 게임 액션(그리고 `room:forfeit`)마다 보낸 사람에게, **그 액션이 만든 `room:state` 다음에** 간다.
  `privateOnly` 액션(스도쿠 메모 등)도 ack를 받되 `actionSeq`는 그대로다. 거절·STALE에는 ack가 없다(오류 이벤트가 같은 `clientActionId`로 간다).
- `game_canceled` 알림에 `reason: "vote" | "notEnoughPlayers" | "forfeit"`가 붙는다(`"forfeit"`이면 `playerId` = 기권한 사람).
- 1:1 게임: `roomState.tableIds`가 로비·결과에서 다음 판에 앉을 두 사람이다(게임 중, 그리고 1:1이 아닌 게임에서는 `null`). [한 판 더]는 직전 판의 두 사람을 먼저 앉힌다.
- 경주 게임의 남의 판 보기(`watch`)는 **방 틱(250ms)마다 한 번으로 묶여** 간다(보는 사람당 초당 최대 4번, 마지막 상태는 반드시 간다, 게임이 끝나면 버린다). 둔 사람 자신은 바로 받는다.
- 결과 화면에서 추방된 사람의 순위 줄은 남고, 이름·캐릭터는 `activeGame.departed[id]`에 있다.

### 9-8. 늦은 탭은 조용히 삼킨다 (`STALE_ACTION`)

- 서버가 시간 초과로 대신 처리한 직후의 내 탭, 같은 `clientActionId`의 두 번째 전송은 `STALE_ACTION`으로 돌아온다.
- **관전자의 게임 액션도 `STALE_ACTION`이다**(기권한 사람의 늦은 탭, 관전자의 룰렛 `reveal`·끝내기 투표, 관전 중인 방장의 좌석 전용 동작).
  룰렛 공개는 좌석이나 방장만 보낸다 — 방 시계(틱)가 어차피 처리한다. 체스·오목의 시간 초과는 방 시계만 처리한다(클라이언트가 보내지 않는다).
  **토스트도 오류 화면도 없다.** 다만 그 id의 전송 중 잠금은 풀리고 `rejectSeq`가 올라간다(§7-5, §9-8b).
- 액션에 `basedOnSeq: roomState.activeGame.actionSeq`를 실어 보내면 서버가 "옛 상태를 보고 누른 탭"을 가려낸다.
- 설정 단계의 [시작]·업스테이지 [이 순서로 시작]을 두 번(또는 두 사람이 동시에) 눌러도 두 번째는 `STALE_ACTION`이다(`server/tests/DuplicateStart.test.ts`).
  로비 밖에서 늦게 도착한 `room:selectGame`, 게임 중에 온 두 번째 `room:startGame`(예전 `GAME_ALREADY_RUNNING`), 두 번째 [다음 라운드]도 같다.

### 9-8b. 클라이언트 계약 — 게임 액션·종료 투표·기권·되찾기·새 버전

- **게임 액션은 `useRoomStore.getState().sendGameAction(type, payload?, { gated?, track? })`로만 보낸다**(훅은 `games/frame`의 `useSendGameAction`). `clientActionId`를 붙이고 그 id를 돌려준다(연결이 끊겼으면 `null`, 아무것도 안 보냄).
  - `gated: true` — 차례·단계에 묶인 액션(시작·다음 라운드·내기·패스·투표·설정·대국 수). `basedOnSeq`(지금 `activeGame.actionSeq`)를 실어 옛 화면을 보고 누른 탭이 조용히 STALE이 되게 한다.
    **경주 입력(스도쿠 숫자·메모, 루프 선)과 스톱워치 시작·정지에는 붙이지 않는다** — 남의 진행으로 seq가 계속 올라 정상 입력이 버려진다.
  - `track` (기본 true) — 스토어의 `pendingActions`에 id를 올려 둔다. ack·같은 id의 오류·5초 중 먼저 오는 것이 내린다. 연타 입력(경주 칸, 룰렛 공개)은 `track: false`.
  - 화면: 버튼 잠금은 `const { busy, run } = useActionLock(); run("dice:roll", undefined, { gated: true })`. 낙관적 표시(체스·오목의 둔 수)는 id를 들고 `useActionPending(id)`로 본다.
    거절로 되돌릴 낙관적 층(스도쿠·루프·스톱워치 시계)은 `rejectSeq`(id가 있는 오류마다 증가)를 지켜본다. 옛 `errorSeq`·`useLockRelease`는 없다.
    낙관적 층은 **실제로 보낸 것만**(`sendGameAction`이 `null`이면 아무것도 안 얹는다) 얹고, **칸·선마다 따로 늙는다**(스도쿠 숫자 5초·메모 2.5초, 루프 선 5초 —
    하나의 타이머를 다시 거는 방식은 계속 입력하는 동안 잃어버린 입력을 영원히 남겼다). 루프는 연결이 끊기면 층을 비우고 판을 잠근다(`loop/overlay.ts`).
  - **서버 시각과 이 기기 시계는 다르다.** 스토어가 방 상태가 올 때마다 `updatedAt`으로 차이를 재고(최근 16개 중 최솟값, 재접속 때 초기화 — `app/serverClock.ts`),
    `useServerSkew()`가 그 값(ms, 이 기기 − 서버)을 준다. 서버 시각(마감·`since`·쿨다운·룰렛 시작)을 `Date.now()`와 비교하기 전에 더한다.
    틀은 `status.timerUntil`과 `turnWait`의 시각에 스스로 더한다 — 게임은 서버 시각을 그대로 넘기고, 이 기기 시계로 잰 값(왕게임 공개 대기)은 `- skew`로 넘긴다.
- **방 메시지 중 ack를 받는 것**(`room:forfeit`·`room:proposeEnd`·`room:voteEnd`)은 `sendRoomAction(message)`로 보낸다 — 게임 액션처럼 `clientActionId`를 붙이고 `pendingActions`에 올린다.
- **종료 투표는 틀의 `useEndVote({ roomState, currentPlayerId, open, lockedReason? })`**가 ⋯ 항목(`menu`)과 밴드(`endVote`)를 같이 만든다.
  방 상태의 `activeGame.endVote`·`endVoteCooldownUntil`을 읽고 `room:proposeEnd`/`room:voteEnd`를 보낸다. 표를 낼 수 있는지는 "그 판의 좌석인가"(`roomState.players`)다.
  찬성 수·정족수는 서버의 `agreeCount / connectedCount / needed`를 그대로 쓴다(화면이 다시 세지 않는다). 투표가 열려 있으면 메뉴 항목은 숨고, 재제안 대기는 항목 아래 남은 초로 보인다.
- **기권은 틀이 단다.** 카탈로그 `forfeit`이 `"none"`이 아니고 내가 그 판의 좌석이면 ⋯ 메뉴에 `[data-item="forfeit"]` + 확인 창(`frame.forfeit.*`) → `room:forfeit`.
  게임은 `forfeit={{ available, inMenu?, label?, title?, body?, confirmLabel?, cancelLabel? }}`로 언제 되는지와 문구만 정한다(스도쿠·루프=`race.giveUp.*`, 체스·오목=`duel.resign.*`).
  넓은 화면의 대국 패널은 `DuelActions`가 같은 확인 창을 연다(`useFrame().openForfeit`). 게임이 기권 메뉴·확인 창을 따로 만들지 않는다.
  결과: `ResultsScreen`이 `forfeited` 순위 줄을 맨 아래 `.result-row.is-forfeit[data-forfeit="1"]`("기권", 첫째·꼴찌 표시 없음)로 그리고, 이름은 `players → spectators → activeGame.departed → forfeits` 순으로 찾는다.
  당첨자가 없는 결과(`winnerPlayerIds` 빈 배열)에는 첫째 표시·우승 카드가 없다.
- **되찾기**: 이어하기에 밀려난 기기는 그 토큰을 `localStorage`의 `oneshot.reclaimToken`에 남긴다(같은 브라우저의 다른 탭이 가져가도 같다). '다른 기기에서 이어하는 중' 페이지의 [여기서 이어하기]가
  `reconnect({ force: true, reclaim: true })`로 들어간다(지금 토큰이어도 서버는 보통 재접속으로 받는다). 서버가 거절하면 되찾기 토큰을 지운다(`SEAT_TAKEN_OVER`면 `state.takenOver.reclaimFailed` 토스트와 그 페이지, 자리·방이 사라진 `RECONNECT_FAILED`면 홈). 네트워크로 못 닿으면 같은 페이지·토큰을 남기고 연결 실패 토스트. 앉으면 되찾기 토큰을 지운다.
  **새로고침해도 그 페이지가 돌아온다**: 앱이 자리 토큰 없이 되찾기 토큰만 들고 켜지면, 홈(`/`)이나 그 방의 초대 링크(`/r/CODE`)에서 같은 페이지를 다시 보인다(`app/reclaimOffer.ts`, 다른 방 링크는 그대로 참여 화면).
  저절로 되찾지 않는다 — 버튼만 되찾는다. 그 페이지의 [홈으로]는 되찾기를 포기한 것이라 토큰을 지운다.
- **새 버전(4010 `CLIENT_OUTDATED`)**: 스토어가 재연결을 멈추고 한 번 새로고침한다(`app/freshBuild.ts`, 1분에 한 번, sessionStorage `oneshot.chunkReloadAt`).
  그래도 거절되면 `states.tsx`의 `outdated` 페이지("새 버전 준비됨" + [새로고침]). 재접속 토큰은 남겨서 새로고침하면 같은 자리로 돌아간다.
  자리가 없는 새 만들기·참여에서 거절되면 `outdatedNew`("새로고침 후 다시 시도") — 같은 자리로 돌아간다고 말하지 않는다.
- **청크 받기 실패로 새로고침하는 건 지금 화면에 필요한 청크뿐이다**(`useLoaded` → `loadNeededChunk`: 한 번 더 받아 보고 또 실패하면 `reloadForFreshBuild`).
  방에 들어올 때 전부 미리 받는 `preloadGameScreens`와 테마 굵은 글꼴 CSS의 실패는 조용히 넘긴다. 전역 `vite:preloadError` 리스너는 두지 않는다(멀쩡한 화면에서 쫓겨난다).
- **자리 되찾기는 루프 하나다**(`app/seatLoop.ts`의 `runSeatLoop`, 켤 때 10초·끊겼을 때 30초에서 포기):
  - 시도는 **한 번에 하나**(루프가 바뀌어도 앞 시도가 끝나야 다음이 나간다) — 같은 토큰의 소켓 두 개가 서로를 '이어받음'으로 닫는 일을 막는다.
  - 시도마다 시간 제한이 있다: 매치메이크 요청 8초(XHR timeout으로 끊음) · 소켓이 `room:joined`를 받기까지 8초(소켓을 닫음). colyseus.js `join()`은 시간 제한도 취소도 없어서 쓰지 않는다.
  - 포기한 뒤(또는 다른 입장이 시작된 뒤)에 늦게 앉은 시도는 조용히 나간다(`leaving` 표시) — 자리를 가져가지 않는다.
  - 방이 없으면 바로 멈춘다(켤 때는 그 경로의 화면, 끊겼을 때는 `roomGone` '끝난 방' 페이지 + [새 방 만들기]/[홈으로]). 거절은 바로 최종이다.
  - 429는 자리에 대한 판정이 아니다: 토큰을 남기고 10초 쉬었다 다시. 그 밖의 실패는 2초 뒤 다시.
  - 포기해도 토큰을 남긴다: 켤 때는 연결 실패 토스트, 끊겼을 때는 `reconnectFailed` 페이지(그 [다시 시도]가 같은 토큰으로 다시 붙는다).
- **앱이 다시 보일 때(`visibilitychange`)·`online` 때** 소켓에 `hello`를 보내 5초 안에 아무 답이 없으면 죽은 링크로 보고 되찾기 루프로 간다.
- 방 만들기·참여가 HTTP 429(`RATE_LIMITED`)로 막히면 `error.RATE_LIMITED` 토스트("요청이 너무 잦음 · 잠시 뒤 다시 시도")를 띄우고 입력한 폼을 그대로 둔다.
- **닫힘 코드는 shared `CLOSE_CODES` 한 표다**: `joinRejected` 4100 · `kicked` 4101 · `roomClosed` 4102 · `takenOver` 4103 · `left` 4104 · `serverRestart` 4105 · `createRefused` 4110 · `codeRequired` 4111 · `outdated` **4010**(옛 클라이언트도 알아들어야 해서 그대로).
  영구적인 끝은 **닫힘 코드로만** 알린다(옛 `room:left`·`room:takenOver`·`ROOM_CLOSED` 이벤트는 없다). 클라이언트는 `transport/closeCodes.ts`의 `endForCloseCode`로 읽는다:
  `kicked`·`roomClosed`·`left`·`takenOver`·`outdated`만 최종이고, `serverRestart`·Colyseus 4000·1006·모르는 코드는 전부 되찾기 루프로 간다.
  4000은 서버 종료 때와 **내가 나갈 때** 둘 다 오므로, 전송은 내가 `leave()`를 부른 뒤의 닫힘을 `leaving` 표시로 걸러 보고하지 않는다.
  입장 거절(4100)은 닫힘 이유에 `ErrorCode`를 싣는다(`ROOM_FULL`·`ROOM_NOT_FOUND`·`INVALID_NICKNAME`…) — 클라이언트가 그걸로 맞는 상태 페이지를 고른다.
- 서버 이벤트는 스토어의 이벤트 표(`ServerEvent["type"]` 전부를 키로 가진 객체)로, 알림 문구는 `noticeText`의 빠짐없는 `switch`로 처리한다 — 새 이벤트·알림 종류를 만들면 타입 검사가 그 자리를 가리킨다.
- 주소창은 스토어가 `room:state`를 받을 때 한 곳에서 맞춘다(`syncRoomUrl`). 방에서 나가는 길은 전부 `exitRoom` 하나를 지난다.
- 오류 이벤트에는 `retryable`이 없다. 옛 `room:updateNickname`·`ROOM_EXPIRED`·`ERROR_MESSAGES`·`COLYSEUS_RECONNECT_WINDOW_SECONDS`는 지워졌다. 429 본문은 어디서나 `{ code: 429, error: "RATE_LIMITED" }`(shared `RATE_LIMITED_BODY`).
- 게임이 바뀌면(`gameId:startedAt`) 스토어가 이전 비밀 상태를 지운다 — 새 게임 화면이 옛 판의 손패를 한 프레임도 받지 않는다.
- 알림 토스트: `seat_reclaimed` "{name} 원래 기기로 복귀" · `player_forfeited` "{name} 기권"(본인에게는 안 뜸) · `game_canceled`의 `reason: "notEnoughPlayers"`는 "인원 부족으로 게임 종료", `"forfeit"`는 본인 "내 기권으로 게임 종료" / 다른 사람 "{name} 기권 · 인원 부족으로 게임 종료".
- 연결이 끊기면 기권 확인 창은 저절로 닫힌다(⋯ 항목은 잠긴 채 남는다) — 눌러도 아무 일 없는 확인 버튼을 두지 않는다.
- 1:1 결과 화면(`DuelResult`)의 [방 나가기]는 `RoomMenu`의 나가기 확인 창 하나를 연다(스토어 `leaveAsk`, 결과 화면과 같다).
- 여정 e2e: `room-forfeit.spec.ts`(주사위=빼기 정책·체스=모듈 정책) · `room-reclaim.spec.ts` · `room-protocol.spec.ts`(옛 프로토콜 → 새로고침 → 새 버전 페이지).

### 9-9. 알림 토스트 (`room:notice`)

| kind | 문구(i18n `notice.*`) |
|---|---|
| `host_changed` | 끊김→임시 / 돌아옴 / 넘김·나감. 내가 대상이면 "내가…"로 바꿔 말한다 |
| `seat_resumed` | "민수가 다른 기기에서 이어해요"(본인에게는 안 뜬다) |
| `player_left` | "민수 퇴장" |
| `game_canceled` | "투표로 게임 종료"(점수 없이 투표로 끝나 로비로 갈 때, 전원). `reason`이 `"notEnoughPlayers"`면 "인원 부족으로 게임 종료", `"forfeit"`면 본인 "내 기권으로 게임 종료" / 다른 사람 "{name} 기권 · 인원 부족으로 게임 종료" |
| `seat_reclaimed` | "민수 원래 기기로 복귀"(원래 주인이 자리를 되찾음, 본인에게는 안 뜬다) |
| `player_forfeited` | "민수 기권"(본인에게는 안 뜬다) |
| `turn_auto`(skip) | "민수 차례를 건너뛰었어요" / 본인에게 "방장이 내 차례를 건너뛰었어요" |

- **게임 화면에서는 토스트가 상단바 위에 뜨고 탭을 받지 않는다**(`pointer-events: none`). 아래쪽에 띄우면 손패·숫자판을 덮고 첫 탭을 삼킨다(업스테이지·스도쿠에서 실제로 그랬다).
- 알림은 id만 싣고 온다. 이름은 가진 방 상태에서 찾는다. **내 입장 과정에서 온 알림은 버린다**(새로고침할 때마다 자기 복귀 토스트가 뜨지 않게).
- 비밀은 절대 싣지 않는다(서버 규칙). 시간 초과 자동 처리는 알림이 아니라 게임 공개 상태의 `lastAuto`로 읽는다.

