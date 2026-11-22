// 법원 상세는 사진을 접두사 없는 base64로 주기도 한다. 매직 바이트의 base64 표기로 형식을 판별한다.
const INLINE_PHOTO_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ['/9j/', 'image/jpeg'],
  ['R0lGOD', 'image/gif'],
  ['iVBORw0KGgo', 'image/png'],
  ['UklGR', 'image/webp'],
];
const BASE64_RE = /^[A-Za-z0-9+/=]+$/;

/** URL로 보이지 않는 긴 base64 덩어리인지 — 사이트 경로로 붙여 요청하면 매번 타임아웃까지 기다린다. */
export function isBase64Blob(raw: string, minLength = 80): boolean {
  const compact = raw.replace(/\s+/g, '');
  return compact.length >= minLength && BASE64_RE.test(compact);
}

/** 알려진 이미지 형식의 base64면 data URL로, 아니면 null. */
export function inlinePhotoDataUrl(raw: string, minLength = 80): string | null {
  const compact = raw.replace(/\s+/g, '');
  if (!isBase64Blob(compact, minLength)) return null;
  const match = INLINE_PHOTO_PREFIXES.find(([prefix]) => compact.startsWith(prefix));
  return match ? `data:${match[1]};base64,${compact}` : null;
}

const HOST_PREFIXED_BLOB_RE = /^https?:\/\/[^/]+\/([A-Za-z0-9+/=]{16,})$/;

/**
 * 과거 크롤이 base64 사진을 사이트 경로로 붙여 저장한 주소(https://host/R0lGOD...)를 복구한다.
 * 알려진 형식이면 data URL, 형식을 모르는 base64 덩어리면 null(요청하지 않음), 그 외 주소는 그대로.
 */
export function repairStoredPhotoSource(sourceUrl: string): string | null {
  const blob = sourceUrl.match(HOST_PREFIXED_BLOB_RE)?.[1];
  if (!blob) return sourceUrl;
  const dataUrl = inlinePhotoDataUrl(blob, 16);
  if (dataUrl) return dataUrl;
  return isBase64Blob(blob) ? null : sourceUrl;
}

/** DB(gm_listing_docs)에 들어가면 안 되는 인라인 이미지 본문(data URL·생 base64·호스트 접두 깨진 base64)인지 판정한다. */
export function isInlinePhotoBlob(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (/^data:/i.test(trimmed)) return true;
  if (isBase64Blob(trimmed)) return true;
  const repaired = repairStoredPhotoSource(trimmed);
  return repaired === null || /^data:/i.test(repaired);
}

/**
 * site_metrics.photos를 DB 저장용 경량 URL 배열로 정규화한다.
 * 인라인 base64/data URL 본문은 모두 제거하고, 로컬 캐시 public URL(/api/listings/...)과
 * 일반 외부 URL(http/https)만 중복 없이 보존한다.
 */
export function sanitizeSiteMetricsPhotos(rawPhotos: unknown, cachedPublicUrls: readonly string[] = []): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const pushUrl = (value: unknown) => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed) || isInlinePhotoBlob(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  for (const url of cachedPublicUrls) pushUrl(url);
  if (Array.isArray(rawPhotos)) {
    for (const item of rawPhotos) pushUrl(item);
  }
  return out;
}

/**
 * gm_listing_docs 저장 전 site_metrics 문서에서 인라인 사진 본문(data:image/... 등)을 제거한 사본을 돌려준다.
 * 원본 객체는 변경하지 않으며, 다른 docType은 그대로 통과시킨다.
 */
export function sanitizeListingDocForStorage<T extends { docType: string; parsedJson?: unknown }>(
  doc: T,
  cachedPublicUrls: readonly string[] = [],
): T {
  if (doc.docType !== 'site_metrics') return doc;
  const parsed = doc.parsedJson;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return doc;
  const record = parsed as Record<string, unknown>;
  const hasPhotosField = Object.prototype.hasOwnProperty.call(record, 'photos');
  if (!hasPhotosField && !cachedPublicUrls.length) return doc;
  const sanitized = sanitizeSiteMetricsPhotos(record.photos, cachedPublicUrls);
  const nextParsed: Record<string, unknown> = { ...record };
  if (sanitized.length) nextParsed.photos = sanitized;
  else delete nextParsed.photos;
  return { ...doc, parsedJson: nextParsed };
}
