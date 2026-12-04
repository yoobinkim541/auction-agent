import { describe, expect, it } from 'vitest';
import {
  VworldStopError, ZONE_MAX_CONSECUTIVE_ERRORS, parseVworldLandUse, parseVworldParcel, runZoneLookup,
  type ZoneIo, type ZoneResult, type ZoneTarget,
} from './zones.ts';

const parcelOk = (pnu: string, level2 = '은평구') => ({ response: { status: 'OK', refined: { text: 'x', structure: { level2, level4LC: pnu } }, result: { crs: 'EPSG:4326', point: { x: '126.91', y: '37.61' } } } });
const use = (rows: [string, string, string][], totalCount?: string) => ({
  landUses: { field: rows.map(([code, name, at]) => ({ prposAreaDstrcCode: code, prposAreaDstrcCodeNm: name, cnflcAt: at, cnflcAtNm: '포함' })), totalCount: totalCount ?? String(rows.length), numOfRows: '100', pageNo: '1' },
});

describe('VWorld 주소 검색 응답', () => {
  it('물어본 지번의 필지면 ok, 다른 필지로 보정됐으면 mismatch, 없으면 not_found', () => {
    expect(parseVworldParcel(parcelOk('1138010400103000001'), '103000001')).toEqual({ status: 'ok', pnu: '1138010400103000001', lat: 37.61, lng: 126.91, district: '은평구' });
    expect(parseVworldParcel(parcelOk('1138010400103000001'), '103000000')).toEqual({ status: 'mismatch', pnu: '1138010400103000001', lat: 37.61, lng: 126.91, district: '은평구' });
    expect(parseVworldParcel({ response: { status: 'NOT_FOUND' } }, '103000000')).toEqual({ status: 'not_found' });
  });

  it('형식이 다르면 null, 인증키·한도 오류는 멈춤 오류', () => {
    expect(parseVworldParcel({ response: { status: 'OK' } }, '1')).toBeNull();
    expect(parseVworldParcel(parcelOk('113801040010300'), '103000000')).toBeNull();
    expect(parseVworldParcel('<html>', '1')).toBeNull();
    // 좌표가 비었거나 0,0 이면 받지 않는다(빈 문자열을 0 으로 읽지 않는다).
    const point = (x: unknown, y: unknown) => ({ response: { status: 'OK', refined: { structure: { level4LC: '1138010400103000001' } }, result: { point: { x, y } } } });
    expect(parseVworldParcel(point('', ''), '103000001')).toBeNull();
    expect(parseVworldParcel(point(null, null), '103000001')).toBeNull();
    expect(parseVworldParcel(point('0', '0'), '103000001')).toBeNull();
    expect(parseVworldParcel(point(126.91, '37.61'), '103000001')).toMatchObject({ status: 'ok', lat: 37.61, lng: 126.91, district: '' });
    expect(parseVworldParcel({ response: { status: 'ERROR', error: { code: 'INVALID_RANGE', text: 'x' } } }, '1')).toBeNull();
    expect(() => parseVworldParcel({ response: { status: 'ERROR', error: { level: '2', code: 'INVALID_KEY', text: '등록되지 않은 인증키입니다.' } } }, '1')).toThrow(VworldStopError);
    expect(() => parseVworldParcel({ response: { status: 'ERROR', error: { code: 'OVER_REQUEST_LIMIT' } } }, '1')).toThrow(VworldStopError);
  });
});

