/**
 * 024 — 앞으로의 경기의 구장을 **미정(NULL)일 수 있게** 표를 다시 만든다.
 *
 * ⚠SQLite 는 `NOT NULL` 을 못 풀어 표를 통째로 옮긴다. **하나라도 빠뜨리면 조용히 중복이 들어오거나 느려진다**(017 머리말) —
 * 그래서 「무엇이 바뀌었나」가 아니라 **「구장 칸 하나 말고는 그대로인가」**를 잰다.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyPendingMigrations, listMigrations, openDb } from "../src/db.ts";

const NOW = "2026-12-24T00:00:00.000Z";
const TARGET = "024-upcoming-venue-nullable.sql";

/** 표의 모양 — 칸(이름·형·NOT NULL·PK 순서) · 인덱스(이름·칸) · STRICT 여부 */
function shape(raw: DatabaseSync) {
  const cols = raw.prepare("SELECT name, type, \"notnull\" AS nn, pk FROM pragma_table_info('upcoming_game') ORDER BY cid").all().map((r) => ({ ...r }));
  const indexes = raw.prepare(
    `SELECT l.name, l."unique" AS uq, group_concat(i.name) AS cols
       FROM pragma_index_list('upcoming_game') l, pragma_index_info(l.name) i GROUP BY l.name ORDER BY l.name`,
  ).all().map((r) => ({ ...r }));
  const strict = (raw.prepare("SELECT strict AS s FROM pragma_table_list('upcoming_game')").get() as { s: number }).s;
  return { cols: cols as { name: string; nn: number }[], indexes, strict };
}

test("⚠024 는 빈 구장만 NULL 로 옮기고 나머지 값과 표의 모양을 그대로 둔다", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bb-venue-nullable-"));
  const path = join(dir, "t.sqlite");
  let raw: DatabaseSync | undefined;
  try {
    // 024 직전의 DB 를 만든다 — 기록 표만 있는 빈 파일에 024 를 뺀 나머지를 적용한다
    raw = new DatabaseSync(path);
    raw.exec("CREATE TABLE schema_migration (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
    assert.ok(listMigrations().includes(TARGET), `${TARGET} 이 없다`);
    applyPendingMigrations(raw, NOW, new Set(listMigrations().filter((n) => n >= TARGET)));
    const before = shape(raw);
    assert.equal(before.cols.find((c) => c.name === "venue")?.nn, 1, "전제가 틀렸다 — 024 전에 이미 NULL 을 받는다");
    const ins = raw.prepare(
      "INSERT INTO upcoming_game (season, game_date, home_code, away_code, seq, venue, start_time, source, fetched_at) VALUES (2027, '2027-03-26', ?, ?, ?, ?, ?, 'x', ?)",
    );
    ins.run("g", "d", 0, "", null, NOW);
    ins.run("t", "c", 0, "京セラD大阪", "18:00", null);
    raw.close();

    const db = openDb(path, NOW);
    raw = db.raw;
    const after = shape(raw);
    assert.deepEqual(after.cols.map((c) => (c.name === "venue" ? { ...c, nn: 1 } : c)), before.cols, "구장 말고 다른 칸이 바뀌었다");
    assert.equal(after.cols.find((c) => c.name === "venue")?.nn, 0, "구장이 아직 NULL 을 못 받는다");
    assert.deepEqual(after.indexes, before.indexes, "인덱스가 바뀌었다");
    assert.equal(after.strict, 1, "STRICT 가 빠졌다");
    const rows = raw.prepare("SELECT season, game_date, home_code, away_code, seq, venue, start_time, source, fetched_at FROM upcoming_game ORDER BY home_code").all().map((r) => ({ ...r }));
    assert.deepEqual(rows, [
      { season: 2027, game_date: "2027-03-26", home_code: "g", away_code: "d", seq: 0, venue: null, start_time: null, source: "x", fetched_at: NOW },
      { season: 2027, game_date: "2027-03-26", home_code: "t", away_code: "c", seq: 0, venue: "京セラD大阪", start_time: "18:00", source: "x", fetched_at: null },
    ]);
    assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'upcoming_game_old'").get() as { n: number }).n, 0, "옛 표가 남았다");
  } finally {
    raw?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
