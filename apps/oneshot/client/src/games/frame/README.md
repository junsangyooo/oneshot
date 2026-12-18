# 게임 틀 (GameFrame)

모든 게임 화면이 같이 쓰는 껍데기다. 게임은 **무대(Stage)와 내 비밀 칸(PrivateZone)만 직접 그리고**, 나머지는 데이터로 넘긴다.
계약 원본은 `product/frame-contract.md`(마지막 절 "인원별 플레이어 표시"가 우선), 선례는 `games/dice`, `games/roulette`.

미리보기: `/_frame?n=8&turn=1&vote=1&host=1&select=1&watch=1&display=<variant>&density=chip|line|full&wait=idle|off&offer=1&side=1` (가짜 플레이어로 틀만 띄운다. 이 페이지는 "table" 게임이라 폰에서 줄이 나오고, `display=chip`·`density=chip`이면 상단바 칩.
`wait`은 `host=1`과 같이 써야 방장의 재촉·건너뛰기가 보인다).

## 1. 가장 짧은 예

```tsx
import { ActionDock, GameFrame, seatsFromRoom } from "../frame";
import type { GameScreenProps } from "../manifest";

export const FooGameScreen = ({ roomState, currentPlayerId }: GameScreenProps) => {
  const pub = roomState.activeGame?.publicState as FooPublicState | undefined;
  const frame = { gameId: "foo" as const, roomState, currentPlayerId, className: "scr--foo" };
  if (!pub) return <GameFrame {...frame} status={{ title: "" }} loading />;

  return (
    <GameFrame
      {...frame}
      round={{ current: pub.round, total: pub.totalRounds }}          // 상단바 R2/5
      status={{ title: "민수 차례", detail: lockReason, timerUntil: pub.deadline }}
      players={{
        turnBased: true,
        seats: seatsFromRoom(roomState, currentPlayerId, (p) => ({
          state: p.id === pub.turnId ? "turn" : pub.passed.includes(p.id) ? "pass" : null,
          count: `${pub.handSizes[p.id]}장`,
        })),
      }}
      privateZone={<FooHand />}
      dock={
        <ActionDock>
          <Button size="lg">패스</Button>
          <Button kind="primary" size="lg" disabled={!canPlay}>내기</Button>
        </ActionDock>
      }
    >
      <FooTable />                                                    {/* 무대 */}
    </GameFrame>
  );
};
```

게임 CSS는 `games/foo/foo.css`에 `.scr--foo …`로 스코프하고 `main.tsx`의 `frame.css` 아래에 import 한 줄을 추가한다
(`design/design.test.ts`의 `GAME_CSS`에도 넣으면 색 리터럴·없는 토큰을 잡아 준다).

## 2. `GameFrame` props

