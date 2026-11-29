/**
 * 숏리스트·관심 매물 현장 사진 VLM 배치 판독기.
 *   npm run inspect:photos [-- --limit=20]
 *
 * 결과는 gm_location_analysis.report.photoInspection 과 gm_photo_inspections(마이그레이션 시)에 저장된다.
 */
import 'dotenv/config';
import { query, pool } from '../shared/db.ts';
import { inspectListingPhotos } from '../pipeline/vision/photo-inspector.ts';

interface TargetRow {
  listing_id: number;
  case_no: string;
  property_type: string;
  address: string;
  cache_paths: string[];
}

async function main(): Promise<void> {
  const limitArg = process.argv.find((a) => a.startsWith('--limit='));
  const limit = Math.max(1, parseInt(limitArg?.split('=')[1] ?? process.env.PHOTO_INSPECT_LIMIT ?? '20', 10) || 20);

  const rows = await query<TargetRow>(
    `select l.id as listing_id, l.case_no, l.property_type, l.address,
            array_agg(ph.cache_path order by ph.captured_at, ph.id) as cache_paths
       from gm_listings l
       join gm_location_analysis loc on loc.listing_id = l.id
       join gm_listing_photos ph on ph.listing_id = l.id and ph.status = 'active'
       left join gm_precision_evaluations p on p.listing_id = l.id
       left join gm_scores s on s.listing_id = l.id
      where (p.status in ('recommended', 'conditional') or l.is_favorite = true or s.passed_filter = true)
        and (l.sale_date is null or l.sale_date >= current_date)
        and (loc.report->'photoInspection') is null
      group by l.id, l.case_no, l.property_type, l.address, p.status, l.is_favorite, s.total_score
      order by (p.status = 'recommended') desc nulls last, l.is_favorite desc, s.total_score desc nulls last
      limit $1`,
    [limit],
  );

  if (rows.length === 0) {
    console.log('[inspect:photos] 판독 대상 매물이 없습니다.');
    await pool().end();
    return;
  }

  console.log(`[inspect:photos] 대상 ${rows.length}건 VLM 판독 시작…`);
  let done = 0;
  let skipped = 0;
  let failed = 0;

  for (const r of rows) {
    try {
      const hint = `${r.case_no} · ${r.property_type} · ${r.address}`;
      const result = await inspectListingPhotos(r.cache_paths, hint);
      if (!result) {
        skipped++;
        if (skipped === 1) console.log('[inspect:photos] OLLAMA_VISION_MODEL 또는 ANTHROPIC_API_KEY가 미설정되어 판독을 건너뜁니다.');
        continue;
      }
      await query(
        `update gm_location_analysis
            set report = coalesce(report, '{}'::jsonb) || $2::jsonb
          where listing_id = $1`,
        [r.listing_id, JSON.stringify({ photoInspection: result })],
      );
      await query(
        `insert into gm_photo_inspections
           (listing_id, exterior_age_score, condition_discount_pct, estimated_repair_tier, visual_red_flags, summary, model_version, photo_count, inspected_at)
         values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)
         on conflict (listing_id) do update set
           exterior_age_score=excluded.exterior_age_score,
           condition_discount_pct=excluded.condition_discount_pct,
           estimated_repair_tier=excluded.estimated_repair_tier,
           visual_red_flags=excluded.visual_red_flags,
           summary=excluded.summary,
           model_version=excluded.model_version,
           photo_count=excluded.photo_count,
           inspected_at=excluded.inspected_at`,
        [
          r.listing_id, result.exteriorAgeScore, result.conditionDiscountPct, result.estimatedRepairTier,
          JSON.stringify(result.visualRedFlags), result.summary, result.modelVersion, result.photoCount, result.inspectedAt,
        ],
      ).catch(() => { /* 마이그레이션 전이면 report JSONB만 유지 */ });
      done++;
      console.log(`✓ ${r.case_no} 노후도 ${result.exteriorAgeScore}/5 · ${result.estimatedRepairTier} · 플래그 ${result.visualRedFlags.length}건`);
    } catch (err) {
      failed++;
      console.error(`✗ ${r.case_no}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`[inspect:photos] 완료: 성공 ${done} · 생략 ${skipped} · 실패 ${failed}`);
  await pool().end();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
