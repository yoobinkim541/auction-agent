/**
 * 신탁사 자체 공매 공고(제목·상태·게시일·원문 주소) 수집 → gm_trust_notices.
 *   npm run collect:trust-notices
 * 4곳의 목록 첫 쪽만, 사이트당 요청 1건(하루 1회 실행). 한 곳이 실패해도 나머지는 받는다.
 * 실패한 곳은 last_seen_at 이 멈춰 화면의 "마지막 수집일"로 드러난다.
 */
import 'dotenv/config';
import { pool, query } from '../shared/db.ts';
import { fetchTrustNotices, TRUST_SOURCES, TRUST_SOURCE_KEYS, type TrustNotice } from '../crawler/adapters/trust-notices.ts';

const BETWEEN_SITES_MS = 2000;

async function upsert(rows: TrustNotice[]): Promise<void> {
  await query(
    `insert into gm_trust_notices as t (source, key, title, status, posted_on, url, region)
     select x.source, x.key, x.title, x.status, x."postedOn", x.url, x.region
       from jsonb_to_recordset($1::jsonb) as x(source text, key text, title text, status text, "postedOn" date, url text, region text)
     on conflict (source, key) do update set
       title = excluded.title, status = excluded.status, posted_on = coalesce(excluded.posted_on, t.posted_on),
       url = excluded.url, region = excluded.region, last_seen_at = now()`,
    [JSON.stringify(rows)],
  );
}

async function main(): Promise<void> {
  let failed = 0;
  for (const [i, source] of TRUST_SOURCE_KEYS.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, BETWEEN_SITES_MS));
    try {
      const rows = await fetchTrustNotices(source);
      await upsert(rows);
      const capital = rows.filter((r) => r.region !== 'other').length;
      console.log(`[trust-notices] ${TRUST_SOURCES[source].name}: ${rows.length}건(수도권 ${capital}건)`);
    } catch (e) {
      failed += 1;
      console.error(`[trust-notices] ✖ ${TRUST_SOURCES[source].name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (failed > 0) process.exitCode = 1;
}

main()
  .catch((e: unknown) => {
    console.error('[trust-notices] 실패:', e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
