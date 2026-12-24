/**
 * 월간 일정 표의 **행 분류** — 공백 · 예정 표기 · 경기 · 구단 아님 · 못 읽음.
 *
 * ⚠**「날짜 행이 있다」만으로 「경기가 없는 달」을 인정하면 구조 변경을 못 막는다**(2026-09-11 · 콜드 리뷰 지적).
 * 경기 칸의 클래스만 바뀐 페이지도 날짜 행은 그대로라, 적재기가 그 달을 정상 휴식으로 받고 **기존 일정을 지운다.**
 * 그래서 「공백」을 **실물 마크업으로** 정의한다 — 날짜 머리칸을 뺀 모든 칸이 공백·`&nbsp;` 뿐인 행
 * (실물: `<th>11/3（月）</th><td>&nbsp;</td><td>&nbsp;</td>` · 2025년 11월 페이지).
 *
 * ⚠**합성 HTML 이지만 모양은 실물에서 옮겼다** — 치러진 경기는 `<a href="/scores/…/">` 가 점수 칸을 감싼다
 * (2025-10-30 행 실측). 설계: `docs/superpowers/specs/2026-09-11-offseason-collection-verdict-design.md` §3-1 · D6.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyScheduleRows, parseUpcoming } from "../src/upcoming.ts";

/** 실물 모양의 경기 행. `score` 를 주면 점수 숫자가, `link` 를 주면 점수 링크가 붙는다 */
function gameRow(
  mmdd: string,
  home: string,
  away: string,
  o: { score?: [number, number]; link?: string; quote?: '"' | "'"; teamClass?: string; place?: string; placeClass?: string } = {},
): string {
  const q = o.quote ?? '"';
  const cls = o.teamClass ?? "team";
  const s1 = o.score === undefined ? "&nbsp;" : String(o.score[0]);
  const s2 = o.score === undefined ? "&nbsp;" : String(o.score[1]);
  const scores = `<div class="score1">${s1}</div><div class="state">-</div><div class="score2">${s2}</div>`;
  return `<tr id=${q}date${mmdd}${q} class="">
    <th class="" rowspan="1">${Number(mmdd.slice(0, 2))}/${Number(mmdd.slice(2))}（土）</th>
    <td>
      <div class="${cls}1">${home}</div>
      ${o.link === undefined ? scores : `<a href="${o.link}">${scores}</a>`}
      <div class="${cls}2">${away}</div>
    </td>
    <td><div class="${o.placeClass ?? "place"}">${o.place ?? "甲子園"}</div><div class="time">18:00</div><div class="weather">&nbsp;</div></td>
  </tr>`;
}

/** 실물 모양의 공백 행 — 경기가 없는 날 */
function blankRow(mmdd: string): string {
  return `<tr id="date${mmdd}" class=" last">
    <th class="holiday" rowspan="1">${Number(mmdd.slice(0, 2))}/${Number(mmdd.slice(2))}（月）</th>
    <td>&nbsp;</td>
    <td>&nbsp;</td>
  </tr>`;
}

/**
 * 실물 모양의 **예정 표기** 행 — 대진이 안 정해진 포스트시즌 자리(2026년 10월 페이지 실측 30행:
 * `セ・CSファーストS` · `パ・CSファイナルS` · `(予備日)` · `日本シリーズ セ本拠地球場` …).
 * ⚠**팀 칸이 없고 글자가 있다** — 「공백」도 「경기」도 아니다. 이걸 「못 읽음」으로 두면 **10월 일정을 받는 날 적재기가 멈춘다.**
 */
function placeholderRow(mmdd: string, label: string, withTh = true, place = ""): string {
  return `<tr id="date${mmdd}" class="">
    ${withTh ? `<th class="saturday" rowspan="2">${Number(mmdd.slice(0, 2))}/${Number(mmdd.slice(2))}（土）</th>` : ""}
    <td> <div class="commentLong">${label}</div> </td>
    <td> <div class="place">${place}</div> <div class="time"></div> <div class="weather"> &nbsp; </div> </td>
    <td> <div class="comment"></div> </td>
    <td>&nbsp;</td>
  </tr>`;
}

const page = (...rows: string[]): string => `<table>${rows.join("\n")}</table>`;