describe('VWorld 토지이용계획 응답', () => {
  it('정비사업 관련 지정만 고른다. 지정이 없으면 빈 배열(해당 없음)', () => {
    expect(parseVworldLandUse(use([['UQA122', '제2종일반주거지역', '1'], ['UDT100', '정비구역', '1'], ['UDT100', '정비구역', '1'], ['UDA100', '재정비촉진지구', '3']]))).toEqual({
      status: 'ok',
      zones: [
        { code: 'UDT100', name: '정비구역', kind: 'redevelopment', relation: 'inside' },
        { code: 'UDA100', name: '재정비촉진지구', kind: 'promotion', relation: 'adjacent' },
      ],
    });
    expect(parseVworldLandUse(use([['UQA122', '제2종일반주거지역', '1'], ['UII100', '도시교통정비지역', '1']]))).toEqual({ status: 'ok', zones: [] });
  });

  it('대장에 없는 필지는 no_data — 해당 없음으로 읽지 않는다', () => {
    expect(parseVworldLandUse({ response: { pageNo: '1', resultCode: '', totalCount: '0', numOfRows: '100', resultMsg: '' } })).toEqual({ status: 'no_data' });
    expect(parseVworldLandUse(use([]))).toEqual({ status: 'no_data' });
  });

  it('한 번에 다 오지 않았거나 형식이 다르면 null, 인증키 오류는 멈춤 오류', () => {
    expect(parseVworldLandUse(use([['UDT100', '정비구역', '1']], '150'))).toBeNull();
    expect(parseVworldLandUse({ landUses: {} })).toBeNull();
    expect(parseVworldLandUse({ response: { totalCount: '3' } })).toBeNull();
    // 오류 봉투에 totalCount 0 이 같이 와도, totalCount 가 빈 값이어도 no_data 로 저장하지 않는다.
    expect(parseVworldLandUse({ response: { totalCount: '0', resultCode: 'SYSTEM_ERROR', resultMsg: 'x' } })).toBeNull();
    expect(() => parseVworldLandUse({ response: { totalCount: '0', resultCode: 'INVALID_KEY', resultMsg: '등록되지 않은 인증키입니다.' } })).toThrow(VworldStopError);
    expect(parseVworldLandUse({ response: { totalCount: '' } })).toBeNull();
    expect(parseVworldLandUse({ response: { totalCount: null } })).toBeNull();
    expect(parseVworldLandUse({ response: {} })).toBeNull();
    expect(() => parseVworldLandUse({ response: { resultCode: 'INVALID_KEY' } })).toThrow(VworldStopError);
    expect(parseVworldLandUse(null)).toBeNull();
    expect(parseVworldLandUse({ landUses: { resultCode: 'INVALID_TYPE', resultMsg: 'pnu' } })).toBeNull();
    expect(() => parseVworldLandUse({ landUses: { resultCode: 'INVALID_KEY', resultMsg: '등록되지 않은 인증키입니다.' } })).toThrow(VworldStopError);
  });
});

