/**
 * gm_listing_docs(doc_type='site_metrics')의 parsed_json.photos에 잔존하는
 * 인라인 이미지 본문(data:image/... 또는 생 base64)을 제거해 DB/덤프 폭증을 정리한다.
 *
 * 1단계(무손실 구출): 활성 매물(sale_date >= current_date) 중 gm_listing_photos에 아직 캐시되지 않은
 *                    인라인 사진을 먼저 로컬 WebP 파일 + gm_listing_photos 메타데이터로 저장한다.
 * 2단계(본문 치환): 모든 site_metrics 문서의 인라인 사진 본문을 gm_listing_photos의 active public_url로
 *                  치환(활성 사진이 없는 매각/종료 건은 photos 키 제거)한다.
 *
 * 사용:
 *   npm run photos:strip-inline-docs -- --dry-run
 *   npm run photos:strip-inline-docs
 */
import 'dotenv/config';
import { activeListingPhotoUrls, pool, query } from '../shared/db.ts';
import { isInlinePhotoBlob, sanitizeSiteMetricsPhotos } from '../shared/inline-photo.ts';
import { cacheListingPhotos } from '../shared/listing-photos.ts';

interface RescueRow {
  doc_id: string;
  listing_id: string;
  case_no: string;
  item_no: string;
  photos: unknown;
}

interface StripRow {
  doc_id: string;
  listing_id: string;
  parsed_json: Record<string, unknown>;
}

async function rescueUncachedActivePhotos(dryRun: boolean): Promise<{ listings: number; cachedPhotos: number }> {
  const rows = await query<RescueRow>(
    `select d.id as doc_id,
            d.listing_id,
            l.case_no,
            coalesce(nullif(l.item_no, ''), '1') as item_no,
            d.parsed_json -> 'photos' as photos
       from gm_listing_docs d
       join gm_listings l on l.id = d.listing_id
      where d.doc_type = 'site_metrics'
        and jsonb_typeof(d.parsed_json -> 'photos') = 'array'
        and jsonb_array_length(d.parsed_json -> 'photos') > 0
        and l.sale_date >= current_date
        and not exists (
          select 1 from gm_listing_photos p where p.listing_id = d.listing_id
        )
        and exists (
          select 1 from jsonb_array_elements_text(d.parsed_json -> 'photos') elem
          where elem like 'data:%' or length(elem) > 512
        )
      order by d.id`,
  );

  let cachedPhotos = 0;
  for (const row of rows) {
    const listingId = Number(row.listing_id);
    const sources = Array.isArray(row.photos)
      ? row.photos.filter((v): v is string => typeof v === 'string' && v.length > 0)
      : [];
    if (!sources.length) continue;
    if (dryRun) {
      cachedPhotos += sources.length;
      continue;
    }
    try {
      const urls = await cacheListingPhotos(listingId, row.case_no, row.item_no || '1', sources);
      cachedPhotos += urls.length;
    } catch (err) {
      console.warn(`[strip-inline-docs] 구출 캐시 실패 listing=${listingId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { listings: rows.length, cachedPhotos };
}

async function stripInlinePhotosBatched(dryRun: boolean, batchSize = 200): Promise<{ scanned: number; updated: number }> {
  let lastId = 0;
  let scanned = 0;
  let updated = 0;

  while (true) {
    const rows = await query<StripRow>(
      `select id as doc_id, listing_id, parsed_json
         from gm_listing_docs
        where doc_type = 'site_metrics'
          and id > $1
          and jsonb_typeof(parsed_json -> 'photos') = 'array'
          and jsonb_array_length(parsed_json -> 'photos') > 0
        order by id
        limit $2`,
      [lastId, batchSize],
    );
    if (!rows.length) break;

    for (const row of rows) {
      const docId = Number(row.doc_id);
      lastId = docId;
      scanned++;

      const photos = row.parsed_json?.photos;
      if (!Array.isArray(photos)) continue;
      const hasInline = photos.some((item) => typeof item !== 'string' || isInlinePhotoBlob(item));
      if (!hasInline) continue;

      const listingId = Number(row.listing_id);
      const cachedUrls = await activeListingPhotoUrls(listingId);
      const sanitized = sanitizeSiteMetricsPhotos(photos, cachedUrls);
      const nextParsed: Record<string, unknown> = { ...row.parsed_json };
      if (sanitized.length) nextParsed.photos = sanitized;
      else delete nextParsed.photos;

      if (!dryRun) {
        await query(
          `update gm_listing_docs set parsed_json = $2::jsonb where id = $1`,
          [docId, JSON.stringify(nextParsed)],
        );
      }
      updated++;
    }

    if (updated > 0 && updated % 1000 === 0) {
      console.log(`[strip-inline-docs] ${dryRun ? '[dry-run] ' : ''}진행: scanned=${scanned}, updated=${updated}`);
    }
  }

  return { scanned, updated };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');

  const sizeBefore = await query<{ total: string }>(
    `select pg_size_pretty(pg_total_relation_size('public.gm_listing_docs')) as total`,
  );
  console.log(`[strip-inline-docs] 시작 (dryRun=${dryRun}) · gm_listing_docs 현재 크기=${sizeBefore[0]?.total}`);

  const rescued = await rescueUncachedActivePhotos(dryRun);
  console.log(`[strip-inline-docs] 1단계 미캐시 활성 매물 구출: listings=${rescued.listings}, photos=${rescued.cachedPhotos}`);

  const stripped = await stripInlinePhotosBatched(dryRun);
  console.log(`[strip-inline-docs] 2단계 인라인 본문 제거 완료: scanned=${stripped.scanned}, updated=${stripped.updated}`);

  if (!dryRun) {
    console.log('[strip-inline-docs] 이제 `VACUUM FULL ANALYZE public.gm_listing_docs;` 로 OS 디스크 공간을 회수하세요.');
  }
}

main()
  .catch((err) => {
    console.error('[strip-inline-docs] 오류:', err);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
