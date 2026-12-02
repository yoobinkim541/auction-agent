/**
 * 크롤 수집 헬스체크 — status=ok 라도 n_found=0이면 실제론 굶고 있는 걸 잡아낸다.
 * 사용: npm run crawl:health    (cron에 걸고 비정상(exit 1) 시 알림으로 연결)
 *   임계: CRAWL_HEALTH_MAX_AGE_HOURS(기본 48) 내 실수집(n_found>0)이 없으면 비정상.
 * exit code: 0=정상, 1=비정상(굶음), 2=조회 실패.
 */
import 'dotenv/config';
import { recentCrawlRuns, pool, query } from '../shared/db.ts';
import { evaluateCrawlHealth } from '../shared/crawl-health.ts';
import { STATEMENT_PUBLISH_DAYS, summarizeImminentGaps, formatImminentGaps } from '../pipeline/report/data-gap.ts';

const MAX_AGE_H = Number(process.env.CRAWL_HEALTH_MAX_AGE_HOURS) || 48;

async function main(): Promise<void> {
  const rows = await recentCrawlRuns(50);
  const h = evaluateCrawlHealth(rows, Date.now(), MAX_AGE_H);

  console.log(`${h.healthy ? '✅' : '⛔'} 크롤 수집 헬스 — ${h.healthy ? '정상' : '비정상(신규 수집 굶음)'}`);
  console.log(`  마지막 실수집(n_found>0): ${h.lastHarvestAt ?? '없음'}${h.hoursSinceHarvest != null ? ` · ${h.hoursSinceHarvest}h 전` : ''} (임계 ${MAX_AGE_H}h)`);
  console.log(`  최근 연속 0건 수집: ${h.recentEmptyStreak}회`);
  for (const s of h.bySource) {
    console.log(`  - ${s.source}: 최근 ${s.lastStatus} · ${s.lastFound}건 @ ${s.lastAt ?? '?'}`);
  }
  if (h.reasons.length) console.log(`  사유: ${h.reasons.join(' · ')}`);

  // 명세서 공개 창(D-14) 안의 자료 공백 — 수집은 정상이어도 재수집이 따라가지 못하면 권리분석이 보류된 채 기일을 맞는다.
  const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  const imminent = await query<{ sale_date: string; headline: string | null }>(
    `select to_char(l.sale_date, 'YYYY-MM-DD') as sale_date, a.report->>'headline' as headline
       from gm_listings l
       left join gm_location_analysis a on a.listing_id = l.id
      where l.crawled_at >= current_date - 7
        and l.sale_date between $1::date and $1::date + $2::int`,
    [today, STATEMENT_PUBLISH_DAYS],
  );
  console.log(`  ${formatImminentGaps(summarizeImminentGaps(imminent.map((r) => ({ saleDate: r.sale_date, headline: r.headline })), today))}`);

  if (!h.healthy) process.exitCode = 1;
  await pool().end();
}

main().catch((e) => {
  console.error('헬스체크 실패:', e);
  process.exitCode = 2;
});
