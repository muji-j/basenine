/**
 * **구장·개시 시각이 아직 공표되지 않은 예정 경기를 화면이 어떻게 말하는가**(M11 · 024 마이그레이션).
 *
 * NPB 는 대진을 먼저 내고 구장과 시각은 나중에 채운다. 그 사이의 경기도 달력과 「次の試合」에 그대로 나와야 하고,
 * 미정인 칸이 빈 괄호(`（）`)나 `null` 이라는 글자로 새면 안 된다.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Fixture, build, regularSeason, section, text } from "./postseason-fixture.ts";

test("⚠구장·시각이 미정인 경기 — 「次の試合」은 아는 것만 말하고, 달력은 「時刻未定」, 対戦은 그 경기를 고를 수 있다", () => {
  const fx = new Fixture();
  try {
    fx.batch(() => {
      regularSeason(fx, { first: "2026-04-01", days: 30 });
      fx.upcoming("2026-05-02", "t", "g", { venue: null, startTime: null });
      fx.upcoming("2026-05-02", "db", "c", { seq: 1, venue: "横浜", startTime: null });
    });
    const files = build([{ data: fx.load(2026, "2026-05-01"), season: 2026 }], "2026-05-01", fx.collection("2026-05-01"));
    const page = (path: string): string => {
      const out = files.get(path);
      assert.ok(out !== undefined, `${path} 가 만들어지지 않았다`);
      return out;
    };
    const next = (code: string): string => text(/<s>次の試合<\/s><b>([\s\S]*?)<\/b>/.exec(page(`teams/${code}.html`))?.[1] ?? "(없음)");
    assert.equal(next("t"), "2026年5月2日 対巨人");
    assert.equal(next("g"), "2026年5月2日 ＠阪神");
    assert.equal(next("db"), "2026年5月2日 対広島（横浜）", "아는 구장까지 지웠다");
    assert.match(text(section(page("teams/t.html"), "b-teamcal")), /巨人時刻未定/);
    assert.match(text(page("matchup.html")), /阪神 − 巨人/);
    for (const path of ["teams/t.html", "teams.html", "matchup.html"]) {
      assert.ok(!/（）|\bnull\b/.test(text(page(path).replace(/<script[\s\S]*?<\/script>/g, ""))), `${path}: 미정이 빈 괄호나 null 로 새었다`);
    }
  } finally {
    fx.close();
  }
});
