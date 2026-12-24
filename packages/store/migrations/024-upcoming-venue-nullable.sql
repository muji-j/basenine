-- 024 앞으로의 경기의 구장을 **미정일 수 있게** 한다.
--
-- ⚠**NPB 는 개막 몇 달 전에 대진만 먼저 공표하고 구장 칸을 비워 둔다**(2026-12-24 확인 — 2027년 3월 상세 일정은
--   `京セラD大阪` 만 채워져 있었고 4월은 146칸 중 142칸이 비었다). 015 는 그 「미정」을 빈 문자열로 담았는데,
--   구장 정본 표 대조(`packages/domain/test/venues-db.test.ts`)가 `''` 를 **모르는 구장**으로 읽어 「시험」이 떨어지고 배포가 멈춘다.
--
-- ⚠**시험이 `''` 를 건너뛰게 하지 않는다** — `''` 는 구장 이름이 아니라 「없음」이고, 없음은 NULL 이다(M11 · `start_time` 과 같은 처방).
--   그래서 대조 시험은 한 글자도 안 바꾼다. 앞으로 `''` 가 다시 들어오면 그 시험이 그대로 잡는다.
--
-- ⚠**SQLite 는 `NOT NULL` 을 ALTER 로 못 푼다** — 표를 다시 만든다(014 · 017 과 같은 이유, 같은 처방).
--   매 적재마다 월간 일정에서 달 단위로 다시 만드는 파생 표라 재구축이 안전하다. 그래도 값은 옮긴다(이번 적재가 안 읽는 시즌의 행이 남게).
-- ⚠이미 들어간 `''` 는 NULL 로 옮긴다 — 그 행을 다시 쓸 적재가 없을 수 있다.
-- ⚠`STRICT`·`PRIMARY KEY`·인덱스 셋을 **원본 그대로** 유지한다. 바뀌는 것은 `venue` 의 `NOT NULL` 하나다.

ALTER TABLE upcoming_game RENAME TO upcoming_game_old;

CREATE TABLE upcoming_game (
  season     INTEGER NOT NULL,
  game_date  TEXT NOT NULL,
  home_code  TEXT NOT NULL,
  away_code  TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  -- `横浜` 등. ⚠**미정이면 NULL 이다. 빈 문자열이 아니다**(M11)
  venue      TEXT,
  start_time TEXT,
  source     TEXT NOT NULL,
  fetched_at TEXT,
  PRIMARY KEY (game_date, home_code, away_code, seq)
) STRICT;

INSERT INTO upcoming_game
  (season, game_date, home_code, away_code, seq, venue, start_time, source, fetched_at)
SELECT season, game_date, home_code, away_code, seq, NULLIF(venue, ''), start_time, source, fetched_at
FROM upcoming_game_old;

DROP TABLE upcoming_game_old;

CREATE INDEX IF NOT EXISTS upcoming_by_date ON upcoming_game (game_date);
CREATE INDEX IF NOT EXISTS upcoming_by_home ON upcoming_game (home_code, game_date);
CREATE INDEX IF NOT EXISTS upcoming_by_away ON upcoming_game (away_code, game_date);
