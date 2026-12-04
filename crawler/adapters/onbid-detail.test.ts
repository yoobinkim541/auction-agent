import { describe, expect, it } from 'vitest';
import { OnbidApiError } from './onbid.ts';
import {
  cleanText, fetchOnbidBidInfo, fetchOnbidDetail, isOnbidKeyNotRegistered, isOnbidStopError, maskName,
  normalizeOnbidBidInfo, normalizeOnbidDetail, onbidDate, onbidMinute, onbidUrl,
} from './onbid-detail.ts';

// 공공데이터포털 명세(15157247·15157251)의 칸 이름·형식대로 만든 표본. 압류재산 아파트 1건.
const SEIZED = {
  cltrMngNo: '2026-08141-001', pbctCdtnNo: 6240724, prptDivCd: '0007', prptDivNm: '압류재산',
  zadrNm: '서울특별시 구로구 고척동 253-5  고척아파트 제1동 제3층 제301호', cltrRadr: '서울특별시 구로구 경인로 1 ', ltnoPnu: '1153010600102530005',
  sqmsList: [{ clandCont: '대', sqmsCont: '32.1', pursAlcCont: '', dtlCltrNm: null }, { clandCont: '건물', sqmsCont: '59.8', pursAlcCont: '', dtlCltrNm: '아파트' }],
  apslEvlClgList: { apslEvlOrgNm: '(주)가나감정평가법인', apslApprNm: '김평가', apslEvlYmd: '20260811', apslEvlAmt: 512000000, urlAdr: 'https://www.onbid.co.kr/op/file/apsl.pdf' },
  leasInfList: [
    { irstDivNm: '임차인', cltrInprNm: '홍길동', bidGrteeAmt: 150000000, mthrAmt: 0, convGrteeAmt: 150000000, cfmtnYmd: '20240302', mvinYmd: '20240301' },
    { irstDivNm: '임차인', cltrInprNm: '주식회사 다라', bidGrteeAmt: 30000000, mthrAmt: 1200000.0, convGrteeAmt: 150000000, cfmtnYmd: '', mvinYmd: '20250230' },
  ],
  rgstPrmrInfList: [
    { inprStngAmt: 360000000, irstDivNm: '근저당권', cltrInprNm: '국민은행', rgstYmd: '20210505' },
    { inprStngAmt: 0, irstDivNm: '압류', cltrInprNm: '구로세무서', rgstYmd: '20250110' },
    { inprStngAmt: 50000000, irstDivNm: '가압류', cltrInprNm: '이몽룡', rgstYmd: '20250301' },
  ],
  dtbtRqrMtrsList: [{
    rgtRelCdNm: '근저당권', acpmPrptBondDclFlnm: '국민은행', stngYmd: '20210505', bondDclrStngAmt: 360000000, dtbtRqrYn: 'Y',
    dtbtRqrYmd: '20260901', dtbtRqrAmt: 301234567, ersrPsblYn: 'Y', etcCont: ' ',
  }],
  ocpyRelList: [{
    ocpyRelCdNm: '임차인', acpmPrptOcpyIrpsFlnm: '홍길동', ctrtYmd: '20240220', mvinYmd: '20240301', cfmtnYmd: '20240302',
    acpmGrteeAmt: 150000000, rntAmt: 0, lsdPartCont: '전부',
  }],
  papsInf: [{
    dlgtOrgNm: '구로세무서', mngNo: '2026-08141-001', pbancYmd: '20261015', dtbtRqrEdtmYmd: '20261130',
    ersrExclRgtCont: '해당없음', sttyEbrVldCont: '', pytnMtrsCont: '대항력 있는 임차인의 보증금은\r\n매수인이 인수할 수 있음', prcvYmd: '20260820', etcSmryCont: '본건 공부상 아파트',
  }],
  locVntyPscdCont: '고척역 남서측 인근', utlzPscdCont: '아파트로 이용 중', icdlCdtnCont: '', cltrEtcCont: null,
  dsplVldCont: '없음', purrQlfcCont: '', pytnMtrsCont: `${'가'.repeat(4100)}`, evcRsbyTrgtCont: '매수인', dtbtRqrEdtmCont: '2026-11-30',
  cptnMthodNm: '일반경쟁', bidMthodNm: '최고가방식', bidDivNm: '인터넷',
  crtnLstClgList: '',
  potoUrlList: [
    { urlAdr: 'https://www.onbid.co.kr/op/photo/1.jpg' }, { urlAdr: 'http://www.onbid.co.kr/op/photo/2.jpg' },
    { urlAdr: 'https://evil.example/onbid.co.kr/3.jpg' }, { urlAdr: 'https://img.onbid.co.kr/4.jpg' }, { urlAdr: '' },
  ],
  mdfcnDt: '20261202153012',
};

