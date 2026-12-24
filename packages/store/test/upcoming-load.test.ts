/**
 * 앞으로의 경기 적재.
 *
 * ⚠**도구를 프로세스로 띄워서 잰다.** SQL 을 시험 안에 복사하면 도구가 바뀌어도 초록이다 —
 * 그건 시험이 아니라 사본이다(`stale-players.test.ts` 와 같은 이유).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openDb, upsertGame } from "../src/index.ts";
import { collectionEvidence } from "../src/collection-evidence.ts";
import { confirmedRestThrough, owedDays } from "../src/schedule-owed.ts";
import { NO_GAME_MONTHS } from "@bb-app/domain/season-calendar";

const TOOL = fileURLToPath(new URL("../tools/load-upcoming.ts", import.meta.url));
const NOW = "2026-08-17T00:00:00.000Z";

/**
 * **그 달의 나머지 날짜를 실물처럼 공백 행으로 채운다.**
 *
 * ⚠**실물 월간 일정은 그 달 모든 날의 날짜 행을 싣는다**(75장 중 66장 · 나머지 9장은 개막 달의 앞부분만 빔 · 2026-09-11 실측).
 * 적재기가 이제 **날짜 완결성**을 요구하므로(설계 D5), 한두 행만 넣은 옛 픽스처는 「날짜가 빠진 달」로 떨어진다.
 * 구조 자체를 재는 시험(날짜 행이 없는 달 · 날짜가 빠진 달)만 채우지 않는다.
 */