test("공백 행은 「경기가 없는 날」이다 — 못 읽음이 아니다", () => {
  const r = classifyScheduleRows(page(blankRow("1103"), blankRow("1104")), 2025);
  assert.equal(r.dateRows, 2);
  assert.equal(r.blank, 2);
  assert.equal(r.games.length, 0);
  assert.equal(r.nonTeam, 0);
  assert.equal(r.unreadable, 0);
});

test("점수 링크가 있으면 치러진 경기 · 없으면 앞으로의 경기다", () => {
  const r = classifyScheduleRows(page(
    gameRow("1030", "阪神", "ソフトバンク", { score: [2, 3], link: "/scores/2025/1030/t-h-05/" }),
    gameRow("1101", "ソフトバンク", "阪神"),
  ), 2025);
  assert.equal(r.dateRows, 2);
  assert.equal(r.unreadable, 0);
  assert.deepEqual(
    r.games.map((g) => [g.date, g.homeCode, g.awayCode, g.played]),
    [["2025-10-30", "t", "h", true], ["2025-11-01", "h", "t", false]],
  );
});

/**
 * ⚠슬러그는 실물 모양이다(2026-10-24 · PR-2b 재검토) — 예전 합성 링크 `c-p-01` 은 실물에 없는 모양이었다.
 * 실물 올스타 슬러그는 `cl-pl-NN` · `pl-cl-NN` 뿐이다(월간 일정 75장 · 16행 · 경기 행 16건과 16/16).
 */
test("구단이 아닌 두 칸(올스타)은 따로 센다", () => {
  const r = classifyScheduleRows(page(gameRow("0723", "セ・リーグ", "パ・リーグ", { score: [4, 1], link: "/scores/2025/0723/cl-pl-01/" })), 2025);
  assert.equal(r.nonTeam, 1);
  assert.equal(r.games.length, 0);
  assert.equal(r.unreadable, 0);
});

/**
 * ⚠⚠**점수는 있는데 점수 링크가 없는 올스타 행은 못 읽음이다**(2026-10-24 · PR-2b 재검토 GPT P2 · M7).
 * 구단 행은 「숫자 ⇒ 링크」 가드로 막는데 구단 아닌 행은 그 가드 앞에서 빠져나가, 링크 모양만 바뀐 치러진 올스타가
 * 「예정」(`played: false`)으로 통과했고 적재기가 그 달의 **기존 치러짐 표시를 지웠다**(달 단위 교체).
 */
test("⚠⚠점수만 있고 점수 링크가 없는 올스타 행은 못 읽음이다 — 링크 모양이 바뀌었다(M7)", () => {
  const r = classifyScheduleRows(page(gameRow("0723", "セ・リーグ", "パ・リーグ", { score: [4, 1] })), 2025);
  assert.equal(r.unreadable, 1, "점수만 있는 올스타 행을 못 읽음으로 안 셌다 — 기존 치러짐 표시가 조용히 지워진다");
  assert.equal(r.nonTeam, 0);
  assert.deepEqual(r.nonTeamGames, []);
});

/**
 * ⚠⚠**치러진 올스타의 코드는 점수 링크 슬러그에서 낸다**(2026-10-24 · PR-2b 재검토 GPT P2 · RS F3) — 경기 행(`game`)의 코드와
 * **같은 출처**라 표기 순서(team1 = 홈)라는 가정이 필요 없다. 표기는 「구단 아님」 허용 목록 검사로만 쓴다.
 */
test("⚠⚠치러진 올스타의 코드는 점수 링크 슬러그에서 — 표기 순서를 뒤집어도 슬러그의 홈·원정이다", () => {
  const r = classifyScheduleRows(page(gameRow("0723", "パ・リーグ", "セ・リーグ", { score: [4, 1], link: "/scores/2025/0723/cl-pl-01/" })), 2025);
  assert.equal(r.unreadable, 0);
  assert.deepEqual(
    r.nonTeamGames.map((g) => [g.date, g.homeCode, g.awayCode, g.played]),
    [["2025-07-23", "cl", "pl", true]],
    "표기 순서로 코드를 냈다 — 경기 행(슬러그)과 갈리면 수집 판정 A 가 30일 운다",
  );
});