describe('runZoneLookup', () => {
  const run = async (targets: ZoneTarget[], io: Partial<ZoneIo>, callLimit = 100) => {
    const saved: [number, ZoneResult][] = [];
    const calls: string[] = [];
    const summary = await runZoneLookup(targets, callLimit, {
      parcel: async (q) => { calls.push(`parcel ${q}`); return io.parcel ? io.parcel(q) : parcelOk('1138010400103000001'); },
      landUse: async (pnu) => { calls.push(`use ${pnu}`); return io.landUse ? io.landUse(pnu) : use([['UDT100', '정비구역', '1']]); },
      pause: async () => {},
    }, async (t, r) => { saved.push([t.listingId, r]); });
    return { saved, calls, summary };
  };
  const zone = [{ code: 'UDT100', name: '정비구역', kind: 'redevelopment', relation: 'inside' }];

  it('같은 지번은 한 번만 조회하고, 지번 없는 주소는 조회 없이 no_jibun 으로 남긴다', async () => {
    const { saved, calls, summary } = await run([
      { listingId: 1, address: '서울특별시 은평구 갈현동 300-1 가동 101호' },
      { listingId: 2, address: '서울특별시 은평구 갈현동 300-1 가동 102호' },
      { listingId: 3, address: '서울특별시 은평구 통일로 855' },
    ], {});
    expect(calls).toEqual(['parcel 서울특별시 은평구 갈현동 300-1', 'use 1138010400103000001']);
    expect(saved).toEqual([
      [1, { status: 'ok', jibun: '서울특별시 은평구 갈현동 300-1', pnu: '1138010400103000001', zones: zone }],
      [2, { status: 'ok', jibun: '서울특별시 은평구 갈현동 300-1', pnu: '1138010400103000001', zones: zone }],
      [3, { status: 'no_jibun', jibun: null, pnu: null, zones: [] }],
    ]);
    expect(summary).toEqual({ saved: 3, calls: 2, errors: 0, stopped: null });
  });

  it('다른 필지로 보정됐거나 없는 지번이면 토지이용계획을 부르지 않고 까닭만 남긴다', async () => {
    const { saved, calls } = await run([
      { listingId: 1, address: '서울특별시 은평구 갈현동 300' },
      { listingId: 2, address: '서울특별시 은평구 갈현동 9999' },
      { listingId: 3, address: '서울특별시 은평구 갈현동 300-1' },
    ], {
      parcel: async (q) => (q.endsWith('9999') ? { response: { status: 'NOT_FOUND' } } : parcelOk('1138010400103000001')),
      landUse: async () => ({ response: { totalCount: '0' } }),
    });
    expect(calls).toEqual(['parcel 서울특별시 은평구 갈현동 300', 'parcel 서울특별시 은평구 갈현동 9999', 'parcel 서울특별시 은평구 갈현동 300-1', 'use 1138010400103000001']);
    expect(saved.map(([id, r]) => [id, r.status, r.pnu])).toEqual([[1, 'mismatch', null], [2, 'not_found', null], [3, 'no_data', '1138010400103000001']]);
  });

  it('이름이 바뀐 자치구는 자치구를 빼고 다시 찾고, 결과가 새 자치구일 때만 받는다', async () => {
    const notFound = { response: { status: 'NOT_FOUND' } };
    const { saved, calls, summary } = await run([
      { listingId: 1, address: '인천광역시 서구 가좌동 144-28 가동 101호' },
      { listingId: 2, address: '인천광역시 중구 송림동 300-1' },
      { listingId: 3, address: '인천광역시 동구 송림동 9999' },
      { listingId: 4, address: '인천광역시 서구 검암동 300' },
    ], {
      parcel: async (q) => {
        if (q === '인천광역시 가좌동 144-28') return parcelOk('2827511000101440028', '서해구');
        if (q === '인천광역시 송림동 300-1') return parcelOk('2817710700103000001', '미추홀구');
        if (q === '인천광역시 검암동 300') return parcelOk('2827510100103000001', '서해구');
        return notFound;
      },
      landUse: async () => use([['UQA122', '제2종일반주거지역', '1']]),
    });
    expect(calls).toEqual([
      'parcel 인천광역시 서구 가좌동 144-28', 'parcel 인천광역시 가좌동 144-28', 'use 2827511000101440028',
      'parcel 인천광역시 중구 송림동 300-1', 'parcel 인천광역시 송림동 300-1',
      'parcel 인천광역시 동구 송림동 9999', 'parcel 인천광역시 송림동 9999',
      'parcel 인천광역시 서구 검암동 300', 'parcel 인천광역시 검암동 300',
    ]);
    expect(saved.map(([id, r]) => [id, r.status, r.jibun, r.pnu])).toEqual([
      [1, 'ok', '인천광역시 서구 가좌동 144-28', '2827511000101440028'],
      [2, 'not_found', '인천광역시 중구 송림동 300-1', null],
      [3, 'not_found', '인천광역시 동구 송림동 9999', null],
      [4, 'mismatch', '인천광역시 서구 검암동 300', null],
    ]);
    expect(summary.calls).toBe(9);
  });

  it('다시 찾을 호출이 상한을 넘으면 저장하지 않고 멈춘다', async () => {
    const { saved, summary } = await run([{ listingId: 1, address: '인천광역시 서구 가좌동 144-28' }], { parcel: async () => ({ response: { status: 'NOT_FOUND' } }) }, 2);
    expect(saved).toEqual([]);
    expect(summary).toEqual({ saved: 0, calls: 1, errors: 0, stopped: '호출 상한' });
  });

  it('일시 오류가 난 매물은 저장하지 않고 다음으로 넘어가며, 연속 오류가 상한에 닿으면 멈춘다', async () => {
    let n = 0;
    const one = await run([
      { listingId: 1, address: '서울특별시 은평구 갈현동 1' },
      { listingId: 2, address: '서울특별시 은평구 갈현동 300-1' },
    ], { parcel: async () => { n += 1; if (n === 1) throw new Error('timeout'); return parcelOk('1138010400103000001'); } });
    expect(one.saved.map(([id]) => id)).toEqual([2]);
    expect(one.summary).toEqual({ saved: 1, calls: 3, errors: 1, stopped: null });

    const many = await run(Array.from({ length: 30 }, (_, i) => ({ listingId: i, address: `서울특별시 은평구 갈현동 ${i + 1}` })), { parcel: async () => '<html>' });
    expect(many.saved).toEqual([]);
    expect(many.summary.errors).toBe(ZONE_MAX_CONSECUTIVE_ERRORS);
    expect(many.summary.calls).toBe(ZONE_MAX_CONSECUTIVE_ERRORS);
    expect(many.summary.stopped).toContain('연속 10건 오류');
  });

  it('인증키·한도 오류면 바로 멈추고, 호출 상한을 넘기지 않는다', async () => {
    const key = await run([
      { listingId: 1, address: '서울특별시 은평구 갈현동 1' },
      { listingId: 2, address: '서울특별시 은평구 갈현동 2' },
    ], { parcel: async () => ({ response: { status: 'ERROR', error: { code: 'INVALID_KEY', text: '등록되지 않은 인증키입니다.' } } }) });
    expect(key.saved).toEqual([]);
    expect(key.summary).toEqual({ saved: 0, calls: 1, errors: 0, stopped: 'VWorld INVALID_KEY: 등록되지 않은 인증키입니다.' });

    const capped = await run([
      { listingId: 1, address: '서울특별시 은평구 갈현동 300-1' },
      { listingId: 2, address: '서울특별시 은평구 갈현동 300-1 2층' },
      { listingId: 3, address: '서울특별시 은평구 갈현동 5' },
      { listingId: 4, address: '서울특별시 은평구 갈현동 6' },
    ], {}, 3);
    expect(capped.saved.map(([id]) => id)).toEqual([1, 2]);
    expect(capped.summary).toEqual({ saved: 2, calls: 2, errors: 0, stopped: '호출 상한' });
  });
});
