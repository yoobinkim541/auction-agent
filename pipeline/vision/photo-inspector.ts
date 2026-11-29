/**
 * 현장 사진 VLM 컨디션·하자 판독 모듈.
 *
 * 대상: 정밀 추천/조건부/관심(★) 매물 중 로컬 캐시 사진(gm_listing_photos.cache_path)이 존재하는 물건.
 * 제공자 우선순위:
 *  1) OLLAMA_VISION_MODEL 설정 시 로컬 Ollama Vision API (/api/chat images base64 — 과금 0)
 *  2) ANTHROPIC_API_KEY 설정 시 Anthropic Messages API Vision (base64 image block)
 *
 * 판독 항목: 외관 노후도(1~5), 컨디션 할인율(0~25%), 수리등급(light/standard/full),
 * 시각적 하자/위험 플래그(유치권·공사중 현수막, 외벽 균열/누수, 반지하 침수우려, 급경사·협소도로, 폐기물/방치 등).
 */
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import type { PhotoInspection } from '../../shared/types.ts';

const MAX_PHOTOS = 4;

export const PHOTO_INSPECT_PROMPT = [
  '당신은 대한민국 부동산 경매 임장·건물 컨디션 분석가입니다.',
  '제공된 경매 매물 현장 사진(최대 4장)을 보고 객관적으로 관찰되는 물리적 상태와 하자·위험 징후만 평가하세요.',
  '확인할 항목: (1) 외관 노후도(1=신축급 ~ 5=심각한 노후) (2) 시세 대비 컨디션 할인율(0.00~0.25) (3) 예상 수리등급(light|standard|full) (4) 시각적 위험 플래그(유치권/공사중 현수막, 균열·누수·결로, 반지하·지층 채광불량, 급경사·협소 진입로, 방치·폐기물, 무단증축 의심 등).',
  '사진에서 보이지 않는 내부 상태는 추측하지 말고, 확인 불가 시 보수적으로 standard·할인율 0.05 이하로 기재하세요.',
  '',
  '아래 JSON 객체 하나만 출력하세요(마크다운·코드펜스·설명 금지):',
  '{"exteriorAgeScore":3,"conditionDiscountPct":0.05,"estimatedRepairTier":"standard","visualRedFlags":["관찰된 항목만"],"summary":"한국어 1~2문장 관찰 요약"}',
].join('\n');

const VALID_TIERS = new Set<PhotoInspection['estimatedRepairTier']>(['light', 'standard', 'full']);

/** VLM 응답 텍스트 → 안전한 PhotoInspection 정규화(순수). */
export function parsePhotoInspection(
  rawText: string,
  photoCount: number,
  modelVersion: string,
  nowIso = new Date().toISOString(),
): PhotoInspection {
  let cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const s = cleaned.indexOf('{');
  const e = cleaned.lastIndexOf('}');
  if (s >= 0 && e > s) cleaned = cleaned.slice(s, e + 1);
  let obj: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object') obj = parsed as Record<string, unknown>;
  } catch {
    obj = {};
  }

  const rawAge = Number(obj.exteriorAgeScore);
  const exteriorAgeScore = Number.isFinite(rawAge) ? Math.max(1, Math.min(5, Math.round(rawAge))) : 3;
  const rawDisc = Number(obj.conditionDiscountPct);
  const conditionDiscountPct = Number.isFinite(rawDisc)
    ? Math.round(Math.max(0, Math.min(0.25, rawDisc)) * 1000) / 1000
    : 0;
  const rawTier = String(obj.estimatedRepairTier ?? '').trim() as PhotoInspection['estimatedRepairTier'];
  const estimatedRepairTier: PhotoInspection['estimatedRepairTier'] = VALID_TIERS.has(rawTier)
    ? rawTier
    : exteriorAgeScore >= 4 ? 'full' : exteriorAgeScore <= 2 ? 'light' : 'standard';
  const visualRedFlags = Array.isArray(obj.visualRedFlags)
    ? [...new Set(obj.visualRedFlags.map((x) => String(x ?? '').trim()).filter(Boolean))].slice(0, 8)
    : [];
  const summary = typeof obj.summary === 'string' && obj.summary.trim()
    ? obj.summary.trim().slice(0, 500)
    : `현장 사진 ${photoCount}장 기준 노후도 ${exteriorAgeScore}/5, 예상 수리등급 ${estimatedRepairTier}.`;

  return {
    exteriorAgeScore,
    conditionDiscountPct,
    estimatedRepairTier,
    visualRedFlags,
    summary,
    modelVersion,
    inspectedAt: nowIso,
    photoCount,
  };
}

function mediaTypeFor(filePath: string): 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

async function loadImagesBase64(paths: readonly string[]): Promise<{ path: string; base64: string; mediaType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' }[]> {
  const out: { path: string; base64: string; mediaType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' }[] = [];
  for (const p of paths.slice(0, MAX_PHOTOS)) {
    try {
      const buf = await readFile(p);
      if (buf.length > 0 && buf.length <= 5 * 1024 * 1024) {
        out.push({ path: p, base64: buf.toString('base64'), mediaType: mediaTypeFor(p) });
      }
    } catch { /* 누락 파일 건너뜀 */ }
  }
  return out;
}

/** 로컬 캐시 이미지 파일들을 VLM으로 판독한다. 가용 VLM 설정이 없으면 null 반환. */
export async function inspectListingPhotos(
  photoPaths: readonly string[],
  contextHint?: string,
): Promise<PhotoInspection | null> {
  const imgs = await loadImagesBase64(photoPaths);
  if (imgs.length === 0) return null;
  const prompt = contextHint ? `${PHOTO_INSPECT_PROMPT}\n\n[매물 참고] ${contextHint}` : PHOTO_INSPECT_PROMPT;

  // 1) 로컬 Ollama Vision 모델 우선(비용 0)
  const ollamaModel = process.env.OLLAMA_VISION_MODEL?.trim();
  if (ollamaModel) {
    const base = (process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434').replace(/\/$/, '');
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({
        model: ollamaModel,
        stream: false,
        keep_alive: 0,
        messages: [{ role: 'user', content: prompt, images: imgs.map((i) => i.base64) }],
      }),
    });
    if (!res.ok) throw new Error(`Ollama Vision HTTP ${res.status}`);
    const json = (await res.json()) as { message?: { content?: string } };
    return parsePhotoInspection(json.message?.content ?? '', imgs.length, `ollama:${ollamaModel}`);
  }

  // 2) Anthropic Vision API 폴백
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (apiKey) {
    const model = process.env.PHOTO_VISION_MODEL?.trim() || 'claude-sonnet-4-6';
    const client = new Anthropic({ apiKey });
    const content: Anthropic.MessageParam['content'] = [
      ...imgs.map((img) => ({
        type: 'image' as const,
        source: { type: 'base64' as const, media_type: img.mediaType, data: img.base64 },
      })),
      { type: 'text' as const, text: prompt },
    ];
    const resp = await client.messages.create({
      model,
      max_tokens: 700,
      messages: [{ role: 'user', content }],
    });
    const text = resp.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    return parsePhotoInspection(text, imgs.length, model);
  }

  return null;
}