| prop | 뜻 |
|---|---|
| `gameId` `roomState` `currentPlayerId` | 필수. 게임 이름·방 코드·19+ 칩·룰 시트 내용을 여기서 꺼낸다 |
| `className` | 게임 스코프 클래스(`scr--foo`) |
| `subtitle` | 상단바 게임 이름 뒤에 붙는 말("설정") |
| `round` | `{ current, total?, unit?: "round" \| "game" \| "turn" }` → `R1/3` · `판 2/5` · `턴 14`. 라운드가 없으면 `null` |
| `status` | `{ title, detail?, timerUntil?, progress?, end?, quiet? }`. 첫 줄은 누구 차례/내 할 일, 둘째 줄은 **잠긴 이유일 때만**. `timerUntil`은 **서버 시각**(epoch ms, 틀이 `useServerSkew()`를 더해 이 기기 시계로 센다 — 이 기기 시계로 잰 값이면 `- skew`로 넘긴다) 타이머 칩, `progress`("굴림 2/6")는 진행 칩. `quiet: true`면 줄이 보이지 않고 화면 낭독기만 읽는다(무대가 이미 말할 때 — 올아웃: 차례는 빛나는 좌석, 낼 카드는 올라간 카드, 시계는 게임이 `Timer`로 직접 단다). 방장 대기·연결 끊김이 생기면 틀이 다시 보인다 |
| `players` | 아래 3절 |
| `children` | 무대. `stageBare`면 테두리 패널 없이 |
| `loading` | 게임 상태 도착 전: 무대 자리 표시 + 상태 줄 "불러오는 중" |
| `privateZone` | 손패·비밀 카드. 없으면 생략 |
| `dock` | `<ActionDock>` 안에 버튼. **내 행동이 없으면 `null`**(도크가 접히고 이유는 `status`가 말한다). 1차 버튼은 `kind="primary"`로 마지막에 |
| `endVote` | `{ agree, reject, connected, needed, voted, onVote }` → 상단바 밴드. 항복 투표처럼 "끝내기 투표" 제목 아래 **접속한 좌석마다 칸 하나**(찬성은 왼쪽부터 초록, 반대는 오른쪽부터 빨강, 나머지는 빈칸, 과반이 되는 칸은 테두리가 굵다) + [찬성]/[반대]. 숫자 문장은 `aria-label`에만 있다. 분모는 **접속 인원**. 모달이 아니라 보드가 계속 눌린다. 직접 만들지 말고 `useEndVote({ roomState, currentPlayerId, open, lockedReason? })`가 돌려주는 `{ menu, endVote }`를 넘긴다. 투표는 방의 것(`activeGame.endVote`, 메시지 `room:proposeEnd`/`room:voteEnd`)이고 수는 서버의 `agreeCount/connectedCount/needed`다. `open`은 지금 제안할 수 있는 단계인지(게임 규칙의 세부 거절은 서버가 이유 키로 돌려준다) |
| `forfeit` | 기권 설정 `{ available, inMenu?, label?, title?, body?, confirmLabel?, cancelLabel? }`. 카탈로그 `forfeit`이 `"none"`이 아니고 내가 좌석이면 틀이 ⋯ 항목 `data-item="forfeit"` + 확인 창 → `room:forfeit`을 단다. `available`은 지금 기권이 되는지, `inMenu: false`면 메뉴 대신 게임이 `useFrame().openForfeit`로 연다(넓은 화면 대국 패널). 연결이 끊기면 확인 창은 저절로 닫힌다. 결과의 기권 줄(`ResultRow`의 `forfeited`)은 순위 칸이 "—"다 |
| `menu` | ⋯ 메뉴에 넣을 게임 항목 `{ id, label, sub?, icon?, disabled?, onSelect }`. 잠긴 항목은 `disabled` + `sub`에 이유("2라운드부터") |
| `rules` | 룰 시트 내용을 덮어쓸 때만. 기본은 i18n `howto.<id>.1~3` + `gamehint.<id>` + `<id>.rules.pN` |
| `adult` | 19+ 칩 강제 |
| `spectator` | "관전 중" 칩만 강제(1:1 게임의 결과 단계에서 두지 않은 사람 등) — 도크·비밀 칸은 게임이 넘긴 그대로다. **방 수준 관전자(늦게 온 사람·구경)는 틀이 `roomState.spectators`에서 스스로 알고**, 그때만 비밀 칸·도크를 뗀다 |
| `privateCover` | 비밀 칸 **위에 덮는** 가림막(`useHandCover` + `HandCover`). 손패를 언마운트하면 안 되는 게임용(타일) |
| `offer` | 플레이어끼리의 제안 칩(무승부·무르기)을 상단바 아래 밴드에. 투표처럼 보드를 막지 않는다 |
| `side` | 보조 패널(기보·메모). 태블릿·넓은 화면은 무대 옆 열, 폰은 무대 아래 띠 |
| `hostWait` | `false`면 틀이 `turnWait`의 재촉·건너뛰기·끊김 시계를 달지 않는다(게임이 자기 건너뛰기를 가질 때 — 왕게임의 ⋯ [건너뛰기]는 유예 없이 바로) |
| `leaveNote` | 방 나가기 확인 창 본문(잃는 게 있을 때: "지금 놓은 패는 사라져요") |

틀이 알아서 하는 것(게임이 만들지 않는다): 상단바 `?` `⚙` `⋯`, 룰 시트, 설정 시트, 방 나가기 확인(⋯ 메뉴와 **브라우저 뒤로가기**),
재연결 배너(상단바를 덮고 도크·비밀 칸을 흐리게 잠금, "기다리지 않고 홈으로"), 방장 좌석 메뉴(재촉·건너뛰기·내보내기), '+n' 전체 목록 시트, 토스트(App의 공용 `Toast`).