test("⚠치러진 올스타의 링크 슬러그가 cl·pl 한 쌍이 아니면 못 읽음이다(구단 슬러그 · 같은 쪽 둘 · 번호 없음 · 번호가 수 아님)", () => {
  for (const link of ["/scores/2025/0723/t-g-01/", "/scores/2025/0723/cl-cl-01/", "/scores/2025/0723/cl-pl/", "/scores/2025/0723/pl-cl-x/"]) {
    const r = classifyScheduleRows(page(gameRow("0723", "セ・リーグ", "パ・リーグ", { score: [4, 1], link })), 2025);
    assert.equal(r.unreadable, 1, link);
    assert.equal(r.nonTeam, 0, link);
    assert.deepEqual(r.nonTeamGames, [], link);
  }
});

test("링크 없는 올스타(예정)는 표기로 코드를 내고 played: false · 같은 표기 둘(セ−セ)은 못 읽음이다", () => {
  const ok = classifyScheduleRows(page(gameRow("0723", "セ・リーグ", "パ・リーグ")), 2025);
  assert.deepEqual(ok.nonTeamGames.map((g) => [g.homeCode, g.awayCode, g.played]), [["cl", "pl", false]]);
  const same = classifyScheduleRows(page(gameRow("0723", "セ・リーグ", "セ・リーグ")), 2025);
  assert.equal(same.unreadable, 1, "구단 아님은 セ 대 パ 한 쌍뿐이다");
  assert.equal(same.nonTeam, 0);
});

/**
 * ⚠**모르는 약칭을 전부 「구단 아님」으로 빼면 약칭이 바뀌는 날 그 구단 경기가 조용히 빠진다**(2026-09-11 · 콜드 리뷰 지적).
 * 실물에서 「구단 아님」은 **올스타 두 표기뿐**이다(월간 일정 75장 · 16행 · `セ・リーグ`·`パ・リーグ`).
 */
test("⚠「구단 아님」은 올스타 표기만이다 — 모르는 약칭은 못 읽음이다", () => {
  const unknown = classifyScheduleRows(page(gameRow("0910", "巨人", "ジャイアンツ", { score: [3, 2], link: "/scores/2026/0910/g-x-01/" })), 2026);
  assert.equal(unknown.nonTeam, 0, "모르는 구단 약칭을 올스타처럼 조용히 뺐다");
  assert.equal(unknown.unreadable, 1);
  const bothUnknown = classifyScheduleRows(page(gameRow("0910", "ホークス", "タイガース")), 2026);
  assert.equal(bothUnknown.unreadable, 1);
  const mixed = classifyScheduleRows(page(gameRow("0723", "セ・リーグ", "阪神")), 2026);
  assert.equal(mixed.unreadable, 1, "올스타 표기와 구단이 섞인 행을 구단 아님으로 받았다");
});

/**
 * ⚠⚠**대진이 반쯤 정해진 포스트시즌 행**(2026-09-11 · 3중 검토 2차 N1 · ⚠실물 표본 없음).
 * 리그 우승이 정해진 뒤 NPB 가 `阪神 − CS勝者` 처럼 한쪽만 구단인 행을 낼 수 있다 — 그 모양은 **아무도 안 쟀다**
 * (가진 10월 페이지는 확정된 과거 페이지이거나 대진이 정해지기 전 페이지뿐이다). 위 규칙대로 「못 읽음」이면
 * **이 설계가 겨냥한 바로 그 10월에 적재기가 멈춰 배포가 막힌다.**
 * → **10·11월**의 **점수 링크·점수 숫자가 없는** 행에 한해 모르는 표기를 「예정 표기」로 받는다.
 * ⚠**링크나 숫자가 있으면 그대로 못 읽음이다** — 허용 목록의 사유(치러진 경기가 조용히 빠진다)가 거기서 성립한다.
 * ⚠**3~9월은 그대로 엄격하다** — 오프시즌에 약칭이 바뀌면 새 시즌 일정이 공표되는 날 정규시즌 달에서 멈춘다.
 *   미래 행 전부를 풀면 그 구단 경기가 **개막까지 몇 달 동안** 「예정 표기」로 숨는다(M7).
 */
