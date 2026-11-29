import { describe, it, expect } from 'vitest';
import { parsePhotoInspection } from './photo-inspector.ts';

describe('parsePhotoInspection', () => {
  it('정상 VLM JSON 응답을 범위 내로 정규화한다', () => {
    const raw = '```json\n{"exteriorAgeScore":4,"conditionDiscountPct":0.12,"estimatedRepairTier":"full","visualRedFlags":["외벽 균열","반지하 채광 불량","외벽 균열"],"summary":"외벽 노후 및 반지하 습기 흔적 확인"}\n```';
    const r = parsePhotoInspection(raw, 3, 'ollama:qwen2.5vl', '2026-11-29T00:00:00Z');
    expect(r.exteriorAgeScore).toBe(4);
    expect(r.conditionDiscountPct).toBe(0.12);
    expect(r.estimatedRepairTier).toBe('full');
    expect(r.visualRedFlags).toEqual(['외벽 균열', '반지하 채광 불량']);
    expect(r.photoCount).toBe(3);
  });

  it('범위 밖 값과 비정상 JSON을 안전하게 클램핑·폴백한다', () => {
    const clamped = parsePhotoInspection('{"exteriorAgeScore":99,"conditionDiscountPct":0.9,"estimatedRepairTier":"invalid"}', 2, 'test');
    expect(clamped.exteriorAgeScore).toBe(5);
    expect(clamped.conditionDiscountPct).toBe(0.25);
    expect(clamped.estimatedRepairTier).toBe('full');

    const fallback = parsePhotoInspection('판독 실패 텍스트', 1, 'test');
    expect(fallback.exteriorAgeScore).toBe(3);
    expect(fallback.estimatedRepairTier).toBe('standard');
  });
});