describe('onbid-detail — 낱값', () => {
  it('글은 공백을 정리하고 줄바꿈을 살리며 비면 null, 4,000자에서 자른다', () => {
    expect(cleanText('  가  나\r\n\r\n\r\n\r\n다 \t ')).toBe('가 나\n\n다');
    expect(cleanText('   ')).toBeNull();
    expect(cleanText(null)).toBeNull();
    expect(cleanText(12)).toBe('12');
    expect(cleanText('가'.repeat(4001))).toBe(`${'가'.repeat(4000)}…`);
  });

  it('날짜·일시는 형식이 맞고 달력에 있을 때만', () => {
    expect(onbidDate('20260302')).toBe('2026-03-02');
    expect(onbidDate(20260302)).toBe('2026-03-02');
    expect(onbidDate('20250230')).toBeNull();
    expect(onbidDate('2026-03-02')).toBeNull();
    expect(onbidDate('')).toBeNull();
    expect(onbidMinute('202612081000')).toBe('2026-12-08 10:00');
    expect(onbidMinute('20261202153012')).toBe('2026-12-02 15:30');
    expect(onbidMinute('299912312359')).toBeNull();
    expect(onbidMinute('2026-12-08')).toBeNull();
    expect(onbidMinute('202502301000')).toBeNull();
    expect(onbidMinute('202612082460')).toBeNull();
    expect(onbidMinute('20261208100099')).toBeNull();
  });

  it('사람 이름은 첫 글자만 남기고 법인·기관은 그대로 둔다', () => {
    expect(maskName('홍길동')).toBe('홍○○');
    expect(maskName('John Smith')).toBe('J○○');
    expect(maskName('국민은행')).toBe('국민은행');
    expect(maskName('주식회사 다라')).toBe('주식회사 다라');
    expect(maskName('구로세무서')).toBe('구로세무서');
    expect(maskName('서울특별시 구로구')).toBe('서울특별시 구로구');
    expect(maskName('○○아파트 관리단')).toBe('○○아파트 관리단');
    expect(maskName('  ')).toBeNull();
  });

  it('주소는 https 온비드 호스트만', () => {
    expect(onbidUrl('https://www.onbid.co.kr/a.jpg')).toBe('https://www.onbid.co.kr/a.jpg');
    expect(onbidUrl('https://onbid.co.kr/a.jpg')).toBe('https://onbid.co.kr/a.jpg');
    expect(onbidUrl('http://www.onbid.co.kr/a.jpg')).toBeNull();
    expect(onbidUrl('https://onbid.co.kr.evil.example/a.jpg')).toBeNull();
    expect(onbidUrl('https://evilonbid.co.kr/a.jpg')).toBeNull();
    expect(onbidUrl('javascript:alert(1)')).toBeNull();
    expect(onbidUrl(null)).toBeNull();
  });
});