test("⚠⚠10·11월의 링크·숫자 없는 행만 모르는 표기를 예정 표기로 받는다 — 치러진 행과 정규시즌 달은 그대로 엄격하다", () => {
  const halfDecided = classifyScheduleRows(page(gameRow("1010", "阪神", "CS勝者")), 2026);
  assert.equal(halfDecided.unreadable, 0, "대진이 반쯤 정해진 포스트시즌 행을 못 읽음으로 봤다 — 10월에 적재기가 멈춘다");
  assert.equal(halfDecided.placeholder, 1);
  assert.equal(halfDecided.games.length, 0, "대진 미정 행을 경기로 넣었다");
  // ⚠받은 표기를 남긴다 — 진짜 미정 표기인지 약칭이 깨진 것인지는 사람이 로그로 가른다(수정분 재검토 1차 R1 · 2차 권고)
  assert.deepEqual(halfDecided.pendingMatchups, ["阪神−CS勝者"], "예외로 받은 행의 표기를 안 남겼다 — P10 확인을 로그로 못 한다");
  const undecided = classifyScheduleRows(page(gameRow("1101", "セ優勝", "パ優勝")), 2026);
  assert.equal(undecided.placeholder, 1, "11월 대진 미정 행을 예정 표기로 안 받았다");

  const linked = classifyScheduleRows(page(gameRow("1010", "阪神", "CS勝者", { link: "/scores/2026/1010/t-x-01/" })), 2026);
  assert.equal(linked.unreadable, 1, "점수 링크가 있는 행의 모르는 표기를 예정 표기로 받았다 — 치러진 경기가 조용히 빠진다");
  assert.deepEqual(linked.pendingMatchups, [], "못 읽은 행의 표기를 예외 목록에 넣었다");
  const scored = classifyScheduleRows(page(gameRow("1010", "阪神", "CS勝者", { score: [3, 2] })), 2026);
  assert.equal(scored.unreadable, 1, "점수 숫자가 있는 행의 모르는 표기를 예정 표기로 받았다");
  const regular = classifyScheduleRows(page(gameRow("0930", "阪神", "CS勝者")), 2026);
  assert.equal(regular.unreadable, 1, "정규시즌 달의 모르는 표기를 예정 표기로 받았다 — 약칭 변경이 개막까지 숨는다");
});

test("⚠내용이 있는 날짜 행만 contentKeys 에 든다 — 빈 행은 적재기의 잘림 기준선이 아니다(4라운드 재검토 2차 F2)", () => {
  const r = classifyScheduleRows(page(blankRow("1001"), placeholderRow("1002", "セ・CSファーストS"), gameRow("1003", "阪神", "巨人"), blankRow("1004")), 2026);
  assert.deepEqual(r.dateKeys, ["1001", "1002", "1003", "1004"]);
  assert.deepEqual(r.contentKeys, ["1002", "1003"], "빈 행을 내용 있는 행으로 셌다 — 개막 전 페이지가 3월부터 적재기를 멈춘다");
});

test("⚠경기 칸의 클래스가 바뀌면 못 읽음이다 — 공백으로 받지 않는다", () => {
  const r = classifyScheduleRows(page(gameRow("1030", "阪神", "ソフトバンク", { teamClass: "club" })), 2025);
  assert.equal(r.dateRows, 1);
  assert.equal(r.blank, 0, "구단명이 든 칸을 공백으로 받았다 — 구조 변경이 「경기가 없는 달」로 통과한다");
  assert.equal(r.unreadable, 1);
});

test("⚠점수 숫자가 있는데 점수 링크가 없으면 못 읽음이다 — 링크 모양이 바뀐 것이다", () => {
  const r = classifyScheduleRows(page(gameRow("1030", "阪神", "ソフトバンク", { score: [2, 3] })), 2025);
  assert.equal(r.unreadable, 1, "치러진 경기를 「앞으로의 경기」로 받았다 — 치러짐 표시가 조용히 사라진다");
  assert.equal(r.games.length, 0);
});

