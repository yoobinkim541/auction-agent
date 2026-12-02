import { describe, expect, it } from 'vitest';
import {
  fetchOnbidPage, monthWindows, normalizeOnbidItem, normalizeOnbidResult, OnbidApiError,
  onbidPropertyType, parseOnbidAmount, parseOnbidDateTime, type OnbidRawItem, type OnbidRawResult,
} from './onbid.ts';

// 2026-11 실제 응답(서울 압류재산 임야)에서 쓰는 칸만 옮겼다.
const ITEM: OnbidRawItem = {
  onbidCltrno: 1980278, cltrMngNo: '2026-02174-001', pbctCdtnNo: 6297800, onbidPbancNo: 915779, pbctNo: 10123853,
  pbctNsq: '012', prptDivCd: '0007', prptDivNm: '압류재산', cltrUsgMclsCtgrNm: '토지', cltrUsgSclsCtgrNm: '임야',
  onbidCltrNm: '서울특별시 관악구 신림동 산181-11  ', usbdNft: 0, pvctTrgtYn: 'N', batcBidYn: null,
  cltrBidBgngDt: '202705101400', cltrBidEndDt: '202705121700', apslEvlAmt: 495849000, lowstBidPrcIndctCont: '49585000',
  lctnSdnm: '서울특별시', lctnSggnm: '관악구', lctnEmdNm: '신림동', rqstOrgNm: null, orgNm: '한국자산관리공사',
  evcRsbyTrgtCont: '매수인', landSqms: 839, bldSqms: 0, alcYn: 'N', pbctStatNm: '입찰준비중',
};

const RESULT: OnbidRawResult = {
  cltrMngNo: '2026-11297-001', pbctCdtnNo: 6161844, prptDivNm: '압류재산', cltrUsgMclsCtgrNm: '주거용건물',
  cltrUsgSclsCtgrNm: '아파트', onbidCltrNm: '서울특별시 관악구 신림동 1735 제205동 제20층 제2004호',
  apslEvlAmt: 900000000, lowstBidPrcIndctCont: '720000000', cltrOpbdDt: '202611301400', pbctStatNm: '낙찰',
  scfbAmt: 801000000, vldBddrNope: 3,
};

describe('onbid normalize', () => {
  it('maps a live item to the stored shape', () => {
    const row = normalizeOnbidItem(ITEM, '서울특별시');
    expect(row).toMatchObject({
      name: '서울특별시 관악구 신림동 산181-11', propertyType: 'land', appraisalValue: 495849000, minBidPrice: 49585000,
      bidBeginAt: '2027-05-10T14:00:00+09:00', bidEndAt: '2027-05-12T17:00:00+09:00', buildingM2: null, landM2: 839,
      orgName: '한국자산관리공사', privateContract: false, shareSale: false, bundleSale: false, evictionBy: '매수인',
    });
  });

  it('drops placeholder dates and non-numeric prices', () => {
    const row = normalizeOnbidItem({ ...ITEM, cltrBidBgngDt: '299901010000', lowstBidPrcIndctCont: '비공개', apslEvlAmt: null }, '서울특별시');
    expect(row.bidBeginAt).toBeNull();
    expect(row.minBidPrice).toBeNull();
    expect(row.appraisalValue).toBeNull();
  });

  it('keeps winning bid only when sold and skips rows without an opening time', () => {
    expect(normalizeOnbidResult(RESULT, '서울특별시')).toMatchObject({
      sido: '서울특별시', propertyType: 'apartment', winningBid: 801000000, validBidders: 3, openedAt: '2026-11-30T14:00:00+09:00',
    });
    expect(normalizeOnbidResult({ ...RESULT, pbctStatNm: '유찰', scfbAmt: null }, '서울특별시')?.winningBid).toBeNull();
    expect(normalizeOnbidResult({ ...RESULT, cltrOpbdDt: null }, '서울특별시')).toBeNull();
  });

  it('maps usage categories to property types', () => {
    expect(onbidPropertyType('주거용건물', '도시형생활주택')).toBe('villa');
    expect(onbidPropertyType('용도복합용건물', '오피스텔')).toBe('officetel');
    expect(onbidPropertyType('주거용건물', '다가구주택')).toBe('house');
    expect(onbidPropertyType('상가용및업무용건물', '근린생활시설')).toBe('commercial');
    expect(onbidPropertyType('주거용건물', '기타주거용건물')).toBe('other');
    expect(onbidPropertyType(null, null)).toBe('other');
  });

  it('parses dates and amounts strictly', () => {
    expect(parseOnbidDateTime('20261301')).toBeNull();
    expect(parseOnbidAmount(0)).toBeNull();
    expect(parseOnbidAmount(' 1200 ')).toBe(1200);
  });
});

describe('monthWindows', () => {
  it('splits a range at month ends, across a year boundary', () => {
    expect(monthWindows('20261115', '20270203')).toEqual([
      ['20261115', '20261130'], ['20261201', '20261231'], ['20270101', '20270131'], ['20270201', '20270203'],
    ]);
    expect(monthWindows('20260701', '20260701')).toEqual([['20260701', '20260701']]);
  });
});

describe('fetchOnbidPage', () => {
  const respond = (body: unknown): typeof fetch => async () => new Response(JSON.stringify(body), { status: 200 });

  it('wraps a single item object and reads totalCount', async () => {
    const page = await fetchOnbidPage<{ a: number }>('https://x', 'k+/=', {}, respond({
      header: { resultCode: '00', resultMsg: 'NORMAL_CODE' }, body: { items: { item: { a: 1 } }, totalCount: 1 },
    }));
    expect(page).toEqual({ items: [{ a: 1 }], totalCount: 1 });
  });

  it('treats an empty items string as no rows', async () => {
    const page = await fetchOnbidPage('https://x', 'k', {}, respond({
      header: { resultCode: '00', resultMsg: 'NORMAL_CODE' }, body: { items: '', totalCount: 0 },
    }));
    expect(page).toEqual({ items: [], totalCount: 0 });
  });

  it('throws the API error code from the result envelope', async () => {
    await expect(fetchOnbidPage('https://x', 'k', {}, respond({
      result: { resultCode: '11', resultMsg: 'NO_MANDATORY_REQUEST_PARAMETERS_ERROR' },
    }))).rejects.toThrow(OnbidApiError);
  });
});