describe('onbid-detail — 상세 정규화', () => {
  it('압류재산: 권리 기초 목록을 읽고 사람 이름을 가린다', () => {
    const d = normalizeOnbidDetail(SEIZED)!;
    expect(d.jibunAddress).toBe('서울특별시 구로구 고척동 253-5 고척아파트 제1동 제3층 제301호');
    expect(d.roadAddress).toBe('서울특별시 구로구 경인로 1');
    expect(d.pnu).toBe('1153010600102530005');
    expect(d.areas).toEqual([
      { category: '대', area: '32.1', share: null, note: null },
      { category: '건물', area: '59.8', share: null, note: '아파트' },
    ]);
    // 한 건이면 객체 하나로 온다.
    expect(d.appraisals).toEqual([
      { org: '(주)가나감정평가법인', appraiser: '김○○', date: '2026-08-11', amount: 512000000, url: 'https://www.onbid.co.kr/op/file/apsl.pdf' },
    ]);
    expect(d.leases).toEqual([
      { kind: '임차인', name: '홍○○', deposit: 150000000, monthlyRent: null, convertedDeposit: 150000000, fixedDate: '2024-03-02', moveInDate: '2024-03-01' },
      { kind: '임차인', name: '주식회사 다라', deposit: 30000000, monthlyRent: 1200000, convertedDeposit: 150000000, fixedDate: null, moveInDate: null },
    ]);
    expect(d.registry).toEqual([
      { kind: '근저당권', holder: '국민은행', date: '2021-05-05', amount: 360000000 },
      { kind: '압류', holder: '구로세무서', date: '2025-01-10', amount: null },
      { kind: '가압류', holder: '이○○', date: '2025-03-01', amount: 50000000 },
    ]);
    expect(d.claims).toEqual([{
      kind: '근저당권', holder: '국민은행', setDate: '2021-05-05', setAmount: 360000000, requested: true,
      requestDate: '2026-09-01', requestAmount: 301234567, erasable: 'Y', note: null,
    }]);
    expect(d.occupants).toEqual([{
      relation: '임차인', name: '홍○○', contractDate: '2024-02-20', moveInDate: '2024-03-01', fixedDate: '2024-03-02',
      deposit: 150000000, rent: null, part: '전부',
    }]);
    expect(d.statements).toEqual([{
      agency: '구로세무서', announcedOn: '2026-10-15', claimDeadline: '2026-11-30', keptRights: '해당없음', statutorySuperficies: null,
      cautions: '대항력 있는 임차인의 보증금은\n매수인이 인수할 수 있음', surveyedOn: '2026-08-20', summary: '본건 공부상 아파트',
    }]);
    expect(d).toMatchObject({
      location: '고척역 남서측 인근', usage: '아파트로 이용 중', extraTerms: null, etc: null, survivingRights: '없음', buyerQualification: null,
      evictionBy: '매수인', claimDeadlineText: '2026-11-30', competition: '일반경쟁', bidMethod: '최고가방식', bidChannel: '인터넷',
      corrections: [], modifiedAt: '2026-12-02 15:30',
    });
    expect(d.cautions).toHaveLength(4001);
    expect(d.photos).toEqual(['https://www.onbid.co.kr/op/photo/1.jpg', 'https://img.onbid.co.kr/4.jpg']);
    // 저장하는 모양 어디에도 가리지 않은 사람 이름이 남지 않는다.
    expect(JSON.stringify(d)).not.toMatch(/홍길동|이몽룡|김평가/);
  });

  it('신탁 물건: 목록 칸이 없거나 null·빈 문자열이어도 빈 목록', () => {
    const d = normalizeOnbidDetail({
      cltrMngNo: '2026-1100-012345', pbctCdtnNo: '7001234', zadrNm: '경기도 파주시 야당동 1', ltnoPnu: '',
      sqmsList: null, leasInfList: '', potoUrlList: { urlAdr: 'https://www.onbid.co.kr/p.jpg' },
      crtnLstClgList: [{ crtnYmd: '20261120', crtnItemCont: '최저입찰가', bfmdfLstCont: '100', afmdfLstCont: '90' }],
    })!;
    expect(d).toMatchObject({
      pnu: null, areas: [], appraisals: [], leases: [], registry: [], claims: [], occupants: [], statements: [],
      photos: ['https://www.onbid.co.kr/p.jpg'], modifiedAt: null,
      corrections: [{ date: '2026-11-20', item: '최저입찰가', before: '100', after: '90' }],
    });
  });

  it('목록을 { item: … } 로 싸서 줘도 푼다', () => {
    const d = normalizeOnbidDetail({
      cltrMngNo: 'a', pbctCdtnNo: 1,
      leasInfList: { item: [{ irstDivNm: '임차인', cltrInprNm: '홍길동' }] },
      rgstPrmrInfList: { item: { irstDivNm: '근저당권', cltrInprNm: '국민은행' } },
      ocpyRelList: { item: '' },
    })!;
    expect(d.leases).toHaveLength(1);
    expect(d.leases[0]).toMatchObject({ kind: '임차인', name: '홍○○' });
    expect(d.registry).toEqual([{ kind: '근저당권', holder: '국민은행', date: null, amount: null }]);
    expect(d.occupants).toEqual([]);
  });

  it('빈 객체로 온 목록·원소는 0건으로 읽는다(빈 1건을 만들지 않는다)', () => {
    const d = normalizeOnbidDetail({
      cltrMngNo: 'a', pbctCdtnNo: 1, leasInfList: {}, rgstPrmrInfList: { item: {} }, papsInf: [{}],
      ocpyRelList: [{}, { ocpyRelCdNm: '임차인' }], dtbtRqrMtrsList: { item: [] },
    })!;
    expect(d).toMatchObject({ leases: [], registry: [], statements: [], claims: [] });
    expect(d.occupants).toHaveLength(1);
    expect(normalizeOnbidBidInfo({ cltrMngNo: 'a', pbctCdtnNo: 1, prcnBidClgList: {}, cseqBidInfClgList: { item: {} } })).toMatchObject({ previous: [], rounds: [] });
  });

  it('칸 이름이 명세와 통째로 다르면 빈 값으로 저장하지 않고 null', () => {
    // 목록 원소에 아는 칸이 하나도 없음
    expect(normalizeOnbidDetail({ cltrMngNo: 'a', pbctCdtnNo: 1, zadrNm: '서울', leasInfList: [{ lesseeName: '홍길동', deposit: 1 }] })).toBeNull();
    expect(normalizeOnbidDetail({ cltrMngNo: 'a', pbctCdtnNo: 1, zadrNm: '서울', leasInfList: { item: { lesseeName: '홍길동' } } })).toBeNull();
    // 물건 칸에 아는 칸이 하나도 없음
    expect(normalizeOnbidDetail({ cltrMngNo: 'a', pbctCdtnNo: 1, address: '서울', leases: [] })).toBeNull();
    expect(normalizeOnbidBidInfo({ cltrMngNo: 'a', pbctCdtnNo: 1, deposit: '10%' })).toBeNull();
    expect(normalizeOnbidBidInfo({ cltrMngNo: 'a', pbctCdtnNo: 1, onbidPbancNm: '공고', prcnBidClgList: [{ round: 1 }] })).toBeNull();
    // 아는 칸이 하나라도 있는 원소는 받는다
    expect(normalizeOnbidDetail({ cltrMngNo: 'a', pbctCdtnNo: 1, leasInfList: [{ irstDivNm: '임차인', extra: 1 }] })?.leases).toHaveLength(1);
  });

  it('사진은 중복을 빼고 12장까지만', () => {
    const twice = [{ urlAdr: 'https://www.onbid.co.kr/a.jpg' }, { urlAdr: 'https://www.onbid.co.kr/a.jpg' }, { urlAdr: 'https://www.onbid.co.kr/b.jpg' }];
    expect(normalizeOnbidDetail({ cltrMngNo: 'a', pbctCdtnNo: 1, potoUrlList: twice })?.photos).toEqual(['https://www.onbid.co.kr/a.jpg', 'https://www.onbid.co.kr/b.jpg']);
    const photos = Array.from({ length: 20 }, (_, i) => ({ urlAdr: `https://www.onbid.co.kr/${i}.jpg` }));
    expect(normalizeOnbidDetail({ cltrMngNo: 'a', pbctCdtnNo: 1, potoUrlList: photos })?.photos).toHaveLength(12);
  });

  it('필수 칸이 없거나 목록 칸의 모양이 다르면 null', () => {
    expect(normalizeOnbidDetail({ pbctCdtnNo: 1 })).toBeNull();
    expect(normalizeOnbidDetail({ cltrMngNo: '', pbctCdtnNo: 1 })).toBeNull();
    expect(normalizeOnbidDetail({ cltrMngNo: 'a', pbctCdtnNo: 'x' })).toBeNull();
    expect(normalizeOnbidDetail({ cltrMngNo: 'a', pbctCdtnNo: 1, leasInfList: ['글'] })).toBeNull();
    expect(normalizeOnbidDetail({ cltrMngNo: 'a', pbctCdtnNo: 1, zadrNm: { a: 1 } })).toBeNull();
    expect(normalizeOnbidDetail(null)).toBeNull();
    expect(normalizeOnbidDetail('<html>')).toBeNull();
  });
});