test("링크만 있고 숫자가 없는 칸(중지 등)은 치러진 경기로 받는다", () => {
  const r = classifyScheduleRows(page(gameRow("0906", "ヤクルト", "中日", { link: "/scores/2026/0906/s-d-20/" })), 2026);
  assert.equal(r.unreadable, 0);
  assert.equal(r.games.length, 1);
  assert.equal(r.games[0]!.played, true);
});

test("한 날짜에 경기가 여럿이면 같은 id 행이 반복된다 — 행마다 센다", () => {
  const r = classifyScheduleRows(page(
    gameRow("0902", "巨人", "DeNA"),
    gameRow("0902", "ヤクルト", "阪神"),
  ), 2026);
  assert.equal(r.dateRows, 2);
  assert.deepEqual(r.games.map((g) => g.date), ["2026-09-02", "2026-09-02"]);
});

test("⚠홑따옴표 id 도 날짜 행이다 — 좁게 잡으면 멀쩡한 페이지가 「날짜 행 0」이 된다", () => {
  const r = classifyScheduleRows(page(gameRow("0902", "巨人", "DeNA", { quote: "'" }), blankRow("0903")), 2026);
  assert.equal(r.dateRows, 2);
  assert.equal(r.games.length, 1);
  assert.equal(r.blank, 1);
});

test("⚠연도는 호출자가 준다 — 페이지에 없다", () => {
  const html = page(gameRow("0910", "巨人", "DeNA"));
  assert.equal(classifyScheduleRows(html, 2025).games[0]!.date, "2025-09-10");
  assert.equal(classifyScheduleRows(html, 2026).games[0]!.date, "2026-09-10");
});

test("⚠대진 미정 포스트시즌 자리(commentLong)는 「예정 표기」다 — 못 읽음도 공백도 아니다", () => {
  const r = classifyScheduleRows(page(
    placeholderRow("1010", "セ・CSファーストS"),
    placeholderRow("1010", "パ・CSファーストS", false),
    placeholderRow("1013", "(予備日)"),
    // ⚠일본시리즈 자리는 **장소 칸에도 임시 표기**가 있다(2026-10-24 행 실측) — 그래도 예정 표기다
    placeholderRow("1024", "日本シリーズ", true, "セ本拠地球場"),
  ), 2026);
  assert.equal(r.dateRows, 4);
  assert.equal(r.placeholder, 4);
  assert.equal(r.unreadable, 0, "실물 예정 표기를 구조 변경으로 받았다 — 10월 일정을 받는 날 적재가 멈춘다");
  assert.equal(r.blank, 0, "예정 표기를 「경기가 없는 날」로 받았다");
  assert.equal(r.games.length, 0);
});

test("⚠알려진 칸 밖에 글자가 있거나 표기 없이 장소만 있으면 못 읽음이다", () => {
  const empty = classifyScheduleRows(page(placeholderRow("1010", "")), 2026);
  assert.equal(empty.placeholder, 0);
  assert.equal(empty.blank, 1, "빈 commentLong 만 있는 행은 공백과 같다");
  // 팀명이 모르는 칸(클래스 변경)에 남은 행 — 예정 표기로 받으면 구조 변경이 가려진다
  const renamed = classifyScheduleRows(page(placeholderRow("1010", "セ・CSファーストS").replace("<td> <div class=\"commentLong\">", "<td> <div class=\"club1\">阪神</div> <div class=\"commentLong\">")), 2026);
  assert.equal(renamed.unreadable, 1, "모르는 칸에 글자가 있는데 예정 표기로 받았다");
  // 표기 없이 장소만 — 공백도 예정 표기도 아니다
  const placeOnly = classifyScheduleRows(page(placeholderRow("1010", "", true, "甲子園")), 2026);
  assert.equal(placeOnly.unreadable, 1, "표기 없이 장소만 있는 행을 공백이나 예정 표기로 받았다");
});

test("팀 칸이 있는데 비어 있으면 못 읽음이다(기존 규칙 유지)", () => {
  const r = classifyScheduleRows(page(gameRow("0910", "", "")), 2026);
  assert.equal(r.unreadable, 1);
  assert.equal(r.blank, 0);
});