방 수준 동작도 틀이 한다(규칙은 `AGENTS.md` §9):

| 무엇 | 틀이 하는 일 |
|---|---|
| **관전자** | `currentPlayerId`가 `roomState.players`에 없으면 관전이다. "관전 중" 칩, 비밀 칸·도크 제거(관전 중인 **방장**의 도크는 남긴다 — 설정·다음 라운드), 루트에 `data-watching="1"`. 나 표시는 자연히 0개 |
| **방 나가기** | ⋯ 메뉴·뒤로가기 → 확인 → `room:leave`(자리를 버림). 방장이면 "진행은 ○○에게 넘어가요"를 덧붙인다. 재연결 배너의 [기다리지 않고 홈으로]는 자리를 남긴다 |
| **게임 변경** | 공개 상태의 `phase`가 `"setup"`이면 방장에게 ⋯ 메뉴 항목과 `SetupFrame` 설정 카드 머리의 ✕(`.gf-setup__close`)로 `room:returnToLobby` (로비에 고르기 시트가 열린다) |
| **재촉·건너뛰기** | `roomState.turnWait`(차례 시간이 없는 대기)를 읽어 방장에게만: 상태 줄에 "○○ 끊김" + `끊김 0:07` → [건너뛰기] / [재촉하기]. 좌석 메뉴에는 잠긴 버튼 + 남은 시간 |
| **임시 방장** | 깃발 + 아바타 위 '임시'. 좁은 좌석에서도 손패 수를 밀어내지 않는다 |

무대 안에서 틀 정보를 쓰려면 `useFrame()` → `{ band, openRules, openPlayers, locked, openSeatMenu, openForfeit }`. 게임 액션은 `useSendGameAction()` · 버튼 잠금은 `useActionLock()` · 낙관적 표시는 `useActionPending(id)`(AGENTS.md §9-8b).
`openSeatMenu`는 방장에게만 있다. **무대에 좌석을 직접 그리면 `Seat` 대신 `StageSeat`를 써서** 좌석 메뉴가 사라지지 않게 한다.

## 3. 플레이어 표시 (`players`)

**플레이 화면은 혼자 할 때처럼 크다**(소유자 결정). 그래서 플레이어 표시는 인원보다 먼저 **게임이 무엇에 관한 것인지**로 정한다.
매니페스트의 `layout.focus`가 그것이다(`games/<id>/manifest.ts`, **필수** — 타입이 강제하고 `games/assembly.test.ts`가 모든 게임을 확인한다).

| `focus` | 게임 | 세로 폰(<600) | 가로 폰(높이<500) | 태블릿 · 넓은 화면 |
|---|---|---|---|---|
| `board` | 스도쿠·루프·스톱워치(각자 판을 동시에) | `chip` 상단바 칩 | `chip` | `grid` · `rail`(아래 표) |
| `table` | 업스테이지·올아웃(차례 + 손패), 타일 | `line` 상대 한 줄(13명+ 차례 중이면 `window`) | 레일(아래 표) | 아래 표 |
| `seats` | 왕게임·라이어·바보 라이어 | 아래 표 | 아래 표 | 아래 표 |
| `stage` | 주사위·룰렛 | 없음 — 무대에 `StageSeat`로 직접 | | |
| `duel` | 체스·오목 | 없음 — 대국 바(`duel/`) | | |

```ts
players={{
  display: "auto",        // 기본. 크기 구간 × focus × 인원으로 틀이 고른다
        // "stage": 무대에 합침(게임이 격자·원판·둘레로 직접 그림) → 틀은 플레이어 줄을 안 그린다
        // "none": 표시 없음.  변형 이름을 직접 주면 강제
  density,                // 선택: "chip" | "line" | "full" — focus가 고를 것을 이 게임만 바꿀 때("full" = 아래 인원표)
  seats,                  // 생략하면 seatsFromRoom(roomState, currentPlayerId)
  turnBased: true,        // 한 명씩 차례인 게임: 폰 13명 이상에서 '차례 창'
  order,                  // 진행 방향의 차례 순서(패스·다 낸 사람은 게임이 빼서 준다)
  select: { candidates, onPick, reasonFor },   // 좌석을 입력으로 쓰는 단계
}}
```