const BID = {
  cltrMngNo: '2026-08141-001', pbctCdtnNo: 6240724, onbidPbancNm: '2026년 제49회 압류재산 공매공고',
  pbctTdpsCont: '최저입찰가의 10%', pcmtPayMtdCont: '일시납', pcmtPayTermCont: '매각결정일로부터 30일 이내',
  collbBidPsblYn: 'Y', subtBidPsblYn: 'N', eltrGrprUseYn: 'Y', nrnkAplyPsblYn: '', twtmGthrBidPsblYn: 'N',
  bidVldCrtrCont: '1인 이상 유효한 입찰', qlfcLmtCdtnCont: '', rgnLmtCdtnCont: null, etcLmtCdtnCont: ' ',
  prcnNsqBidRsltNm: '유찰',
  prcnBidClgList: [
    { pbctNsq: '047', cltrOpbdDt: '202611261100', pbctStatNm: '유찰', lowstBidPrcIndctCont: '512000000', scfbAmt: 0, apslPrcCtrsLowstBidRto: 0 },
    { pbctNsq: '048', cltrOpbdDt: '202612031100', pbctStatNm: '낙찰', lowstBidPrcIndctCont: '비공개', scfbAmt: 470000000.0, apslPrcCtrsLowstBidRto: 91.8 },
  ],
  cseqBidInfClgList: {
    pbctNsq: '049', bidDivNm: '인터넷', cltrBidBgngDt: '202612071000', cltrBidEndDt: '202612091700', cltrOpbdDt: '202612101100',
    pbctOpbdPlcCont: '온비드 전자입찰', lowstBidPrcIndctCont: 409600000, cltrDodispDt: '202612141000',
  },
};