test("parseUpcoming 은 같은 분류 위에 선다 — 기존 필드 호환 · 날짜 행과 공백 행이 늘어난다", () => {
  const html = page(
    gameRow("1030", "阪神", "ソフトバンク", { score: [2, 3], link: "/scores/2025/1030/t-h-05/" }),
    blankRow("1103"),
    gameRow("1104", "阪神", "ソフトバンク", { teamClass: "club" }),
    placeholderRow("1105", "(予備日)"),
  );
  const u = parseUpcoming(html, 2025);
  const c = classifyScheduleRows(html, 2025);
  assert.deepEqual(u.games, c.games);
  assert.equal(u.nonTeamRows, c.nonTeam);
  assert.equal(u.unreadableRows, c.unreadable);
  assert.equal(u.dateRows, 4);
  assert.equal(u.blankRows, 1);
  assert.equal(u.placeholderRows, 1);
});

/**
 * 적재기가 **날짜 완결성**을 판정하는 재료다(설계 D5) — 일부 날짜만 담긴 응답이면 달 교체가 증거를 지운다.
 * ⚠같은 날짜가 여러 행(경기 여럿)이어도 한 번만 · 페이지에 나온 순서대로.
 */
test("날짜 행의 날짜를 중복 없이 나온 순서대로 준다", () => {
  const r = classifyScheduleRows(page(
    gameRow("0902", "巨人", "DeNA"),
    gameRow("0902", "ヤクルト", "阪神"),
    blankRow("0901"),
    placeholderRow("0903", "(予備日)"),
    gameRow("0904", "阪神", "ソフトバンク", { teamClass: "club" }),
  ), 2026);
  assert.deepEqual(r.dateKeys, ["0902", "0901", "0903", "0904"]);
  assert.deepEqual(parseUpcoming(page(blankRow("1001"), blankRow("1002")), 2026).dateKeys, ["1001", "1002"]);
});

test("다섯 분류가 날짜 행 수를 빠짐없이 나눈다", () => {
  const c = classifyScheduleRows(page(
    gameRow("1030", "阪神", "ソフトバンク", { score: [2, 3], link: "/scores/2025/1030/t-h-05/" }),
    gameRow("0723", "セ・リーグ", "パ・リーグ"),
    blankRow("1103"),
    gameRow("1104", "阪神", "ソフトバンク", { teamClass: "club" }),
    placeholderRow("1105", "(予備日)"),
  ), 2025);
  assert.equal(c.dateRows, c.games.length + c.nonTeam + c.blank + c.placeholder + c.unreadable);
});

/**
 * ⚠⚠**구장 칸이 비어 있으면 `null` 이다 — 빈 문자열이 아니다**(M11 · 2026-12-24).
 * NPB 는 개막 몇 달 전에 대진만 공표한다(2027년 4월 상세 일정은 146칸 중 142칸이 빈 칸). 빈 문자열로 돌려주면
 * 구장 정본 표 대조(`venues-db.test.ts`)가 「모르는 구장」으로 읽어 배포가 멈춘다.
 * ⚠**「비어 있다」와 「칸이 없다」를 가른다**(M7) — 칸의 클래스가 바뀐 페이지도 구장은 `null` 이 되므로 `placeCells` 로 센다.
 */
test("⚠⚠구장 칸이 비어 있으면 null 이고 칸은 센다 — 칸 자체가 없으면 세지 않는다", () => {
  for (const place of ["", "&nbsp;", "　　", " \n "]) {
    const r = classifyScheduleRows(page(gameRow("0326", "巨人", "中日", { place }), gameRow("0326", "阪神", "広島", { place: "京セラD大阪" })), 2027);
    assert.equal(r.unreadable, 0, "구장이 미정인 행을 못 읽음으로 셌다 — 개막 전 일정에서 적재기가 멈춘다");
    assert.deepEqual(r.games.map((g) => g.venue), [null, "京セラD大阪"], `빈 구장 칸 ${JSON.stringify(place)}`);
    assert.equal(r.placeCells, 2, "빈 칸을 「칸이 없다」로 셌다");
  }
  const renamed = classifyScheduleRows(page(gameRow("0326", "巨人", "中日", { placeClass: "stadium" })), 2027);
  assert.equal(renamed.games.length, 1);
  assert.equal(renamed.placeCells, 0, "구장 칸이 없는데 있다고 셌다 — 마크업 변경이 「전부 미정」으로 보인다");
});