**`chip`**(`.gf-chip`, 상단바 제목과 아이콘 사이의 44px 버튼): 나를 뺀 다른 사람들. 1명이면 그 사람 얼굴 + 진행("28/81"·"1등"·"포기"·"탈락"),
2명 이상이면 얼굴 3개까지 겹쳐서 + 배지(끊김 · 순위 `place` · ✓) + "+n". 얼굴은 끝낸 사람(순위 순) → 끊긴 사람 → 자리 순으로 받고, "+n" 뒤에 끊긴 사람이 있으면 "+n"에 끊김 배지가 붙는다. 칩의 `aria-label`이 같은 내용(상대 1명이면 이름과 진행, 여럿이면 완료·끊김 인원)을 말로 싣는다. 폰에서 값은 잘리지 않는다 — 좁으면 제목이 먼저 줄고, 잘린 옵션(난이도 등 `subtitle`)은 `?` 규칙 시트 맨 위에 그대로 있다.
줄 칸(`mini`)의 임시 방장은 깃발에 '임시'가 붙는다(큰 좌석의 '임시' 꼬리표와 같은 뜻).
누르면 전체 목록 시트(사람마다 진행, 방장은 거기서 좌석 메뉴 — 재촉·건너뛰기·내보내기). **내 진행은 상태 줄**에 있으니 칩에 넣지 않는다.
라벨은 `frame.players.chip`("참가자 3명 · 목록 열기"). 360px 상단바에서는 제목이 말줄임으로 먼저 줄어든다. 좌석을 고르는 단계면 시트에서 고른다.

**`line`**(`.gf-players--line`, 한 줄 44px): 나를 뺀 상대들을 **내 다음 자리부터** 테이블 순서로, 칸 하나 = `Seat shape="mini"`(`.gf-seat--mini`):
32px 아바타 · 아바타 아래 가장자리에 손패 수(`count`, 없으면 `note`) · 상태 핀 하나(끊김 > 차례 ▶ > 해야 함 > 패스 > 냈음) · 방장 깃발/왕관. 차례 칸은 차례 색.
이름은 칸의 `aria-label`/`title`("지영 · 7장 · 차례"). 줄 폭을 **재서**(ResizeObserver) 칸 수를 정하고, 다 안 들어가면 차례 > 해야 함 > 끊김 > 나머지 순으로 남기고 "+n"(끊김 배지 포함)이 마지막 칸을 쓴다 —
**차례인 사람은 절대 "+n" 뒤로 가지 않는다**. 내 손패는 비밀 칸, 내 할 일은 상태 줄이 말한다.

**`WatchView`가 무대에 있으면**(다 푼 사람·관전자의 순위표) 틀의 플레이어 표시는 비켜선다 — 순위표가 이미 모두를 보여 준다. 목록은 ⋯ 메뉴의 `[data-item="players"]`("참가자 n명")로 한 탭 거리다.
게임이 할 일은 없다(`WatchView`가 `useFrame().setWatchView`로 알린다).

`density: "full"`(그리고 focus `seats`)의 인원표 — **2명도 3~6명과 같다**(2명용 마주 보기 배치는 없다):

| 인원 | 세로 폰(<600) | 가로 폰(높이<500) | 태블릿(600~1199) | 넓은 화면(≥1200) |
|---|---|---|---|---|
| 1 | 없음 | 없음 | 없음 | 없음 |
| 2~6 | `strip` 가로 줄 | `rail` 64폭 | `grid` 72px | `rail` 220폭 |
| 7~8 | `rows2` 2줄 전체 | `rail2` 2열 | `grid` | `rail` |
| 9~12 | `rows2` | `railCompact` +n | `grid` | `rail2` 2열 |
| 13~24 | `window`(차례 게임) / `compact` +n | `railCompact` | `grid`(30명까지) | `rail2` |
| 25+ | 위와 같음 | `railCompact` | 31명부터 `compact` | `railCompact` |