describe('onbid-detail — 입찰정보 정규화', () => {
  it('입찰 조건·이전 회차·회차 일정을 읽는다', () => {
    expect(normalizeOnbidBidInfo(BID)).toEqual({
      noticeName: '2026년 제49회 압류재산 공매공고', deposit: '최저입찰가의 10%', balanceMethod: '일시납', balanceTerm: '매각결정일로부터 30일 이내',
      jointBid: true, proxyBid: false, eGuarantee: true, nextRank: null, multiBid: false, validity: '1인 이상 유효한 입찰',
      qualificationLimit: null, regionLimit: null, otherLimit: null, previousResult: '유찰',
      previous: [
        { round: '047', openedAt: '2026-11-26 11:00', result: '유찰', minPrice: 512000000, minPriceText: null, price: null, appraisalRatio: null },
        { round: '048', openedAt: '2026-12-03 11:00', result: '낙찰', minPrice: null, minPriceText: '비공개', price: 470000000, appraisalRatio: 91.8 },
      ],
      rounds: [{
        round: '049', channel: '인터넷', beginAt: '2026-12-07 10:00', endAt: '2026-12-09 17:00', openAt: '2026-12-10 11:00',
        place: '온비드 전자입찰', minPrice: 409600000, minPriceText: null, decisionAt: '2026-12-14 10:00',
      }],
    });
  });

  it('목록이 없으면 빈 목록, 필수 칸이 없으면 null', () => {
    expect(normalizeOnbidBidInfo({ cltrMngNo: 'a', pbctCdtnNo: 1 })).toMatchObject({ previous: [], rounds: [], jointBid: null });
    expect(normalizeOnbidBidInfo({ cltrMngNo: 'a' })).toBeNull();
    expect(normalizeOnbidBidInfo({ cltrMngNo: 'a', pbctCdtnNo: 1, prcnBidClgList: 3 })).toBeNull();
  });
});