function padMonth(mm: string, body: string, year = 2026): string {
  const have = new Set([...body.matchAll(/id=["']date(\d{4})["']/g)].map((m) => m[1]!));
  const last = new Date(Date.UTC(year, Number(mm), 0)).getUTCDate();
  let pad = "";
  for (let d = 1; d <= last; d++) {
    const key = `${mm}${String(d).padStart(2, "0")}`;
    if (!have.has(key)) pad += `<tr id="date${key}" class=""><th>${Number(mm)}/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
  }
  return body + pad;
}

/** 일정 표 한 행. `link` 를 주면 「이미 치러진 경기」가 된다 */
function row(mmdd: string, home: string, away: string, venue: string, time: string, link?: string): string {
  return `<tr id="date${mmdd}" class="">
    <td>${link === undefined ? "" : `<a href="${link}">x</a>`}
      <div class="team1">${home}</div><div class="team2">${away}</div></td>
    <td><div class="place">${venue}</div><div class="time">${time}</div></td>
  </tr>`;
}

async function withLoad(
  monthly: Record<string, string>,
  fn: (db: ReturnType<typeof openDb>, out: string, err: string, code: number) => void,
  /** ⚠**멱등을 재려면 실제로 두 번 돌려야 한다.** 한 번 돌리고 세는 것은 멱등 시험이 아니다 */
  runs = 1,
  /** 나머지 날짜를 공백 행으로 채울지. 구조를 재는 시험만 `false` */
  pad = true,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "bb-upcoming-"));
  const games = join(dir, "archive", "npb", "games", "2026");
  await mkdir(games, { recursive: true });
  for (const [mm, body] of Object.entries(monthly)) {
    await writeFile(join(games, `schedule_${mm}.html.gz`), gzipSync(`<table>${pad ? padMonth(mm, body) : body}</table>`));
    await writeFile(
      join(games, `schedule_${mm}.meta.json`),
      JSON.stringify({ fetchedAt: "2026-08-17T00:44:00.000Z", checkedAt: "2026-08-17T00:44:00.000Z" }),
    );
  }
  const dbPath = join(dir, "t.sqlite");
  openDb(dbPath, NOW).close(); // 마이그레이션만 돌린다
  let r = spawnSync(process.execPath, [TOOL, join(dir, "archive"), dbPath, "2026"], { encoding: "utf8" });
  for (let i = 1; i < runs; i++) {
    r = spawnSync(process.execPath, [TOOL, join(dir, "archive"), dbPath, "2026"], { encoding: "utf8" });
  }
  const db = openDb(dbPath, NOW);
  try {
    fn(db, r.stdout, r.stderr, r.status ?? 1);
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test("앞으로의 경기만 넣는다 — 치러진 경기는 일정 표에서 스스로 빠진다", async () => {
  await withLoad(
    {
      "08": row("0816", "巨人", "阪神", "東京ドーム", "18:00", "/scores/2026/0816/g-t-15/")
        + row("0818", "DeNA", "巨人", "横　浜", "17:45"),
    },
    (db, out, _err, code) => {
      assert.equal(code, 0, `도구가 실패했다: ${out}`);
      const rows = db.raw.prepare("SELECT * FROM upcoming_game ORDER BY game_date").all() as unknown as {
        game_date: string; home_code: string; away_code: string; venue: string; start_time: string | null;
      }[];
      assert.equal(rows.length, 1, "치러진 경기가 섞였거나 미래 경기가 빠졌다");
      assert.equal(rows[0]!.game_date, "2026-08-18");
      assert.equal(rows[0]!.home_code, "db", "홈이 DeNA 가 아니다 — 홈·원정이 뒤집혔다");
      assert.equal(rows[0]!.away_code, "g");
      assert.equal(rows[0]!.venue, "横浜", "구장 표기가 정규화되지 않았다");
      assert.equal(rows[0]!.start_time, "17:45");
    },
  );
});

/**
 * ⚠**멱등**(M5). 두 번 돌려도 결과가 한 번과 같아야 한다 —
 * 재시도·크론 중복 기동·수동 재적재가 전부 일어난다.
 */
test("⚠두 번 적재해도 결과가 같다(M5)", async () => {
  const body = row("0818", "DeNA", "巨人", "横　浜", "17:45")
    + row("0819", "巨人", "阪神", "東京ドーム", "18:00");
  let once = "";
  await withLoad({ "08": body }, (db) => {
    once = JSON.stringify(db.raw.prepare("SELECT * FROM upcoming_game ORDER BY game_date").all());
  });
  await withLoad({ "08": body }, (db, out, _err, code) => {
    assert.equal(code, 0, `두 번째 적재가 실패했다: ${out}`);
    const twice = JSON.stringify(db.raw.prepare("SELECT * FROM upcoming_game ORDER BY game_date").all());
    assert.equal(twice, once, "두 번 돌린 결과가 한 번과 다르다");
  }, 2);
});

/**
 * ⚠**미정 시각은 `null` 이다. 0시가 아니다**(M11).
 * 0시로 때우면 「이 경기는 자정에 시작한다」가 되어 정렬과 화면이 동시에 틀린다.
 */
test("⚠개시 시각 미정은 null 이다 — 0시가 아니다(M11)", async () => {
  await withLoad(
    { "08": '<tr id="date0818"><td><div class="team1">DeNA</div><div class="team2">巨人</div></td>'
      + '<td><div class="place">横　浜</div><div class="time"></div></td></tr>' },
    (db) => {
      const r = db.raw.prepare("SELECT start_time FROM upcoming_game").get() as unknown as { start_time: string | null };
      assert.equal(r.start_time, null, "미정을 0시로 때웠다");
    },
  );
});

/**
 * ⚠⚠**구장 미정도 `null` 이다. 빈 문자열이 아니다**(M11 · 2026-12-24 · 024 마이그레이션).
 * NPB 는 개막 몇 달 전에 대진만 공표하고 구장 칸을 비워 둔다. 예전에는 `''` 로 들어가 구장 정본 표 대조
 * (`packages/domain/test/venues-db.test.ts`)가 「모르는 구장」으로 떨어졌고, 3월 일정을 처음 받는 2월 1일 밤부터 배포가 멈출 모양이었다.
 * ⚠**모르는 구장 이름은 그대로 들어온다** — 비어 있는 것만 미정이다. 이름을 여기서 지우면 대조 시험이 새 구장을 못 잡는다.
 */
test("⚠⚠구장 미정은 null 이고 경기는 남는다 · 모르는 구장 이름은 지우지 않는다", async () => {
  await withLoad(
    { "03": row("0327", "巨人", "中日", "&nbsp;", "&nbsp;") + row("0327", "DeNA", "ヤクルト", "", "")
      + row("0327", "阪神", "広島", "京セラD大阪", "") + row("0327", "西武", "ロッテ", "ナゾドーム", "") },
    (db, out, err, code) => {
      assert.equal(code, 0, `구장이 미정인 달을 실패로 끝냈다: ${err}`);
      const rows = db.raw.prepare("SELECT home_code h, venue v FROM upcoming_game ORDER BY home_code").all() as unknown as { h: string; v: string | null }[];
      assert.deepEqual(rows.map((r) => [r.h, r.v]), [["db", null], ["g", null], ["l", "ナゾドーム"], ["t", "京セラD大阪"]]);
      assert.match(out, /앞으로의 경기 4건 적재\(구장 미정 2건\)/, "구장 미정 수를 말하지 않는다");
    },
  );
});

/**
 * ⚠**받지 않은 달을 말한다**(§3-7). 「70건」만 보면 그게 시즌 전체인지 한 달치인지 알 수 없다.
 */
test("⚠받지 않은 달을 보고한다 — 조용히 0건으로 끝내지 않는다", async () => {
  await withLoad({ "08": row("0818", "DeNA", "巨人", "横　浜", "17:45") }, (_db, out) => {
    assert.match(out, /받지 않은 달/, "안 받은 달을 말하지 않는다");
    assert.match(out, /03·04·05·06·07·09·10/, "어느 달이 없는지 말하지 않는다");
  });
});

/**
 * ⚠**표기가 바뀌면 실패로 끝난다**(M7). 조용히 0건이면 「이번 주 경기가 없다」로 읽힌다.
 */
test("⚠팀 칸을 못 읽으면 종료 코드가 1이다(M7)", async () => {
  await withLoad(
    { "08": '<tr id="date0818"><td><div class="team1"></div></td></tr>' },
    (_db, _out, err, code) => {
      assert.equal(code, 1, "못 읽었는데 성공으로 끝냈다");
      assert.match(err, /못 읽은 행/);
    },
  );
});

/**
 * ⚠**마크업이 바뀌면 「경기가 없다」가 아니라 실패여야 한다**(M7).
 *
 * 일정 표의 클래스 이름이 바뀌면 `team1` 칸 자체가 사라진다. 옛 파서는 그 행을 **아예 행으로 안 쳐서**
 * 적재가 DELETE 만 한 뒤 **종료 코드 0으로 끝났다** — 화면이 「앞으로의 경기가 없습니다」라고 말한다.
 * 반증자가 실제로 재현했다: 마크업을 바꾸자 upcoming_game 이 **8행 → 0행**(2026-08-18 감사 P1).
 * ⚠**이제는 파서가 그 행을 「못 읽음」으로 센다**(2026-09-11 · 칸에 글자가 있는데 경기로 못 읽었다) —
 * 그래서 문구가 「경기 행을 하나도 못 읽은 달」에서 「못 읽은 행이 있는 달」로 바뀌었다.
 */
test("⚠일정 마크업이 바뀌면 실패로 끝난다 — 조용한 0을 내지 않는다(M7)", async () => {
  await withLoad(
    { "08": '<tr id="date0818"><td><div class="TEAM-A">DeNA</div><div class="TEAM-B">巨人</div></td></tr>' },
    (_db, _out, err, code) => {
      assert.equal(code, 1, "마크업이 바뀌었는데 성공으로 끝냈다");
      assert.match(err, /못 읽은 행이 있는 달/);
    },
  );
});

/**
 * ⚠**경기가 없는 달은 실패가 아니다**(2026-09-11 · 오프시즌 설계 D6).
 * 옛 가드는 「경기 행 0」을 전부 구조 변경으로 봐서, **12~2월처럼 날짜 행만 있는 달**을 받는 날마다 exit 1 이었다 —
 * 수집기(`discover.ts`)는 같은 모양을 정상으로 받는데 **적재기만 반대 전제**였다.
 * 실물 공백 행: `<th>11/3（月）</th><td>&nbsp;</td><td>&nbsp;</td>`(2025년 11월 페이지).
 */
test("⚠날짜 행이 공백뿐인 달은 「경기가 없는 달」로 정상 종료한다", async () => {
  const blank = (mmdd: string): string =>
    `<tr id="date${mmdd}" class=" last"><th class="holiday" rowspan="1">12/${Number(mmdd.slice(2))}（月）</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
  await withLoad({ "12": blank("1201") + blank("1202") }, (db, out, err, code) => {
    assert.equal(code, 0, `경기가 없는 달을 실패로 끝냈다: ${err}`);
    assert.match(out, /경기가 없는 달 1개/);
    const n = (db.raw.prepare("SELECT COUNT(*) n FROM upcoming_game").get() as unknown as { n: number }).n;
    assert.equal(n, 0);
  });
});

/**
 * ⚠**대진 미정 포스트시즌 자리는 구조 변경이 아니다** — 실물 2026년 10월 페이지에 30행 있다
 * (`セ・CSファーストS` · `(予備日)` · `日本シリーズ` + 장소 칸 `セ本拠地球場`). 이것을 막으면 **10월 일정을 받는 날 적재가 멈춘다.**
 */
test("⚠대진 미정 예정 표기만 있는 달은 정상 종료한다", async () => {
  const ph = (mmdd: string, label: string, place = ""): string =>
    `<tr id="date${mmdd}" class=""><th rowspan="1">10/${Number(mmdd.slice(2))}（土）</th>` +
    `<td> <div class="commentLong">${label}</div> </td>` +
    `<td> <div class="place">${place}</div> <div class="time"></div> <div class="weather"> &nbsp; </div> </td>` +
    `<td> <div class="comment"></div> </td><td>&nbsp;</td></tr>`;
  await withLoad({ "10": ph("1010", "セ・CSファーストS") + ph("1024", "日本シリーズ", "セ本拠地球場") }, (_db, _out, err, code) => {
    assert.equal(code, 0, `예정 표기만 있는 달을 실패로 끝냈다: ${err}`);
  });
});

/**
 * ⚠**10·11월 예외로 받은 행은 표기를 로그에 찍는다**(2026-09-11 · 수정분 재검토 1차 R1 · 2차 권고).
 * 예외는 「진짜 미정 표기(`CS勝者`)」와 「약칭이 깨진 미래 경기」를 못 가른다 — 표본이 없어 패턴으로 좁히면 추측이 틀릴 때
 * 10월 정지가 되살아난다. 그래서 **좁히지 않고 보이게** 한다. 런북의 확인 날짜(리그 우승 확정 직후)에 사람이 이 줄을 본다.
 */
test("⚠10·11월 예외로 받은 대진 미정 행의 표기를 요약에 찍는다", async () => {
  await withLoad({ "10": row("1010", "阪神", "CS勝者", "甲子園", "18:00") + row("1011", "阪神", "CS勝者", "甲子園", "18:00") }, (_db, out, err, code) => {
    assert.equal(code, 0, `대진 미정 행이 있는 10월을 실패로 봤다: ${err}`);
    assert.match(out, /대진 미정 팀 칸 2행/, "예외로 받은 행 수를 안 찍었다");
    assert.match(out, /阪神−CS勝者/, "예외로 받은 표기를 안 찍었다 — 진짜 미정 표기인지 로그로 못 가른다");
  });
});

test("⚠날짜 행이 하나도 없는 달은 구조 변경이다 — 실패로 끝난다", async () => {
  await withLoad({ "08": '<div class="new-layout"><span>8/18 DeNA-巨人</span></div>' }, (_db, _out, err, code) => {
    assert.equal(code, 1, "날짜 행이 없는데 성공으로 끝냈다");
    assert.match(err, /날짜 행을 하나도 못 찾은 달/);
  }, 1, false);
});

/**
 * ⚠**1차 증거 — 월간 일정이 「치렀다」(점수 링크)고 표시한 경기를 기록한다**(설계 D1-A · D5).
 * 옛 적재기는 이 행을 **세기만 하고 버렸다**(`orphans` 로그) — 「받고 있는데 안 읽던 것」의 여섯 번째다.
 * ⚠같은 날 같은 카드가 둘이면 **페이지 순서의 번째(seq)** 로 가른다 — 더블헤더 한 경기 누락을 경기 단위로 잡기 위해서다.
 */
test("⚠치러짐 표시와 사본의 취득 시각을 기록한다 — 같은 카드 두 경기는 번째로 가른다", async () => {
  await withLoad(
    {
      "08": row("0816", "巨人", "阪神", "東京ドーム", "13:00", "/scores/2026/0816/t-g-15/")
        + row("0816", "巨人", "阪神", "東京ドーム", "18:00", "/scores/2026/0816/t-g-16/")
        + row("0818", "DeNA", "巨人", "横　浜", "17:45"),
    },
    (db, out, err, code) => {
      assert.equal(code, 0, `도구가 실패했다: ${out}${err}`);
      const played = db.raw.prepare(
        "SELECT season, game_date, home_code, away_code, seq, source, fetched_at FROM schedule_played ORDER BY seq",
      ).all() as unknown as { season: number; game_date: string; home_code: string; away_code: string; seq: number; source: string; fetched_at: string }[];
      assert.deepEqual(
        played.map((p) => [p.game_date, p.home_code, p.away_code, p.seq]),
        [["2026-08-16", "g", "t", 0], ["2026-08-16", "g", "t", 1]],
        "치러짐 표시를 기록하지 않았거나 같은 카드 두 경기를 한 행으로 뭉갰다",
      );
      assert.equal(played[0]!.source, "npb.jp/games/2026/schedule_08_detail");
      assert.equal(played[0]!.fetched_at, "2026-08-17T00:44:00.000Z", "사본의 취득 시각이 아니다");
      const month = db.raw.prepare("SELECT season, month, source, fetched_at, date_rows, games FROM schedule_month").all() as unknown as {
        season: number; month: number; source: string; fetched_at: string; date_rows: number; games: number;
      }[];
      // ⚠`node:sqlite` 의 행은 프로토타입 없는 객체다 — 펼쳐서 비교한다
      assert.deepEqual(month.map((m) => ({ ...m })), [{
        season: 2026, month: 8, source: "npb.jp/games/2026/schedule_08_detail",
        // 날짜 행 = 16일 두 행 + 18일 한 행 + 나머지 29일의 공백 행
        fetched_at: "2026-08-17T00:44:00.000Z", date_rows: 32, games: 3,
      }]);
      const upcoming = db.raw.prepare("SELECT COUNT(*) n FROM upcoming_game").get() as unknown as { n: number };
      assert.equal(upcoming.n, 1, "앞으로의 경기 적재가 바뀌었다");
    },
  );
});

/**
 * ⚠⚠**올스타형 날 — 세 표 0행이면 「확인된 휴식일」로 영구히 건너뛴다**(PR-2b 검토 P2-2 · 실DB 복사본으로 재현됨).
 * 옛 적재기는 구단 아닌 행(`セ・リーグ`·`パ・リーグ`)을 **세기만 하고** 예정·치러짐 표시 어디에도 안 남겼다. 그래서 올스타 경기를 놓치면
 * 그 날은 사본을 그 날 뒤에 봤고 세 표(예정 · 치러짐 표시 · 경기)가 0행이라 따라잡기(`confirmedRestThrough`)가 휴식으로 확인하고 지나갔다 —
 * 옛 규칙(since 다음 날부터 사이 메우기)은 7일 안이면 다시 받았다.
 * → 치러진 올스타 행을 **치러짐 표시에 리그 선발 코드(`cl`/`pl`)로** 남긴다. 경기 행의 코드(점수 링크 슬러그)와 같아서
 *   수집 판정 A(`collectionEvidence` 의 치러짐인데 경기 없음)와 owed ⒜(같은 표 · 같은 식)가 **같은 날**을 본다.
 */
test("⚠⚠올스타형 날 — 치러진 올스타 행은 치러짐 표시(cl/pl)로 남는다 · 휴식 확인이 그 날에서 멈춘다 · owed ⒜ 와 수집 판정 A 가 같은 날을 본다", async () => {
  await withArchive(async ({ games, run, db }) => {
    // 실물 2026-07 의 두 행과 같은 모양(team1 = 홈 · 슬러그 cl-pl-01 / pl-cl-02) · 사본은 7/30 09:00 JST 에 봤다(올스타 뒤)
    await writeMonth(
      games,
      "07",
      padMonth("07", row("0728", "セ・リーグ", "パ・リーグ", "東京ドーム", "18:30", "/scores/2026/0728/cl-pl-01/")
        + row("0729", "パ・リーグ", "セ・リーグ", "富　山", "18:30", "/scores/2026/0729/pl-cl-02/")),
      "2026-07-30T00:00:00.000Z",
    );
    const r = run();
    assert.equal(r.code, 0, `도구가 실패했다: ${r.out}${r.err}`);
    const d = db();
    try {
      const played = d.raw.prepare("SELECT game_date d, home_code h, away_code a, seq FROM schedule_played ORDER BY game_date").all() as unknown as {
        d: string; h: string; a: string; seq: number;
      }[];
      assert.deepEqual(played.map((p) => [p.d, p.h, p.a, p.seq]), [["2026-07-28", "cl", "pl", 0], ["2026-07-29", "pl", "cl", 0]], "치러진 올스타를 치러짐 표시에 안 남겼다");
      assert.equal((d.raw.prepare("SELECT COUNT(*) n FROM upcoming_game").get() as unknown as { n: number }).n, 0, "올스타를 앞으로의 경기(화면)에 넣었다");
      // 7/28 은 받았고 7/29 는 놓쳤다 — 경기 행의 코드는 슬러그 그대로다
      upsertGame(d, {
        gameId: "2026/0728/cl-pl-01", season: 2026, gameDate: "2026-07-28", awayCode: "pl", homeCode: "cl", gameNo: 1, status: "played",
        notPlayedReason: null, competition: "allStar", sourceUrl: "https://npb.jp/x", fetchedAt: NOW, awayRuns: 7, homeRuns: 5,
      });
      // 따라잡기: since 7/26 · 오늘 8/01 — 7/27(빈 날 · 사본이 그 뒤를 봤다)만 확인되고 올스타 날(7/28)에서 멈춘다
      assert.equal(confirmedRestThrough(d.raw, "2026-07-26", "2026-08-01", NO_GAME_MONTHS), "2026-07-27", "올스타 날을 휴식으로 확인했다 — 놓친 올스타를 영영 안 받는다");
      // 받았어야 할 날(⒜ 치러짐 표시)과 수집 판정 A 가 같은 날 · 같은 카드를 본다
      const owed = owedDays(d.raw, "2026-07-31").filter((o) => o.reasons.some((x) => x.kind === "played"));
      assert.deepEqual(owed.map((o) => o.date), ["2026-07-29"]);
      const a = collectionEvidence(d, "2026-07-31").playedWithoutGame.map((m) => [m.date, m.homeCode, m.awayCode, m.seq]);
      assert.deepEqual(a, [["2026-07-29", "pl", "cl", 0]], "수집 판정 A 가 owed ⒜ 와 다른 날을 본다");
    } finally {
      d.close();
    }
  });
});

/**
 * 실물 모양의 올스타 행(2026-07-28 실물에서 옮김 — 점수 칸을 점수 링크가 감싼다). `link` 를 주면 그 주소로 점수를 감싸고,
 * `score` 만 주면 점수 숫자만 있고 링크가 없다(링크 모양이 바뀐 사본 흉내).
 */
function allStarRow(mmdd: string, team1: string, team2: string, o: { link?: string; score?: [number, number] } = {}): string {
  const scores = o.score === undefined
    ? '<div class="score1">&nbsp;</div><div class="state">-</div><div class="score2">&nbsp;</div>'
    : `<div class="score1">${String(o.score[0])}</div><div class="state">-</div><div class="score2">${String(o.score[1])}</div>`;
  return `<tr id="date${mmdd}" class=""><th>${Number(mmdd.slice(0, 2))}/${Number(mmdd.slice(2))}</th>
    <td><div class="team1">${team1}</div>${o.link === undefined ? scores : `<a href="${o.link}">${scores}</a>`}<div class="team2">${team2}</div></td>
    <td><div class="place">東京ドーム</div><div class="time">18:30</div></td></tr>`;
}

/**
 * ⚠⚠**링크 모양만 바뀐 사본이 기존 치러짐 표시를 지우지 않는다**(2026-10-24 · PR-2b 재검토 GPT P2 · M7).
 * 점수는 있는데 점수 링크가 없는 올스타 행은 파서가 「못 읽음」으로 세고, 적재기는 그 달을 **통째로 되돌리고 멈춘다** —
 * 예전에는 「예정」으로 통과해 그 달의 올스타 치러짐 표시가 지워졌다(그 경기 행까지 없으면 owed·수집 판정 A 의 유일한 증거가 사라진다).
 */
test("⚠⚠올스타 치러짐 표시가 있는 달을 점수 링크만 바뀐 사본으로 다시 적재하면 종료 1 · 세 표 불변", async () => {
  await withArchive(async ({ games, run, db }) => {
    const july = (cl: Record<string, string> | null): string => padMonth("07",
      allStarRow("0728", "セ・リーグ", "パ・リーグ", cl === null ? { score: [5, 7] } : { score: [5, 7], link: cl["0728"]! })
        + allStarRow("0729", "パ・リーグ", "セ・リーグ", cl === null ? { score: [7, 8] } : { score: [7, 8], link: cl["0729"]! }));
    await writeMonth(games, "07", july({ "0728": "/scores/2026/0728/cl-pl-01/", "0729": "/scores/2026/0729/pl-cl-02/" }), "2026-07-30T00:00:00.000Z");
    const first = run();
    assert.equal(first.code, 0, `첫 적재가 실패했다: ${first.out}${first.err}`);
    const snapshot = (): string => {
      const d = db();
      try {
        return JSON.stringify(["schedule_played", "upcoming_game", "game"].map((t) => d.raw.prepare(`SELECT * FROM ${t} ORDER BY 1, 2, 3, 4`).all()));
      } finally {
        d.close();
      }
    };
    const before = snapshot();
    assert.ok(before.includes('"cl"') && before.includes('"pl"'), "전제(첫 적재가 올스타 치러짐 표시를 남겼다)가 틀렸다");
    // 같은 달을 점수만 있고 링크가 없는 사본으로 바꿔 다시 적재한다
    await writeMonth(games, "07", july(null), "2026-07-31T00:00:00.000Z");
    const second = run();
    assert.equal(second.code, 1, `링크 모양만 바뀐 사본을 받아들였다: ${second.out}${second.err}`);
    assert.match(second.err, /못 읽은 행/);
    assert.equal(snapshot(), before, "되돌리지 않고 세 표(치러짐 표시 · 앞으로의 경기 · 경기)를 바꿨다");
  });
});

/**
 * ⚠⚠**적재기의 올스타 경로 가드**(2026-10-24 · PR-2b 재검토 RS F1) — 링크 없는 올스타(예정)는 남기지 않는다 · 두 번 적재해도 같다(M5) ·
 * 다른 달 날짜 행은 그 달 규칙대로(구단 행과 같은 결과) 적재하지 않고 요약에 찍는다.
 * ⚠올스타가 치러지기 전의 7월 사본에는 그 행이 링크 없이 있을 것이다(구단 행과 같은 모양 · ⚠그 시점의 사본은 안 쟀다) — 이 가드가 없으면
 *   미래 올스타가 치러짐 표시로 들어가고, 그 올스타가 링크 없이 취소되면 수집 판정 A 가 30일 운다.
 */
test("⚠⚠링크 없는 올스타(예정) 행은 치러짐 표시에도 앞으로의 경기에도 안 남는다 · 종료 0", async () => {
  await withLoad({ "07": allStarRow("0728", "セ・リーグ", "パ・リーグ") }, (d, out, err, code) => {
    assert.equal(code, 0, `${out}${err}`);
    assert.equal((d.raw.prepare("SELECT COUNT(*) n FROM schedule_played").get() as unknown as { n: number }).n, 0, "링크 없는 올스타를 치러짐 표시에 넣었다");
    assert.equal((d.raw.prepare("SELECT COUNT(*) n FROM upcoming_game").get() as unknown as { n: number }).n, 0, "올스타를 앞으로의 경기(화면)에 넣었다");
    assert.match(out, /구단 아닌 행 1건\(치러짐 표시로 0건 남김\)/);
  });
});

test("⚠올스타 행이 든 파일을 두 번 적재해도 결과가 같다(M5) · 종료 0", async () => {
  await withLoad(
    { "07": allStarRow("0728", "セ・リーグ", "パ・リーグ", { score: [5, 7], link: "/scores/2026/0728/cl-pl-01/" }) },
    (d, out, err, code) => {
      assert.equal(code, 0, `두 번째 적재가 실패했다: ${out}${err}`);
      const rows = d.raw.prepare("SELECT game_date d, home_code h, away_code a, seq FROM schedule_played").all() as unknown as { d: string; h: string; a: string; seq: number }[];
      assert.deepEqual(rows.map((r) => [r.d, r.h, r.a, r.seq]), [["2026-07-28", "cl", "pl", 0]], "두 번 적재하자 올스타 치러짐 표시가 늘었거나 사라졌다");
    },
    2,
  );
});

test("⚠한 달 파일에 섞인 다른 달 날짜의 올스타 행은 적재하지 않고 요약에 찍는다 — 구단 행과 같은 규칙", async () => {
  await withLoad(
    { "07": allStarRow("0801", "セ・リーグ", "パ・リーグ", { score: [5, 7], link: "/scores/2026/0801/cl-pl-01/" }) },
    (d, out, err, code) => {
      assert.equal(code, 0, `${out}${err}`);
      assert.equal((d.raw.prepare("SELECT COUNT(*) n FROM schedule_played").get() as unknown as { n: number }).n, 0, "다른 달 날짜의 올스타를 이 달 파일에서 적재했다");
      assert.match(out, /다른 달 날짜 행 1건 제외\(날짜: 2026-08-01\)/);
    },
  );
});

/** 한 시즌 아카이브를 직접 다루는 시험용 — 달마다 본문과 사이드카를 쓴다 */
async function writeMonth(games: string, mm: string, body: string, checkedAt = "2026-08-17T00:44:00.000Z"): Promise<void> {
  await writeFile(join(games, `schedule_${mm}.html.gz`), gzipSync(`<table>${body}</table>`));
  await writeFile(join(games, `schedule_${mm}.meta.json`), JSON.stringify({ checkedAt }));
}

async function withArchive(fn: (ctx: {
  games: string; run: () => { code: number; out: string; err: string }; db: () => ReturnType<typeof openDb>;
}) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "bb-upcoming-arch-"));
  const games = join(dir, "archive", "npb", "games", "2026");
  await mkdir(games, { recursive: true });
  const dbPath = join(dir, "t.sqlite");
  openDb(dbPath, NOW).close();
  try {
    await fn({
      games,
      run: () => {
        const r = spawnSync(process.execPath, [TOOL, join(dir, "archive"), dbPath, "2026"], { encoding: "utf8" });
        return { code: r.status ?? 1, out: r.stdout, err: r.stderr };
      },
      db: () => openDb(dbPath, NOW),
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const count = (db: ReturnType<typeof openDb>, sql: string): number =>
  (db.raw.prepare(sql).get() as unknown as { n: number }).n;

/**
 * ⚠**교체 단위는 「읽은 달」이다**(설계 D5 · 콜드 리뷰 지적). 시즌 단위로 지우면 **파일이 빠진 달의 증거까지 지워져**
 * 누락 판정이 조용히 풀린다(복원 누락 · 경로 오류). 사라진 달은 **행을 보존하고 exit 1** 로 알린다.
 */
test("⚠사본이 사라진 달의 행은 보존하고 실패로 알린다 — 읽은 달만 바꾼다", async () => {
  await withArchive(async ({ games, run, db }) => {
    await writeMonth(games, "08", padMonth("08", row("0816", "巨人", "阪神", "東京ドーム", "18:00", "/scores/2026/0816/t-g-15/")));
    await writeMonth(games, "09", padMonth("09", row("0901", "巨人", "阪神", "東京ドーム", "18:00", "/scores/2026/0901/t-g-20/")
      + row("0930", "DeNA", "巨人", "横　浜", "18:00")));
    let r = run();
    assert.equal(r.code, 0, `첫 적재가 실패했다: ${r.out}${r.err}`);
    // 9월 사본이 사라지고 8월은 내용이 바뀐다
    await rm(join(games, "schedule_09.html.gz"));
    await rm(join(games, "schedule_09.meta.json"));
    await writeMonth(games, "08", padMonth("08", row("0817", "阪神", "巨人", "甲子園", "18:00", "/scores/2026/0817/g-t-16/")), "2026-08-18T00:44:00.000Z");
    r = run();
    assert.equal(r.code, 1, "사본이 사라진 달이 있는데 성공으로 끝냈다");
    assert.match(r.err, /사본이 사라진 달 09/);
    const d = db();
    try {
      assert.equal(count(d, "SELECT COUNT(*) n FROM schedule_played WHERE game_date LIKE '2026-09-%'"), 1, "사라진 달의 치러짐 표시를 지웠다");
      assert.equal(count(d, "SELECT COUNT(*) n FROM upcoming_game WHERE game_date LIKE '2026-09-%'"), 1, "사라진 달의 앞으로의 경기를 지웠다");
      assert.equal(count(d, "SELECT COUNT(*) n FROM schedule_month WHERE month = 9"), 1, "사라진 달의 사본 기록을 지웠다");
      const aug = d.raw.prepare("SELECT game_date FROM schedule_played WHERE game_date LIKE '2026-08-%'").all() as unknown as { game_date: string }[];
      assert.deepEqual(aug.map((x) => x.game_date), ["2026-08-17"], "읽은 달(8월)을 바꾸지 않았다");
      const augMonth = d.raw.prepare("SELECT fetched_at f FROM schedule_month WHERE month = 8").get() as unknown as { f: string };
      assert.equal(augMonth.f, "2026-08-18T00:44:00.000Z");
    } finally {
      d.close();
    }
  });
});

/**
 * ⚠**롤백 반경은 「이번 실행에서 읽은 전체」다**(2026-09-11 · 3중 검토 1차 F1 · 2차가 실험으로 확인).
 * 교체 **단위**는 달이지만 트랜잭션은 실행 하나다 — 9월이 못 읽힌 날에는 **정상인 8월의 새 치러짐 표시·사본 시각도 함께 되돌린다.**
 * 의도다: 그날은 이미 exit 1 로 잡이 실패해 배포가 막히고, 달마다 커밋해도 그건 같다. 잃는 것은 실패 기간의 부분 갱신뿐이고
 * B(사본이 낡으면 예고로 판정)가 하루 전체 누락을 여전히 잡는다. **바꾸려면 이 시험부터 바꿔라** — 조용히 반경이 바뀌지 않게.
 */
test("⚠한 실행에서 못 읽은 달이 있으면 같이 읽은 정상 달의 갱신도 되돌린다 — 반경은 실행 전체다", async () => {
  await withArchive(async ({ games, run, db }) => {
    await writeMonth(games, "08", padMonth("08", row("0816", "巨人", "阪神", "東京ドーム", "18:00", "/scores/2026/0816/t-g-15/")));
    await writeMonth(games, "09", padMonth("09", row("0901", "巨人", "阪神", "東京ドーム", "18:00")));
    assert.equal(run().code, 0);
    // 8월은 정상으로 새 치러짐 표시가 붙고, 9월은 팀 칸이 비어 못 읽는다
    await writeMonth(
      games, "08",
      padMonth("08", row("0816", "巨人", "阪神", "東京ドーム", "18:00", "/scores/2026/0816/t-g-15/") + row("0820", "阪神", "巨人", "甲子園", "18:00", "/scores/2026/0820/g-t-16/")),
      "2026-08-21T00:44:00.000Z",
    );
    await writeMonth(games, "09", padMonth("09", row("0901", "", "阪神", "東京ドーム", "18:00")), "2026-08-21T00:44:00.000Z");
    const r = run();
    assert.equal(r.code, 1, "못 읽은 달이 있는데 성공으로 끝냈다");
    assert.match(r.err, /못 읽은 행이 있는 달/);
    const d = db();
    try {
      assert.equal(count(d, "SELECT COUNT(*) n FROM schedule_played WHERE game_date = '2026-08-20'"), 0, "같은 실행의 정상 달 갱신을 커밋했다 — 반경이 달로 바뀌었다");
      const m = d.raw.prepare("SELECT fetched_at f FROM schedule_month WHERE month = 8").get() as unknown as { f: string };
      assert.equal(m.f, "2026-08-17T00:44:00.000Z", "같은 실행의 정상 달 사본 시각을 새로 썼다");
    } finally {
      d.close();
    }
  });
});

/**
 * ⚠**「파싱이 됐다」가 「그 달 전부를 담았다」는 아니다**(설계 D5 · 콜드 리뷰 지적). 중간 날짜가 빠진 응답으로 달을 교체하면
 * 사라진 날의 치러짐 표시를 지우고 사본은 새로워져 누락 판정이 함께 풀린다 — **되돌리고 멈춘다.**
 */
test("⚠중간 날짜가 빠진 달은 되돌리고 멈춘다 — 기존 증거를 지우지 않는다", async () => {
  await withArchive(async ({ games, run, db }) => {
    const full = padMonth("10", row("1010", "巨人", "阪神", "東京ドーム", "18:00", "/scores/2026/1010/t-g-01/"));
    await writeMonth(games, "10", full);
    assert.equal(run().code, 0);
    // 10일 행이 빠진 응답
    const partial = full.replace(/<tr id="date1010"[\s\S]*?<\/tr>/, "");
    await writeMonth(games, "10", partial, "2026-10-12T00:44:00.000Z");
    const r = run();
    assert.equal(r.code, 1, "날짜가 빠진 달로 교체했다");
    assert.match(r.err, /날짜가 빠진 달 10/);
    const d = db();
    try {
      assert.equal(count(d, "SELECT COUNT(*) n FROM schedule_played WHERE game_date = '2026-10-10'"), 1, "기존 치러짐 표시를 지웠다");
      const m = d.raw.prepare("SELECT fetched_at f FROM schedule_month WHERE month = 10").get() as unknown as { f: string };
      assert.equal(m.f, "2026-08-17T00:44:00.000Z", "되돌리지 않고 사본 시각을 새로 썼다");
    } finally {
      d.close();
    }
  });
});

/**
 * **개막 달은 앞부분 날짜가 없다**(실측: 8시즌의 3월 · 2020년 6월 — 개막일부터 싣는다). 그 달에 DB 경기가 첫 날짜 행보다
 * 앞서 없으면 정상이다. ⚠있으면 앞부분이 **잘린** 것이다 — 되돌린다.
 */
test("개막 달의 앞부분 공백은 정상이다 — DB 에 더 이른 그 달 경기가 있으면 되돌린다", async () => {
  const march = (): string => {
    let s = row("0327", "巨人", "阪神", "東京ドーム", "18:00", "/scores/2026/0327/t-g-01/");
    for (let d = 28; d <= 31; d++) s += `<tr id="date03${d}" class=""><th>3/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    return s;
  };
  await withArchive(async ({ games, run }) => {
    await writeMonth(games, "03", march());
    const r = run();
    assert.equal(r.code, 0, `개막 달의 앞부분 공백을 실패로 봤다: ${r.err}`);
    // 같은 사본을 다시 받아도 정상이다 — 전에 관측한 가장 이른 날이 첫 날짜 행과 같다
    await writeMonth(games, "03", march(), "2026-03-29T00:44:00.000Z");
    const again = run();
    assert.equal(again.code, 0, `개막 달을 다시 적재하자 실패로 봤다: ${again.err}`);
  });
  await withArchive(async ({ games, run, db }) => {
    const d = db();
    upsertGame(d, {
      gameId: "early", season: 2026, gameDate: "2026-03-20", awayCode: "t", homeCode: "g", gameNo: 1,
      status: "played", notPlayedReason: null, competition: "regular", sourceUrl: "https://npb.jp/x",
      fetchedAt: NOW, awayRuns: 0, homeRuns: 1,
    });
    d.close();
    await writeMonth(games, "03", march());
    const r = run();
    assert.equal(r.code, 1, "그 달에 더 이른 경기가 DB 에 있는데 앞부분이 잘린 사본을 받았다");
    assert.match(r.err, /날짜가 빠진 달 03/);
    assert.match(r.err, /근거: 경기 행·치러짐 표시가 2026-03-20/, "멈춘 근거(사실)를 말하지 않는다");
  });
});

/**
 * ⚠⚠**앞부분 공백을 허용할지 `game` 만 보고 정하면 바로 그 누락이 근거에서 빠진다**(2026-09-11 · 3중 검토 3차 P1 · 실행 재현).
 * 10/1 경기를 못 받아 `game` 에 10/3 만 있을 때, 10/1 행이 잘린 사본(10/2~31)이 오면 「그 달에 첫 날짜 행보다 이른 경기가 없다」가
 * 참이 되어 **개막 달로 받아들이고** — 10/1 의 치러짐 표시를 지우고 사본 시각을 새로 써서 A·B 가 **함께 풀린다.**
 * → 근거는 둘이다(설계 D5): ⑴ 치러진 사실(경기 행 · 치러짐 표시) ⑵ **받아들인 전 사본의 내용 있는 첫 날짜**(`schedule_month.first_content`)가
 *   이미 왔는데 새 사본에 없다. 아래 두 경우는 전 사본이 10/1 부터 실었으므로 ⑵ 가 잡는다(첫 경우는 ⑴ 도).
 */
test("⚠⚠전에 관측한 날이 빠진 사본은 개막 달이 아니다 — 누락 증거를 지우지 않고 멈춘다", async () => {
  const oct = (withFirst: boolean, first: string): string => {
    let s = withFirst ? first : "";
    s += row("1003", "巨人", "阪神", "東京ドーム", "18:00", "/scores/2026/1003/t-g-03/");
    for (let d = 2; d <= 31; d++) {
      if (d === 3) continue;
      s += `<tr id="date10${String(d).padStart(2, "0")}" class=""><th>10/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    }
    return s;
  };
  const cases = [
    { label: "치러짐 표시", first: row("1001", "DeNA", "広島", "横　浜", "18:00", "/scores/2026/1001/c-db-01/"), table: "schedule_played" },
    { label: "앞으로의 경기", first: row("1001", "DeNA", "広島", "横　浜", "18:00"), table: "upcoming_game" },
  ];
  for (const c of cases) {
    await withArchive(async ({ games, run, db }) => {
      const pre = db();
      upsertGame(pre, {
        gameId: "oct3", season: 2026, gameDate: "2026-10-03", awayCode: "t", homeCode: "g", gameNo: 1,
        status: "played", notPlayedReason: null, competition: "regular", sourceUrl: "https://npb.jp/x",
        fetchedAt: NOW, awayRuns: 0, homeRuns: 1,
      });
      pre.close();
      await writeMonth(games, "10", oct(true, c.first));
      assert.equal(run().code, 0, `${c.label}: 완결된 사본의 첫 적재가 실패했다`);
      // 10/1 행이 잘린 사본 — 10/2 부터 싣는다
      await writeMonth(games, "10", oct(false, c.first), "2026-10-04T00:44:00.000Z");
      const r = run();
      assert.equal(r.code, 1, `${c.label}: 전에 관측한 10/1 이 빠진 사본을 개막 달로 받았다`);
      assert.match(r.err, /날짜가 빠진 달 10/);
      const d = db();
      try {
        assert.equal(count(d, `SELECT COUNT(*) n FROM ${c.table} WHERE game_date = '2026-10-01'`), 1, `${c.label}: 10/1 관측을 지웠다`);
        const m = d.raw.prepare("SELECT fetched_at f FROM schedule_month WHERE month = 10").get() as unknown as { f: string };
        assert.equal(m.f, "2026-08-17T00:44:00.000Z", `${c.label}: 되돌리지 않고 사본 시각을 새로 썼다`);
      } finally {
        d.close();
      }
    });
  }
});

/**
 * ⚠⚠**잘림의 증거는 「받아들인 전 사본이 실었던 첫 날」이다**(2026-09-11 · 3라운드 재검토 2·3차 · 실행 재현).
 *
 * 1회: `game` 만 봤다 → 누락된 바로 그 경기가 근거에서 빠졌다(3중 검토 3차 P1).
 * 2회: 앞으로의 경기 · 予告先発을 「관측한 날」로 더했다 → 予告先発은 **어디서도 안 지워지고 `load-starters` 가 아카이브에서 되살려**,
 *   개막이 미뤄진 옛 날짜가 **지나는 순간** 적재기를 시즌 내내 멈췄고 런북 복구도 같은 실행에서 되돌려졌다(재검토 2·3차).
 * → 다른 표의 관측으로 추측하지 않고 **그 달 페이지 자신의 이력**을 본다: 받아들인 사본의 내용 있는 첫 날짜를 `schedule_month.first_content` 에 두고(빈 행은 세지 않는다 · 4라운드 F2),
 *   새 사본이 그보다 늦게 시작하는데 **그 날이 이미 왔으면**(사본을 받은 JST 날짜 ≥ 그 날) 잘린 것이다.
 *   ⚠예정 표기(대진 미정)만 있던 날도 날짜 행이라 첫 날짜가 된다 — 予告先発에 기대지 않고 B 의 근거를 지킨다.
 */
test("⚠⚠전 사본이 실었던 첫 날이 이미 왔는데 빠진 사본은 멈춘다 — 예정 표기만 있던 날도 · 予告先発 없이", async () => {
  const ph = (mmdd: string): string =>
    `<tr id="date${mmdd}" class=""><th>${Number(mmdd.slice(0, 2))}/${Number(mmdd.slice(2))}</th><td><div class="commentLong">セ・CSファーストS</div></td><td><div class="place"></div></td></tr>`;
  const oct = (withFirst: boolean): string => {
    let s = withFirst ? ph("1001") : "";
    for (let d = 2; d <= 31; d++) s += `<tr id="date10${String(d).padStart(2, "0")}" class=""><th>10/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    return s;
  };
  await withArchive(async ({ games, run, db }) => {
    await writeMonth(games, "10", oct(true), "2026-09-30T00:44:00.000Z");
    assert.equal(run().code, 0, "완결된 사본의 첫 적재가 실패했다");
    await writeMonth(games, "10", oct(false), "2026-10-04T00:44:00.000Z");
    const r = run();
    assert.equal(r.code, 1, "전 사본이 10/1 부터 실었는데 10/1 이 빠진 사본을 개막 달로 받았다 — B 가 꺼진다");
    assert.match(r.err, /날짜가 빠진 달 10/);
    assert.match(r.err, /전 사본이 2026-10-01 부터 내용을 실었/, "멈춘 근거(전 사본의 첫 날)를 말하지 않는다 — 운영자가 엉뚱한 행을 지운다");
    const d = db();
    try {
      const m = d.raw.prepare("SELECT fetched_at f, first_content l FROM schedule_month WHERE month = 10").get() as unknown as { f: string; l: string };
      assert.equal(m.f, "2026-09-30T00:44:00.000Z", "되돌리지 않고 사본 시각을 새로 썼다 — B 가 꺼진다");
      assert.equal(m.l, "2026-10-01", "되돌리지 않고 기준선을 옮겼다");
    } finally {
      d.close();
    }
  });
});

/**
 * ⚠**「이미 왔다」의 경계는 JST 자정이다**(3라운드 재검토 2차 R3-3). 그날 받은 사본은 그날을 싣는다 — 경기가 중지돼도 날짜 행은 링크를 단 채 남는다
 * (실물 중지 287행). 날짜를 지우는 일정 변경은 **미리** 공표된다. ⚠2차는 「그날 22:00」을 제안했지만 그러면 그날 낮의 잘린 사본 한 장이
 * 기준선을 넘겨 이후 잘림이 안 보인다.
 */
test("⚠「이미 왔다」는 JST 날짜로 가른다 — 9/30 23:59 JST 에 받은 사본은 10/1 을 몰라도 되고 10/1 00:00 JST 사본은 실어야 한다", async () => {
  const oct = (from: number): string => {
    let s = from === 1 ? row("1001", "巨人", "阪神", "東京ドーム", "18:00") : "";
    for (let d = Math.max(from, 2); d <= 31; d++) s += `<tr id="date10${String(d).padStart(2, "0")}" class=""><th>10/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    return s;
  };
  for (const [checkedAt, want] of [["2026-09-30T14:59:00.000Z", 0], ["2026-09-30T15:00:00.000Z", 1]] as const) {
    await withArchive(async ({ games, run }) => {
      await writeMonth(games, "10", oct(1), "2026-09-29T00:44:00.000Z");
      assert.equal(run().code, 0);
      await writeMonth(games, "10", oct(2), checkedAt);
      const r = run();
      assert.equal(r.code, want, `${checkedAt}(JST ${want === 0 ? "9/30 23:59" : "10/1 00:00"}) 사본의 판정이 틀렸다: ${r.err}`);
    });
  }
});

/**
 * ⚠⚠**아직 오지 않은 날은 정당하게 사라질 수 있다 — 개막이 같은 달 안에서 늦춰지면**(2026-09-11 · 수정분 재검토 2차 D1 · 3라운드 2·3차 R3-1 · 실행 재현).
 * 다른 표의 관측을 근거로 삼자 3/26 개막을 본 뒤 3/30 으로 늦춘 사본이 멈췄고(멈추면 되돌리므로 영원히), 날짜를 가려도 **予告先発은 안 지워져**
 * 옛 개막일이 **지나는 순간** 다시 멈췄다. 이제 근거는 **받아들인 사본의 첫 날짜**라 3/11 사본을 받는 순간 기준선이 3/30 으로 옮겨 가고,
 * 옛 날짜가 지나도 예고 행이 남아도 멈추지 않는다.
 */
test("⚠⚠개막이 같은 달 안에서 늦춰진 사본은 받는다 — 아직 오지 않은 날의 관측으로 멈추지 않는다", async () => {
  await withArchive(async ({ games, run, db }) => {
    let early = row("0326", "巨人", "阪神", "東京ドーム", "18:00");
    for (let d = 27; d <= 31; d++) early += `<tr id="date03${d}" class=""><th>3/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    await writeMonth(games, "03", early, "2026-03-10T00:44:00.000Z");
    assert.equal(run().code, 0);
    // 원래 개막일의 예고도 이미 나와 있었다 — 아직 오지 않은 날의 예고도 잘림의 증거가 아니다
    const pre = db();
    for (const [team, opp] of [["g", "t"], ["t", "g"]] as const) {
      pre.raw.prepare(
        `INSERT INTO probable_pitcher (game_date, team_code, opponent_code, player_id, source_name, venue, start_time, league, source_url, fetched_at)
         VALUES ('2026-03-26', ?, ?, NULL, NULL, NULL, '18:00', 'cl', 'https://npb.jp/announcement/starter/', '2026-03-10T04:00:00.000Z')`,
      ).run(team, opp);
    }
    pre.close();
    const late = row("0330", "巨人", "阪神", "東京ドーム", "18:00") + `<tr id="date0331" class=""><th>3/31</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    await writeMonth(games, "03", late, "2026-03-11T00:44:00.000Z");
    const r = run();
    assert.equal(r.code, 0, `개막 연기(아직 오지 않은 3/26 이 사라짐)를 잘린 사본으로 봤다: ${r.err}`);
    assert.equal(run().code, 0, "다음 실행에서도 풀리지 않았다");
    // ⚠⚠옛 개막일(3/26)이 **지난 뒤**에 받은 사본도 받는다 — 예고 행이 남아 있어도(3라운드 재검토 2·3차 R3-1 · 실행 재현)
    await writeMonth(games, "03", late, "2026-03-27T00:44:00.000Z");
    const after = run();
    assert.equal(after.code, 0, `옛 개막일이 지나자 받아들였던 연기 사본을 다시 거부했다 — 시즌 내내 멈춘다: ${after.err}`);
    const d = db();
    try {
      const dates = (d.raw.prepare("SELECT game_date g FROM upcoming_game WHERE game_date LIKE '2026-03-%' ORDER BY 1").all() as unknown as { g: string }[]).map((x) => x.g);
      assert.deepEqual(dates, ["2026-03-30"], "늦춰진 개막으로 앞으로의 경기를 바꾸지 않았다");
    } finally {
      d.close();
    }
  });
  // ⚠사본 시각을 모르면 「이미 지난 날」을 가를 수 없다 — 전부 세어 멈춘다(안전한 쪽 · M11)
  await withArchive(async ({ games, run }) => {
    let early = row("0326", "巨人", "阪神", "東京ドーム", "18:00");
    for (let d = 27; d <= 31; d++) early += `<tr id="date03${d}" class=""><th>3/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    await writeMonth(games, "03", early, "2026-03-10T00:44:00.000Z");
    assert.equal(run().code, 0);
    const late = row("0330", "巨人", "阪神", "東京ドーム", "18:00") + `<tr id="date0331" class=""><th>3/31</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    await writeMonth(games, "03", late, "not-a-date");
    const r = run();
    assert.equal(r.code, 1, "사본 시각을 모르는데 전에 관측한 날이 빠진 사본을 받았다");
    assert.match(r.err, /날짜가 빠진 달 03/);
  });
});

/**
 * ⚠⚠**기준선은 「내용이 있는 첫 날짜 행」이다 — 빈 행은 세지 않는다**(2026-09-11 · 4라운드 재검토 2차 F2).
 * 개막 전에 받은 3월 페이지가 3/1 부터 빈 행을 싣고(⚠실물 표본 없음) 뒤 페이지가 개막일부터 싣는다면, 빈 행까지 센 기준선(03-01)은
 * 「이미 온 날이 빠졌다」로 **3월부터 적재기를 멈춘다.** ⚠대가: 전 사본에서 비어 있던 날이 빠진 것은 받아들인다 — 그 사이 그 빈 날에 경기가 생겼거나
 * **첫 내용일이 오기 전**에 받은 사본이 첫 내용일을 넘어 잘려 있으면 못 잡는다(5라운드 재검토 2차 D1 · 설계 §5). 첫 내용일이 온 뒤의 잘림은 멈춘다(6라운드 3차).
 */
test("⚠⚠빈 행으로 시작하던 개막 달 사본 뒤에 개막일부터 싣는 사본은 받는다 — 빈 행은 기준선이 아니다", async () => {
  await withArchive(async ({ games, run, db }) => {
    let pre = "";
    for (let d = 1; d <= 26; d++) pre += `<tr id="date03${String(d).padStart(2, "0")}" class=""><th>3/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    const tail = row("0327", "巨人", "阪神", "東京ドーム", "18:00") +
      [28, 29, 30, 31].map((d) => `<tr id="date03${d}" class=""><th>3/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`).join("");
    await writeMonth(games, "03", pre + tail, "2026-03-02T00:44:00.000Z");
    assert.equal(run().code, 0);
    await writeMonth(games, "03", tail, "2026-03-20T00:44:00.000Z");
    const r = run();
    assert.equal(r.code, 0, `빈 행 3/1~26 이 빠진 개막 달 사본을 잘린 사본으로 봤다 — 3월부터 멈춘다: ${r.err}`);
    const d = db();
    try {
      const m = d.raw.prepare("SELECT first_content c FROM schedule_month WHERE month = 3").get() as unknown as { c: string };
      assert.equal(m.c, "2026-03-27");
    } finally {
      d.close();
    }
  });
});

/**
 * ⚠**기준선은 문서 순서가 아니라 날짜 순서의 첫 내용 행이다**(5라운드 재검토 1차 V1 · 2차 확정 · 실행 재현).
 * 파서의 내용 키는 페이지에 **나온 순서**라, 날짜가 뒤바뀐 페이지(실물 75장에는 0장)에서 첫 원소를 쓰면 너무 늦은 날이 기준선이 되고
 * 그 뒤의 잘림이 조용히 통과한다.
 * ⚠**날짜를 한 자리 · 두 자리에 걸쳐 둔다**(6라운드 재검토 2차 F2) — 3/2 · 3/5 로 두었더니 비교 함수를 뺀 `.sort()`(사전식)가 같은 순서를 내
 *   뮤턴트가 살아남았다. 사전식이면 `12` 가 `5` 보다 앞선다(실물 75개월 중 9개월의 기준선이 늦어진다 · 2차 계산).
 */
test("⚠날짜 순서가 뒤바뀐 페이지에서도 기준선은 가장 이른 내용 행이다 — 그 뒤 잘림을 놓치지 않는다", async () => {
  await withArchive(async ({ games, run, db }) => {
    const blank = (d: number): string => `<tr id="date03${String(d).padStart(2, "0")}" class=""><th>3/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    // 3/1 공백 · 3/12 경기(문서상 먼저) · 3/5 경기(문서상 나중) · 나머지 공백
    let body = blank(1) + row("0312", "巨人", "阪神", "東京ドーム", "18:00") + row("0305", "阪神", "巨人", "甲子園", "18:00");
    for (let d = 2; d <= 31; d++) if (d !== 5 && d !== 12) body += blank(d);
    await writeMonth(games, "03", body, "2026-02-20T00:44:00.000Z");
    assert.equal(run().code, 0);
    const d1 = db();
    try {
      const m = d1.raw.prepare("SELECT first_content c FROM schedule_month WHERE month = 3").get() as unknown as { c: string };
      assert.equal(m.c, "2026-03-05", "날짜 순서(숫자)의 첫 내용 행이 아니다 — 문서 순서나 사전식 순서로 골랐다");
    } finally {
      d1.close();
    }
    let truncated = row("0312", "巨人", "阪神", "東京ドーム", "18:00");
    for (let d = 13; d <= 31; d++) truncated += blank(d);
    await writeMonth(games, "03", truncated, "2026-03-06T00:44:00.000Z");
    assert.equal(run().code, 1, "3/5 경기까지 잘린 사본을 받았다 — 기준선이 너무 늦었다");
  });
});

/**
 * ⚠**첫 날짜 행도 날짜 순서(숫자)로 고른다**(6라운드 재검토 2차 m3 — 사전식 정렬 뮤턴트가 살아남았다).
 * 뒤섞인 페이지에서 첫 날짜 행을 늦게 잡으면 앞부분 공백이 부풀어, 기준선(3/8)보다 이른 날부터 싣는 정당한 사본을 「이미 온 날이 빠졌다」로 멈춘다.
 * 문서 순서로 3/20 을 먼저 두고(정렬 없음 → 20) 3/6~3/31 을 싣는다(사전식 → 10 · 숫자 → 6).
 */
test("⚠첫 날짜 행도 날짜 순서로 고른다 — 뒤섞인 페이지의 앞부분 공백을 부풀려 정당한 사본을 멈추지 않는다", async () => {
  await withArchive(async ({ games, run }) => {
    const blank = (d: number): string => `<tr id="date03${String(d).padStart(2, "0")}" class=""><th>3/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    let full = "";
    for (let d = 1; d <= 31; d++) full += d === 8 ? row("0308", "巨人", "阪神", "東京ドーム", "18:00") : blank(d);
    await writeMonth(games, "03", full, "2026-03-01T00:44:00.000Z");
    assert.equal(run().code, 0);
    let shuffled = blank(20);
    for (let d = 6; d <= 31; d++) if (d !== 20) shuffled += d === 8 ? row("0308", "巨人", "阪神", "東京ドーム", "18:00") : blank(d);
    await writeMonth(games, "03", shuffled, "2026-03-09T00:44:00.000Z");
    const r = run();
    assert.equal(r.code, 0, `3/6 부터 싣는 사본을 늦은 첫 날짜 행으로 재어 멈췄다: ${r.err}`);
  });
});

/**
 * ⚠**기준선은 그 달의 내용 행만 본다**(5라운드 재검토 2차 M18 — 월 필터를 지워도 통과하던 생존 뮤턴트).
 * 한 달 파일에 다른 달 날짜 행이 섞이면 그 날의 「일」이 그 달 기준선이 될 수 있다(`0901` → `2026-10-01`).
 */
test("⚠기준선은 그 달의 내용 행만 본다 — 파일에 섞인 다른 달 날짜 행은 기준선이 아니다", async () => {
  await withArchive(async ({ games, run, db }) => {
    let body = row("0901", "巨人", "阪神", "東京ドーム", "18:00"); // 10월 파일에 섞인 9/1(링크 없음)
    for (let d = 1; d <= 4; d++) body += `<tr id="date10${String(d).padStart(2, "0")}" class=""><th>10/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    body += row("1005", "阪神", "巨人", "甲子園", "18:00");
    for (let d = 6; d <= 31; d++) body += `<tr id="date10${String(d).padStart(2, "0")}" class=""><th>10/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    await writeMonth(games, "10", body, "2026-09-20T00:44:00.000Z");
    assert.equal(run().code, 0);
    const d = db();
    try {
      const m = d.raw.prepare("SELECT first_content c FROM schedule_month WHERE month = 10").get() as unknown as { c: string };
      assert.equal(m.c, "2026-10-05", "다른 달 날짜 행의 「일」을 그 달 기준선으로 썼다");
    } finally {
      d.close();
    }
  });
});

/**
 * ⚠⚠**그 달 파일은 그 달 행만 쓴다**(6라운드 재검토 2차 F3 · 실행 재현).
 * 교체가 **달 단위**라 다른 달 날짜 행을 넣으면 그 행을 지울 파일이 없다 — ⑴ 제 달 파일과 카드 번호가 겹쳐 헛 치러짐 표시가 남고(A 헛경보 ·
 * 섞인 행이 뒤 달 파일에 있든 앞 달 파일에 있든) ⑵ 제 달 파일이 없으면 **같은 입력의 두 번째 실행이 UNIQUE 충돌로 멈춘다**(M5 · 배포가 매일 막힌다).
 * ⚠시즌 단위로 지우던 옛 적재기에는 없던 문제다 — 달 단위 교체(설계 D5)가 만들었다. 실물 75장에는 섞인 행이 0행이다.
 */
test("⚠⚠한 달 파일에 섞인 다른 달 날짜 행은 적재하지 않는다 — 헛 치러짐 표시도 재실행 충돌도 없다(M5)", async () => {
  await withArchive(async ({ games, run, db }) => {
    // 9월 파일: 제 달 9/30 치러짐 + 섞인 10/1 치러짐 · 10월 파일: 제 달 10/1 치러짐 + 섞인 9/30 치러짐 — 두 방향
    await writeMonth(games, "09", padMonth("09", row("0930", "巨人", "阪神", "東京ドーム", "18:00", "/scores/2026/0930/t-g-24/")
      + row("1001", "DeNA", "巨人", "横　浜", "18:00", "/scores/2026/1001/g-db-25/")));
    await writeMonth(games, "10", padMonth("10", row("1001", "DeNA", "巨人", "横　浜", "18:00", "/scores/2026/1001/g-db-25/")
      + row("0930", "巨人", "阪神", "東京ドーム", "18:00", "/scores/2026/0930/t-g-24/")));
    for (const nth of [1, 2]) {
      const r = run();
      assert.equal(r.code, 0, `${nth}번째 실행이 실패했다: ${r.err}`);
      assert.match(r.out, /다른 달 날짜 행 2건 제외/, "섞인 행을 조용히 버렸다 — 요약에 세어 찍어야 한다");
    }
    const d1 = db();
    try {
      const played = d1.raw.prepare("SELECT game_date d, seq, source FROM schedule_played ORDER BY game_date, seq").all() as unknown as { d: string; seq: number; source: string }[];
      assert.deepEqual(
        played.map((p) => [p.d, p.seq, p.source]),
        [["2026-09-30", 0, "npb.jp/games/2026/schedule_09_detail"], ["2026-10-01", 0, "npb.jp/games/2026/schedule_10_detail"]],
        "섞인 행이 치러짐 표시로 들어갔다 — 짝지을 경기 행이 없는 두 번째 번호가 A 헛경보를 낸다",
      );
    } finally {
      d1.close();
    }
  });
  await withArchive(async ({ games, run, db }) => {
    // 제 달(9월) 파일이 없다 — 10월 파일에만 9/29(링크 없음) · 9/30(치러짐)이 섞였다
    await writeMonth(games, "10", padMonth("10", row("1005", "阪神", "巨人", "甲子園", "18:00")
      + row("0929", "巨人", "阪神", "東京ドーム", "18:00") + row("0930", "巨人", "阪神", "東京ドーム", "18:00", "/scores/2026/0930/t-g-24/")));
    for (const nth of [1, 2]) {
      const r = run();
      assert.equal(r.code, 0, `${nth}번째 실행이 멈췄다 — 지울 파일이 없는 다른 달 행이 다시 들어가 충돌했다: ${r.err}`);
    }
    const d2 = db();
    try {
      assert.equal(count(d2, "SELECT COUNT(*) n FROM upcoming_game WHERE substr(game_date, 6, 2) <> '10'"), 0, "다른 달 앞으로의 경기가 들어갔다");
      assert.equal(count(d2, "SELECT COUNT(*) n FROM schedule_played WHERE substr(game_date, 6, 2) <> '10'"), 0, "다른 달 치러짐 표시가 들어갔다");
      assert.equal(count(d2, "SELECT COUNT(*) n FROM upcoming_game"), 1, "제 달 경기까지 빠졌다");
    } finally {
      d2.close();
    }
  });
});

/**
 * ⚠**기준선 날이 지난 뒤 앞당겨진 사본도 받는다**(4라운드 재검토 2차 F6) — 앞부분이 **늘어난** 것은 잘림이 아니다.
 * ⚠`기준선 < 새 첫 날짜` 를 `기준선 ≠ 새 첫 날짜` 로 바꾸면 이 경우를 멈춘다(생존 뮤턴트였다).
 */
test("⚠기준선 날이 지난 뒤 개막이 앞당겨진 사본도 받는다 — 앞부분이 늘어난 것은 잘림이 아니다", async () => {
  await withArchive(async ({ games, run }) => {
    await writeMonth(games, "03", row("0330", "巨人", "阪神", "東京ドーム", "18:00") + `<tr id="date0331" class=""><th>3/31</th><td>&nbsp;</td><td>&nbsp;</td></tr>`, "2026-03-10T00:44:00.000Z");
    assert.equal(run().code, 0);
    let early = row("0327", "巨人", "阪神", "東京ドーム", "18:00");
    for (let d = 28; d <= 31; d++) early += `<tr id="date03${d}" class=""><th>3/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    await writeMonth(games, "03", early, "2026-03-31T00:44:00.000Z");
    const r = run();
    assert.equal(r.code, 0, `앞부분이 늘어난 사본을 잘린 사본으로 봤다: ${r.err}`);
  });
});

/**
 * ⚠**기준선은 시즌마다 따로다**(4라운드 재검토 2차 F6) — 조회에서 시즌을 빼면 전 시즌 같은 달의 기준선이 새 시즌 개막 달을 멈춘다(생존 뮤턴트였다).
 */
test("⚠기준선은 시즌마다 따로다 — 전 시즌 3월의 기준선이 새 시즌 개막 달을 멈추지 않는다", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bb-upcoming-seasons-"));
  const dbPath = join(dir, "t.sqlite");
  openDb(dbPath, NOW).close();
  const load = async (season: number, body: string, checkedAt: string): Promise<number> => {
    const g = join(dir, "archive", "npb", "games", String(season));
    await mkdir(g, { recursive: true });
    await writeMonth(g, "03", body, checkedAt);
    return spawnSync(process.execPath, [TOOL, join(dir, "archive"), dbPath, String(season)], { encoding: "utf8" }).status ?? 1;
  };
  try {
    const full = padMonth("03", row("0301", "巨人", "阪神", "東京ドーム", "18:00"), 2025);
    assert.equal(await load(2025, full, "2025-02-20T00:44:00.000Z"), 0);
    let opening = row("0327", "巨人", "阪神", "東京ドーム", "18:00");
    for (let d = 28; d <= 31; d++) opening += `<tr id="date03${d}" class=""><th>3/${d}</th><td>&nbsp;</td><td>&nbsp;</td></tr>`;
    assert.equal(await load(2026, opening, "2026-03-20T00:44:00.000Z"), 0, "전 시즌 3월의 기준선(2025-03-01)으로 2026 개막 달을 멈췄다");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/**
 * ⚠**이 가드가 따로 막는 경우는 「사본 기록(`schedule_month`)이 없는데 파일도 0개」다**(뮤테이션으로 확인).
 * 기록이 있으면 파일이 사라진 달은 「사본이 사라진 달」이 이미 잡는다. 기록이 없으면(021 이전에 적재한 DB · 기록이 지워진 DB)
 * 가드가 없을 때 **「일정 0개월분」으로 조용히 exit 0** 이 된다.
 */
test("⚠시즌 폴더에 일정 파일이 0개면 아무것도 지우지 않고 실패로 끝난다 — 사본 기록이 없어도", async () => {
  await withArchive(async ({ games, run, db }) => {
    await writeMonth(games, "08", padMonth("08", row("0818", "DeNA", "巨人", "横　浜", "17:45")));
    assert.equal(run().code, 0);
    const pre = db();
    pre.raw.exec("DELETE FROM schedule_month"); // 021 이전에 적재한 DB 와 같은 상태
    pre.close();
    await rm(join(games, "schedule_08.html.gz"));
    await rm(join(games, "schedule_08.meta.json"));
    const r = run();
    assert.equal(r.code, 1, "읽을 파일이 없는데 성공으로 끝냈다");
    const d = db();
    try {
      assert.equal(count(d, "SELECT COUNT(*) n FROM upcoming_game"), 1, "읽을 파일이 없는데 기존 일정을 지웠다");
    } finally {
      d.close();
    }
  });
});

// ---- PR-4 T3 · 새 시즌 폴더가 없을 때(설계 `2026-10-24-offseason-readiness-design.md` D2) ----------------------------------

/**
 * 시즌 폴더가 **없거나**(`missing`) **일정 파일이 0개**(`empty`)인 아카이브에 `S` 로 적재기를 띄운다.
 * ⚠세 표(예정 · 치러짐 표시 · 사본 기록)는 **어느 경우에도 안 바뀐다** — 사본이 없으면 바꿀 근거가 없다. 그래서 전후를 통째로 대조한다.
 */
async function withNoCopy(
  o: { season: number; folder: "missing" | "empty"; seed: (db: ReturnType<typeof openDb>) => void },
  fn: (r: { code: number; out: string; err: string }) => void,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "bb-upcoming-nocopy-"));
  const gamesRoot = join(dir, "archive", "npb", "games");
  await mkdir(gamesRoot, { recursive: true });
  if (o.folder === "empty") await mkdir(join(gamesRoot, String(o.season)), { recursive: true });
  const dbPath = join(dir, "t.sqlite");
  const seedDb = openDb(dbPath, NOW);
  try {
    o.seed(seedDb);
  } finally {
    seedDb.close();
  }
  const snapshot = (): string => {
    const d = openDb(dbPath, NOW);
    try {
      return JSON.stringify(
        ["upcoming_game", "schedule_played", "schedule_month"].map((t) => d.raw.prepare(`SELECT * FROM ${t} ORDER BY 1, 2, 3, 4`).all()),
      );
    } finally {
      d.close();
    }
  };
  try {
    const before = snapshot();
    const r = spawnSync(process.execPath, [TOOL, join(dir, "archive"), dbPath, String(o.season)], { encoding: "utf8" });
    assert.equal(snapshot(), before, "사본이 없는데 세 표(예정·치러짐 표시·사본 기록)를 바꿨다");
    fn({ code: r.status ?? 1, out: r.stdout, err: r.stderr });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 보유 시즌 2026 — 경기 하나 · 그 시즌의 예정 · 치러짐 표시 · 사본 기록 하나씩(다른 시즌의 행이 안 바뀌는 것도 본다) */
function held2026(d: ReturnType<typeof openDb>): void {
  upsertGame(d, {
    gameId: "2026/1001/g-t-01", season: 2026, gameDate: "2026-10-01", awayCode: "t", homeCode: "g", gameNo: 1,
    status: "played", notPlayedReason: null, competition: "regular", sourceUrl: "https://npb.jp/x", fetchedAt: NOW, awayRuns: 0, homeRuns: 1,
  });
  d.raw.prepare(
    `INSERT INTO upcoming_game (season, game_date, home_code, away_code, seq, venue, start_time, source, fetched_at)
     VALUES (2026, '2026-10-30', 'g', 't', 0, '東京ドーム', '18:00', 'npb.jp/games/2026/schedule_10_detail', ?)`,
  ).run(NOW);
  d.raw.prepare(
    `INSERT INTO schedule_played (season, game_date, home_code, away_code, seq, source, fetched_at)
     VALUES (2026, '2026-10-01', 'g', 't', 0, 'npb.jp/games/2026/schedule_10_detail', ?)`,
  ).run(NOW);
  d.raw.prepare(
    `INSERT INTO schedule_month (season, month, source, fetched_at, date_rows, games, first_content)
     VALUES (2026, 10, 'npb.jp/games/2026/schedule_10_detail', ?, 31, 2, '2026-10-01')`,
  ).run(NOW);
}

const FOLDERS = ["missing", "empty"] as const;

test("⚠⚠PR-4 T3 D2 1줄 — S = 보유 최신 시즌 + 1 · 그 시즌의 경기 0 · 받은 달 0 → 0 · 「사본이 아직 없다」 · 세 표 불변(폴더 없음 · 파일 0)", async () => {
  for (const folder of FOLDERS) {
    await withNoCopy({ season: 2027, folder, seed: held2026 }, (r) => {
      assert.equal(r.code, 0, `${folder}: 1월~개막 전에 매 실행 1 이다(새 시즌 폴더가 아직 없다):\n${r.err}`);
      assert.match(r.out, /2027 시즌 일정 사본이 아직 없다\(받은 달 0 · 경기 0\) — 표 불변/, folder);
      assert.doesNotMatch(r.out, /미공표/, "「미공표」라고 말했다 — 404 를 봤는지 모른다(M11)");
    });
  }
});

test("⚠⚠PR-4 T3 D2 2줄 — 경기 0 · 받은 달 0 이어도 S 가 보유 최신 + 1 이 아니면 1(시즌 인자 버그 · 경기가 하나도 없는 DB)", async () => {
  for (const folder of FOLDERS) {
    await withNoCopy({ season: 2028, folder, seed: held2026 }, (r) => {
      assert.equal(r.code, 1, `${folder}: 보유 최신 + 2 를 통과시켰다:\n${r.out}`);
      assert.match(r.err, /시즌 인자가 보유 범위와 안 맞는다/, folder);
    });
    await withNoCopy({ season: 2027, folder, seed: () => undefined }, (r) => {
      assert.equal(r.code, 1, `${folder}: 경기가 하나도 없는 DB(보유 최신 시즌 없음)를 통과시켰다:\n${r.out}`);
      assert.match(r.err, /시즌 인자가 보유 범위와 안 맞는다/, folder);
    });
  }
});

test("⚠PR-4 T3 D2 3줄 — 그 시즌의 경기 행이 있는데 사본이 없으면 1(모순 — 사본이 사라졌다)", async () => {
  for (const folder of FOLDERS) {
    await withNoCopy({
      season: 2027,
      folder,
      seed: (d) => {
        held2026(d);
        upsertGame(d, {
          gameId: "2027/0327/g-t-01", season: 2027, gameDate: "2027-03-27", awayCode: "t", homeCode: "g", gameNo: 1,
          status: "notPlayed", notPlayedReason: "雨天中止", competition: "regular", sourceUrl: "https://npb.jp/x", fetchedAt: NOW, awayRuns: null, homeRuns: null,
        });
      },
    }, (r) => {
      assert.equal(r.code, 1, `${folder}:\n${r.out}`);
      assert.match(r.err, /경기 행이 1건 있다 — 모순/, `${folder}: 모순(사본이 사라졌다)이라고 말하지 않았다`);
    });
  }
});

test("⚠⚠PR-4 T3 D2 4줄 — 그 시즌에 전에 받은 달(사본 기록)이 있는데 사본이 없으면 1(사본이 사라진 달) · S = 보유 최신 + 1 이어도", async () => {
  for (const folder of FOLDERS) {
    await withNoCopy({
      season: 2027,
      folder,
      seed: (d) => {
        held2026(d);
        // 2월 실행이 다음 달로 2027-03 을 받아 적재했다 — 그 뒤 사본이 사라졌다(복원 누락 · 경로 오류)
        d.raw.prepare(
          `INSERT INTO schedule_month (season, month, source, fetched_at, date_rows, games, first_content)
           VALUES (2027, 3, 'npb.jp/games/2027/schedule_03_detail', ?, 31, 6, '2027-03-26')`,
        ).run(NOW);
      },
    }, (r) => {
      assert.equal(r.code, 1, `${folder}: 사본이 사라진 달을 「아직 없다」로 통과시켰다:\n${r.out}`);
      assert.match(r.err, /사본이 사라진 달 03/, folder);
    });
  }
});

/**
 * ⚠**설계 D2 표에 더한 것**(PR-4 구현 · 보고에 적는다) — 사본 기록(`schedule_month`)이 없는데 **그 시즌의 예정·치러짐 표시가 있는** DB.
 * 021 이전에 적재한 DB 이거나 기록이 지워진 DB 다(위 「일정 파일이 0개면 … 사본 기록이 없어도」 시험과 같은 전제). 그 행은 **받은 사본이 있었다는 흔적**이라
 * `S = 보유 최신 + 1` 이어도 「아직 없다」가 아니다 — 통과시키면 사라진 사본이 조용히 0 이 된다.
 */
test("⚠PR-4 T3 D2(더함) — 사본 기록은 없는데 그 시즌의 예정·치러짐 표시가 있으면 1(받은 흔적이 있다)", async () => {
  for (const folder of FOLDERS) {
    await withNoCopy({
      season: 2027,
      folder,
      seed: (d) => {
        held2026(d);
        d.raw.prepare(
          `INSERT INTO upcoming_game (season, game_date, home_code, away_code, seq, venue, start_time, source, fetched_at)
           VALUES (2027, '2027-03-27', 'g', 't', 0, '東京ドーム', '18:00', 'npb.jp/games/2027/schedule_03_detail', ?)`,
        ).run(NOW);
      },
    }, (r) => {
      assert.equal(r.code, 1, `${folder}: 받은 흔적(예정 행)이 있는데 「아직 없다」로 통과시켰다:\n${r.out}`);
      assert.match(r.err, /앞으로의 경기 1행/, folder);
    });
  }
});

/**
 * ⚠**감지에 성공해도 데이터를 지켜야 한다.**
 * 처음에는 종료 코드만 1로 두었는데, 그 시점에 **DELETE 는 이미 커밋**돼 표가 빈 채로 남았다 —
 * 「감지기가 데이터를 못 지킨다」. 던져서 트랜잭션을 되돌린다.
 */
test("⚠실패할 때 기존 일정을 지우지 않는다 — 트랜잭션을 되돌린다", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bb-upcoming-keep-"));
  const games = join(dir, "archive", "npb", "games", "2026");
  await mkdir(games, { recursive: true });
  const write = async (body: string): Promise<void> => {
    await writeFile(join(games, "schedule_08.html.gz"), gzipSync(`<table>${padMonth("08", body)}</table>`));
    await writeFile(join(games, "schedule_08.meta.json"), JSON.stringify({ checkedAt: "2026-08-18T00:00:00.000Z" }));
  };
  const dbPath = join(dir, "t.sqlite");
  openDb(dbPath, NOW).close();
  try {
    // 1) 정상 마크업으로 넣는다
    await write(row("0818", "DeNA", "巨人", "横　浜", "17:45") + row("0819", "巨人", "阪神", "東京ドーム", "18:00"));
    let r = spawnSync(process.execPath, [TOOL, join(dir, "archive"), dbPath, "2026"], { encoding: "utf8" });
    assert.equal(r.status, 0, `첫 적재가 실패했다: ${r.stdout}${r.stderr}`);
    const db1 = openDb(dbPath, NOW);
    const before = (db1.raw.prepare("SELECT COUNT(*) n FROM upcoming_game").get() as unknown as { n: number }).n;
    db1.close();
    assert.equal(before, 2);

    // 2) 마크업이 바뀐다
    await write('<tr id="date0820"><td><div class="TEAM-A">DeNA</div></td></tr>');
    r = spawnSync(process.execPath, [TOOL, join(dir, "archive"), dbPath, "2026"], { encoding: "utf8" });
    assert.equal(r.status, 1, "마크업이 바뀌었는데 성공으로 끝냈다");

    // 3) ⚠**기존 일정이 남아 있어야 한다**
    const db2 = openDb(dbPath, NOW);
    const after = (db2.raw.prepare("SELECT COUNT(*) n FROM upcoming_game").get() as unknown as { n: number }).n;
    db2.close();
    assert.equal(after, before, "감지에는 성공했는데 기존 일정을 지워 버렸다");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/**
 * ⚠**NPB 가 구장을 채우면 다음 적재가 채운다** — 달 단위로 지우고 다시 넣으므로(M5) 미정이 굳지 않는다.
 * ⚠⚠**구장 칸 자체가 사라진 페이지는 「전부 미정」이 아니라 구조 변경이다**(M7). 미정을 `null` 로 받게 되면서 이 모양이
 *   구장 정본 표 대조를 통과하게 됐다 — 그래서 적재기가 직접 멈춘다. 이미 채운 구장은 그대로 남는다.
 */
test("⚠⚠미정이던 구장은 다음 사본에서 채워진다 · 구장 칸이 사라진 사본은 멈추고 채운 값을 지킨다", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bb-upcoming-venue-"));
  const games = join(dir, "archive", "npb", "games", "2026");
  await mkdir(games, { recursive: true });
  const dbPath = join(dir, "t.sqlite");
  openDb(dbPath, NOW).close();
  const load = async (body: string) => {
    await writeFile(join(games, "schedule_08.html.gz"), gzipSync(`<table>${padMonth("08", body)}</table>`));
    await writeFile(join(games, "schedule_08.meta.json"), JSON.stringify({ checkedAt: "2026-08-17T00:44:00.000Z" }));
    const r = spawnSync(process.execPath, [TOOL, join(dir, "archive"), dbPath, "2026"], { encoding: "utf8" });
    const db = openDb(dbPath, NOW);
    try {
      return { code: r.status, err: r.stderr, rows: db.raw.prepare("SELECT venue v, start_time t FROM upcoming_game").all().map((x) => ({ ...x })) };
    } finally {
      db.close();
    }
  };
  try {
    const undecided = await load(row("0818", "DeNA", "巨人", "&nbsp;", ""));
    assert.deepEqual([undecided.code, undecided.rows], [0, [{ v: null, t: null }]], undecided.err);
    const filled = [{ v: "横浜", t: "17:45" }];
    const decided = await load(row("0818", "DeNA", "巨人", "横　浜", "17:45"));
    assert.deepEqual([decided.code, decided.rows], [0, filled], decided.err);
    const renamed = await load(row("0818", "DeNA", "巨人", "横　浜", "17:45").replace('class="place"', 'class="stadium"'));
    assert.equal(renamed.code, 1, "구장 칸이 사라진 페이지를 「구장 미정」으로 받았다");
    assert.match(renamed.err, /구장 칸이 하나도 없는 달/);
    assert.deepEqual(renamed.rows, filled, "멈췄는데 채워 둔 구장을 지웠다");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