판정 함수는 `playerVariantFor(band, count, turnBased, focus, density?)`(순수 함수, `layout.test.ts`). 줄·칩에 누가 남는지는 `lineSeats`·`chipSeats`.

### 좌석 상태 어휘 (`FrameSeat`)

| 필드 | 화면 |
|---|---|
| `state: "turn"` | 차례 칸 색 + ▶. **한 명만.** 둘 이상 주면 첫 번째만 남는다. 동시 진행 단계에서는 0명 |
| `state: "must"` | 해야 함(이 사람을 기다림): 점선 테두리 + 시계 |
| `state: "done"` / `"pass"` / `"out"` | 냈음 ✓ / 패스 / 흐림 |
| `count` | "7장" 같은 수. **끊겨도 그대로 보인다** |
| `note` | "1등" 같은 짧은 말 |
| `king` | 왕관. 왕게임의 왕 전용 |
| `place` | 경주 게임에서 끝낸 순위 — 칩의 배지에 숫자로 |
| `me` `host` `tempHost` `offline` | `seatsFromRoom`이 방 상태에서 채운다(나 칩·깃발·'임시'·'끊김') |

좁은 좌석(2줄·레일 2열·축약)은 표시를 2개까지만 남긴다: 끊김 > 차례·해야 함 > 손패 수 > 패스·냈음·n등 > 방장.

## 4. 단계 공용 부품 (`phase.tsx`)

- **설정 단계**: `GameFrame` 대신 `<SetupFrame {...frame} isHost summary={[…]} start={{ type, payload: () => …, disabled?, className? }} hostStatus?> <SetupRow label hint><Stepper/></SetupRow> … </SetupFrame>` (`SetupFrame.tsx`)
  방장은 옵션 줄(키트 `Stepper`·`Segmented`·`Toggle`, 카드형은 `ChoiceGroup` + `ChoiceCard`)을, 참가자는 요약 칩 + 룰 3줄을 본다.
  상태 줄(방장 "게임 설정" 또는 `hostStatus` · 참가자 "방장 설정 중"), 도크의 [시작], 그 잠금(누른 순간부터 서버 답·거절·5초까지, `gated`)은 `SetupFrame`이 한다.
  `payload`는 누를 때 읽는다. 아직 못 시작하면 `disabled` + 이유는 `hostStatus`(왕게임 "모드 선택", 라이어 "주제 선택").
  방장의 옵션은 대화상자처럼 생긴 카드 하나다: 머리에 게임 이름과 ✕(설정 닫기 → 로비). 설정 화면에는 링크를 달지 않는다 — 전체 규칙은 상단바 `?`, 게임 변경은 ✕·⋯ 메뉴.
  폰·가로 폰의 방장에게는 룰 3줄을 접고 반직관 규칙 칩만 남긴다(옵션이 무대를 다 쓴다. 전체 규칙은 상단바 `?`가 한 탭 거리).
  가로 폰에서 옵션이 많으면 설정 무대만 세로로 스크롤한다 — 플레이 화면에는 없는 예외다.
- **손패 가림**: `const [covered, uncover] = useHandCover()` — 앱 화면으로 돌아오면 `true`. `privateZone`을 `<HandCover label onOpen={uncover} art={…} />`로
  바꾸거나(업스테이지·올아웃), 손패를 그대로 두고 `privateCover`로 덮는다(타일). 연결만 잠깐 끊긴 경우는 가리지 않는다.
- **라운드 결과**: 무대에 `<RoundResult rows note />`. `rows`는 `ResultRowData[]`(`rank` `nickname` `value` `sub` `tag` `first` `last` `me`), `markEnds()`가 1등·단독 꼴찌를 표시한다
  (최종 결과와 같은 규칙, `games/resultMarks.ts`). 줄의 이름·캐릭터·나·끊김은 `rowFace(roomState, id, me)`(`room/members.ts`)로 채운다. 모달이 아니다.
- **최종 결과**: `room/ResultsScreen`이 같은 `ResultRow`를 쓴다(`resultRow.tsx` — 틀 본체 없이 가볍다. 결과 화면이 첫 로드에 있어서 갈라 뒀다).

## 4b. 작은 공용 부품