describe('onbid-detail — 받기', () => {
  const respond = (body: unknown, status = 200): typeof fetch => async () => new Response(JSON.stringify(body), { status });
  const ok = (item: unknown) => ({ header: { resultCode: '00', resultMsg: 'NORMAL_CODE' }, body: { items: { item }, totalCount: 1 } });

  it('물건관리번호·공매조건번호를 실어 보내고 item 하나를 정규화한다', async () => {
    let asked = '';
    const fetchImpl: typeof fetch = async (url) => { asked = String(url); return new Response(JSON.stringify(ok(SEIZED))); };
    const res = await fetchOnbidDetail('KEY+/=', '2026-08141-001', 6240724, fetchImpl);
    expect(res.status === 'ok' && res.value.pnu).toBe('1153010600102530005');
    const url = new URL(asked);
    expect(url.origin + url.pathname).toBe('https://apis.data.go.kr/B010003/OnbidRlstDtlSrvc2/getRlstDtlInf2');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      serviceKey: 'KEY+/=', resultType: 'json', pageNo: '1', numOfRows: '10', cltrMngNo: '2026-08141-001', pbctCdtnNo: '6240724',
    });
    const bid = await fetchOnbidBidInfo('k', '2026-08141-001', 6240724, respond(ok([BID])));
    expect(bid.status === 'ok' && bid.value.rounds).toHaveLength(1);
  });

  it('0건·NODATA 는 missing — 오류가 아니다', async () => {
    expect(await fetchOnbidDetail('k', 'a', 1, respond({ header: { resultCode: '00', resultMsg: 'NORMAL_CODE' }, body: { items: '', totalCount: 0 } })))
      .toEqual({ status: 'missing' });
    expect(await fetchOnbidBidInfo('k', 'a', 1, respond({ header: { resultCode: '03', resultMsg: 'NODATA_ERROR' } }))).toEqual({ status: 'missing' });
    // 실제 응답(2026-12-04): 없는 물건은 header·body 없이 result 만 온다.
    expect(await fetchOnbidDetail('k', 'a', 1, respond({ result: { resultCode: '03', resultMsg: 'NODATA_ERROR' } }))).toEqual({ status: 'missing' });
  });

  it('여러 건이 오면 물은 물건·회차만 받고, 물은 것이 없으면 FORMAT 오류', async () => {
    const other = { ...BID, pbctCdtnNo: 6240725, onbidPbancNm: '다음 회차' };
    const res = await fetchOnbidBidInfo('k', '2026-08141-001', 6240724, respond(ok([other, { ...BID, pbctCdtnNo: '6240724' }])));
    expect(res.status === 'ok' && res.value.noticeName).toBe('2026년 제49회 압류재산 공매공고');

    const wrongRound = await fetchOnbidBidInfo('k', '2026-08141-001', 6240724, respond(ok([other]))).catch((e: unknown) => e);
    expect(wrongRound).toMatchObject({ code: 'FORMAT', message: expect.stringContaining('물은 물건이 없음') });
    const wrongItem = await fetchOnbidDetail('k', '2026-00000-001', 6240724, respond(ok(SEIZED))).catch((e: unknown) => e);
    expect(wrongItem).toMatchObject({ code: 'FORMAT' });
    expect(isOnbidStopError(wrongItem)).toBe(false);
  });

  it('형식이 다른 item 은 FORMAT 오류(멈춤 오류는 아님)', async () => {
    const renamed = await fetchOnbidDetail('k', 'a', 1, respond(ok({ cltrMngNo: 'a', pbctCdtnNo: 1, address: '서울' }))).catch((e: unknown) => e);
    expect(renamed).toMatchObject({ code: 'FORMAT', message: expect.stringContaining('응답 형식이 다름') });
    const err = await fetchOnbidDetail('k', 'a', 1, respond(ok({ cltrMngNo: 'a' }))).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OnbidApiError);
    expect(isOnbidStopError(err)).toBe(false);
  });

  it('활용신청 안 된 키(403 본문의 errMsg)·한도 초과는 멈춤 오류', async () => {
    const gateway = { OpenAPI_ServiceResponse: { cmmMsgHeader: { errMsg: 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR', returnAuthMsg: '등록되지 않은 서비스키', returnReasonCode: '30' } } };
    const notRegistered = await fetchOnbidDetail('k', 'a', 1, respond(gateway, 403)).catch((e: unknown) => e);
    expect(notRegistered).toMatchObject({ code: '30', message: expect.stringContaining('SERVICE_KEY_IS_NOT_REGISTERED_ERROR · 등록되지 않은 서비스키') });
    expect(isOnbidStopError(notRegistered)).toBe(true);
    expect(isOnbidKeyNotRegistered(notRegistered)).toBe(true);

    const quota = await fetchOnbidDetail('k', 'a', 1, respond({ header: { resultCode: '22', resultMsg: 'LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR' } })).catch((e: unknown) => e);
    expect(isOnbidStopError(quota)).toBe(true);
    expect(isOnbidKeyNotRegistered(quota)).toBe(false);

    // 표준 XML 게이트웨이 오류: errMsg 는 일반 문구, 까닭은 returnAuthMsg·returnReasonCode 에 있다. HTTP 200 으로도 온다.
    const xml = (auth: string, reason: string) => `<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE ERROR</errMsg><returnAuthMsg>${auth}</returnAuthMsg><returnReasonCode>${reason}</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>`;
    const raw = (body: string, status: number): typeof fetch => async () => new Response(body, { status });
    const xmlQuota = await fetchOnbidDetail('k', 'a', 1, raw(xml('LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR', '22'), 429)).catch((e: unknown) => e);
    expect(xmlQuota).toMatchObject({ code: '22', message: expect.stringContaining('LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR') });
    expect(isOnbidStopError(xmlQuota)).toBe(true);
    const xml200 = await fetchOnbidBidInfo('k', 'a', 1, raw(xml('SERVICE_KEY_IS_NOT_REGISTERED_ERROR', '30'), 200)).catch((e: unknown) => e);
    expect(isOnbidStopError(xml200)).toBe(true);
    expect(isOnbidKeyNotRegistered(xml200)).toBe(true);
    const xmlNoReason = await fetchOnbidDetail('k', 'a', 1, raw('<cmmMsgHeader><errMsg>SERVICE ERROR</errMsg><returnAuthMsg>SERVICE_ACCESS_DENIED_ERROR</returnAuthMsg></cmmMsgHeader>', 200)).catch((e: unknown) => e);
    expect(xmlNoReason).toMatchObject({ code: 'SERVICE_ACCESS_DENIED_ERROR' });
    expect(isOnbidStopError(xmlNoReason)).toBe(true);
    const html200 = await fetchOnbidDetail('k', 'a', 1, raw('<html>점검 중</html>', 200)).catch((e: unknown) => e);
    expect(html200).toMatchObject({ code: 'FORMAT' });
    expect(isOnbidStopError(html200)).toBe(false);

    const plain403 = await fetchOnbidDetail('k', 'a', 1, respond('Forbidden', 403)).catch((e: unknown) => e);
    expect(isOnbidStopError(plain403)).toBe(true);
    const server = await fetchOnbidDetail('k', 'a', 1, respond('oops', 500)).catch((e: unknown) => e);
    expect(server).toBeInstanceOf(OnbidApiError);
    expect(isOnbidStopError(server)).toBe(false);
    expect(isOnbidStopError(new Error('x'))).toBe(false);
  });
});