- `notify(message)` — 토스트 한 줄(재촉·자동 처리 알림). 스토어를 직접 건드리지 않는다.
- `useServerSkew()` — 이 기기 시계 − 서버 시계(ms). 서버 시각(마감·`since`·쿨다운)을 `Date.now()`와 비교하기 전에 더한다. 틀의 `status.timerUntil`·`turnWait`·`useEndVote`는 이미 더한다.
- `race.tsx` — 경주 게임(스도쿠·루프) 공용: `ElapsedChip from`(서버 시작 시각부터 흐른 시간 칩), `formatElapsed`, 로비 옵션 `RaceFinishBlock`, 제목 칩 `RaceFinishChip`.
- 무대에 좌석을 직접 그리는 게임(룰렛 목록·주사위 칸)은 좌석의 사실(이름·깃발·'임시'·끊김)을 `seatsFromRoom`에서 받아 `StageSeat`/`NickText`로 그린다.

## 5. 스크롤 없이 맞추기

- 무대는 `overflow: hidden`이다. 내용이 넘칠 수 있으면 `<FitBox fitKey={…}>`로 감싼다 — 필요한 만큼만 줄이고, 하한 아래에서만 `is-scroll`.
  `fitKey`는 내용의 자연 크기가 바뀔 때마다 달라져야 한다(인원·단계·밀도).
- 공개 연출 동안 결과 숨기기는 `useRevealHold(until)`. `until`은 렌더 중에 세운다(effect에서 세우면 한 프레임 샌다 — 주사위 참고).
- 크기별 배치는 미디어쿼리 대신 `.gf[data-band="…"]`로 건다(JS의 변형 판정과 항상 같은 구간).
- **게임의 주 플레이 요소에는 `data-gf-main`을 단다**(스도쿠 판·루프 판·스톱워치 시계 상자·업스테이지/올아웃 테이블·체스/오목 판·주사위 칸·룰렛 원판·왕게임/라이어 무대).
  `FitBox`면 `main` prop. e2e가 이걸로 "인원이 늘어도 혼자일 때 크기"를 잰다(`e2e/tests/frame-solo-size.spec.ts`).
- 가로 폰의 끝내기 투표 띠는 **제 줄을 차지한다**(무대 위에 떠서 판의 첫 줄을 덮던 것을 고쳤다). 무대는 fit이라 그만큼 줄어든다.

## 6. e2e 셀렉터 계약

`.gf`(루트, `data-band` `data-players` `data-count` `data-watching`) · `.gf-spectating` · `.gf-status__title` · `.gf-progress` · `.gf-dock` · `.gf-stage` ·
`.gf-players .gf-seat`(`is-turn` `is-me` `is-must` `is-off`, `data-seat`) · `.gf-more` · `.gf-chip`(`--one`, `__face` `__badge` `__value` `__more`) ·
`.gf-players--line .gf-seat--mini`(`aria-label`에 이름) · `[data-gf-main]` · ⋯ `[data-item="players"]`(WatchView 중) · `.gf-vote`(`__tally` `__yes` `__no` `__voted`) ·
⋯ 메뉴 `role="menu"` / `role="menuitem"`(`data-item`, 기권은 `forfeit`, 투표는 `endVote`) · `.gf-reconnect` · `.gf-result .result-row`(`is-first` `is-last` `is-me`). · `.gf-wait`(끊김 시계) `.gf-nudge` `.gf-skip`(상태 줄) ·
`.gf-seatmenu__nudge` `.gf-seatmenu__skip` `.gf-seatmenu__kick` · `.gf-leave__go` `.gf-leave__stay` · `.gf-setup__close` · `.gf-private__cover`.

## 7. 아직 틀 밖에 있는 것

- **둘러앉기**(태블릿·넓은 화면의 왕게임·라이어): 올아웃만 무대에 직접 그린다(`aroundSeats`). 틀의 변형으로는 아직 없다.
- **`offer` / `side` 슬롯**: 틀에 있고 `/_frame?offer=1&side=1`로 확인했지만, 체스·오목·스도쿠는 아직 자기 무대 안에서 같은 것을 그린다
  (`du-offer`, `MovePanel`). 옮길 때 각 게임의 보드 fit을 다시 재야 한다.

