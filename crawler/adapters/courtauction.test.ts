import { describe, it, expect } from 'vitest';
import { filterCourts, parseCourtDate, parseMoney, mapUsgCd, rowToScraped, parseCourtDetail, parseCourtExtra, isKnownForIncremental, shouldFetchDetailNow, detailDecision, shouldFetchPhotoDetail, photoScanAction, extractCourtPhotoUrls, courtInternalCaseNo, parseCaseDocuments,
  runCaseDocsCollection, CourtAuctionBlockedError, CASE_DOCS_MAX_CONSECUTIVE_FAILURES, type CaseDocsTarget,
  parseUpcomingCases, parseCourtDepts, runUpcomingSweep, type UpcomingCourt } from './courtauction.ts';

describe('parseCourtExtra', () => {
  it('빈/미설정 → 빈 배열', () => {
    expect(parseCourtExtra(undefined)).toEqual([]);
    expect(parseCourtExtra('')).toEqual([]);
  });
  it('code:name 쌍 파싱 + 이름의 콜론 보존', () => {
    expect(parseCourtExtra('B000252:여주지원,B000253:평택지원')).toEqual([
      { code: 'B000252', name: '여주지원' },
      { code: 'B000253', name: '평택지원' },
    ]);
  });
  it('형식 오류(코드 패턴 불일치·이름 없음)는 버린다', () => {
    expect(parseCourtExtra('X:여주,B000252:,B000254:안산지원')).toEqual([{ code: 'B000254', name: '안산지원' }]);
  });
});

describe('filterCourts', () => {
  it('빈 regions → 수도권 전체(16개) 반환', () => {
    expect(filterCourts([])).toHaveLength(16);
  });
  it('서울 → 서울 법원 5개', () => {
    const res = filterCourts(['서울']);
    expect(res.every((c) => c.name.includes('서울'))).toBe(true);
    expect(res).toHaveLength(5);
  });
  it('인천 → 인천지방법원 1개', () => {
    const res = filterCourts(['인천']);
    expect(res).toHaveLength(1);
    expect(res[0]!.code).toBe('B000240');
  });
  it('경기 → 의정부·남양주·고양·수원·성남·부천·여주·평택·안산·안양 10개 (광역 키워드 확장)', () => {
    const res = filterCourts(['경기']);
    expect(res.map((c) => c.name)).toEqual(
      expect.arrayContaining(['의정부지방법원', '남양주지원', '고양지원', '수원지방법원', '성남지원', '부천지원', '여주지원', '평택지원', '안산지원', '안양지원']),
    );
    expect(res).toHaveLength(10);
  });
  it('남양주 → 남양주지원(B214804) 1개', () => {
    const res = filterCourts(['남양주']);
    expect(res).toHaveLength(1);
    expect(res[0]!.code).toBe('B214804');
  });
  it('DEFAULT_FILTER 서울+경기+인천 → 수도권 16개 전부', () => {
    // 이 조합이 수도권 모든 법원을 커버해야 함 — 회귀 방지
    const res = filterCourts(['서울', '경기', '인천']);
    expect(res).toHaveLength(16);
  });
  it('법원코드 직접 입력', () => {
    const res = filterCourts(['B000210']);
    expect(res).toHaveLength(1);
    expect(res[0]!.name).toBe('서울중앙지방법원');
  });
  it('매칭 없음 → 빈 배열', () => {
    expect(filterCourts(['부산'])).toHaveLength(0);
  });
  it('COURT_EXTRA 지원은 경기/수도권에 포함(코드 목록 주입)', () => {
    const extended = [
      { code: 'B000210', name: '서울중앙지방법원' },
      { code: 'B000250', name: '수원지방법원' },
      { code: 'B000251', name: '성남지원' },
      { code: 'B000214', name: '의정부지방법원' },
      { code: 'B000252', name: '여주지원' }, // COURT_EXTRA로 추가된 지원
    ];
    // 여주지원은 이름에 '경기'가 없지만 경기/수도권 요청 시 포함돼야 한다(baseCodes 밖 → 경기로 간주)
    expect(filterCourts(['경기'], extended).map((c) => c.name)).toContain('여주지원');
    // 서울만 요청하면 지원은 제외
    expect(filterCourts(['서울'], extended).map((c) => c.name)).not.toContain('여주지원');
  });
  it('반환값 변형이 METRO_COURTS 원본에 영향 없음', () => {
    const r = filterCourts([]);
    r.push({ code: 'ZZZ', name: '테스트법원' });
    expect(filterCourts([])).toHaveLength(16); // 원본 불변
  });
});

describe('parseCourtDate', () => {
  it('YYYYMMDD 8자리 변환', () => {
    expect(parseCourtDate('20260708')).toBe('2026-07-08');
  });
  it('YYYY.MM.DD 변환', () => {
    expect(parseCourtDate('2026.07.08')).toBe('2026-07-08');
  });
  it('한자리 월/일도 처리', () => {
    expect(parseCourtDate('2026.7.8')).toBe('2026-07-08');
  });
  it('undefined/빈값 → undefined', () => {
    expect(parseCourtDate(undefined)).toBeUndefined();
    expect(parseCourtDate('')).toBeUndefined();
  });
  it('불가능한 날짜 → undefined', () => {
    expect(parseCourtDate('20261340')).toBeUndefined(); // 13월 40일
  });
});

describe('parseMoney', () => {
  it('콤마 금액 파싱', () => {
    expect(parseMoney('1,234,567,000')).toBe(1_234_567_000);
  });
  it('콤마 없는 정수', () => {
    expect(parseMoney('530000000')).toBe(530_000_000);
  });
  it('undefined → 0', () => {
    expect(parseMoney(undefined)).toBe(0);
  });
  it('빈 문자열 → 0', () => {
    expect(parseMoney('')).toBe(0);
  });
  it('숫자가 아닌 문자열 → 0', () => {
    expect(parseMoney('없음')).toBe(0);
  });
});

describe('mapUsgCd', () => {
  it('아파트 텍스트', () => {
    // 법원경매 API는 bigo(비고) 필드에 한글 용도명을 포함 — 숫자 코드만으로는 매핑 불가
    expect(mapUsgCd(undefined, '아파트')).toBe('apartment');
    expect(mapUsgCd('22100', '아파트')).toBe('apartment');
  });
  it('오피스텔', () => {
    expect(mapUsgCd(undefined, '오피스텔')).toBe('officetel');
  });
  it("묶음 이름 '상가,오피스텔,근린시설'은 주거용 건물이 아니면 상가", () => {
    const label = '상가,오피스텔,근린시설';
    expect(mapUsgCd(label, undefined, '20100')).toBe('officetel');
    expect(mapUsgCd(label, undefined, '21100')).toBe('commercial'); // 근린생활시설 호실
    expect(mapUsgCd(label, undefined, '10100')).toBe('commercial'); // 토지·건물 일괄매각
    expect(mapUsgCd(label, undefined)).toBe('officetel');          // 코드가 없으면 이름대로
    expect(mapUsgCd('오피스텔', undefined, '21100')).toBe('officetel'); // 법원이 오피스텔로 못박은 것은 그대로
  });
  it('다세대/연립 → villa', () => {
    expect(mapUsgCd(undefined, '다세대주택')).toBe('villa');
    expect(mapUsgCd(undefined, '연립주택')).toBe('villa');
  });
  it('단독주택 → house', () => {
    expect(mapUsgCd(undefined, '단독주택')).toBe('house');
  });
  it('상가/근린 → commercial', () => {
    expect(mapUsgCd(undefined, '근린생활시설')).toBe('commercial');
    expect(mapUsgCd(undefined, '상가')).toBe('commercial');
  });
  it('토지/임야 → land', () => {
    expect(mapUsgCd(undefined, '토지')).toBe('land');
    expect(mapUsgCd(undefined, '임야')).toBe('land');
  });
  it('미분류 → other', () => {
    expect(mapUsgCd(undefined, undefined)).toBe('other');
    expect(mapUsgCd('99999', '기타')).toBe('other');
  });
});

// 실제 searchControllerMain.on 응답 행(라이브 캡처) — WebSquare dlt_srchResult 매핑 회귀 고정.
const sampleRow = {
  boCd: 'B000210', saNo: '20080130025092', srnSaNo: '2008타경25092',
  maemulSer: '1', mokmulSer: '3', mulJinYn: 'Y',
  maemulUtilCd: '01',          // 숫자 코드(이걸로 분류하면 'other' = 과거 버그)
  dspslUsgNm: '아파트',        // 용도명 텍스트(이걸로 분류해야 'apartment')
  gamevalAmt: '194000000', minmaePrice: '194000000', yuchalCnt: '1',
  maeGiil: '20260625', printSt: '서울특별시 성북구 정릉동 508-123 1층102호',
  inqCnt: '19', gwansMulRegCnt: '2', // 경쟁 신호
};

describe('rowToScraped', () => {
  it('용도(dspslUsgNm)·사건번호(srnSaNo 타경포맷)·주소·금액 정확 매핑', () => {
    const s = rowToScraped(sampleRow, 'B000210')!;
    expect(s).not.toBeNull();
    expect(s.listing.propertyType).toBe('apartment'); // dspslUsgNm 기반(숫자코드였으면 other)
    expect(s.listing.caseNo).toBe('2008타경25092');    // srnSaNo(공백제거), 숫자 saNo 아님
    expect(s.listing.itemNo).toBe('1');
    expect(s.listing.address).toContain('정릉동');
    expect(s.listing.appraisalValue).toBe(194_000_000);
    expect(s.listing.minBidPrice).toBe(194_000_000);
    expect(s.listing.failCount).toBe(1);
    expect(s.listing.saleDate).toBe('2026-06-25');
    expect(s.listing.court).toBe('서울중앙지방법원');
    expect(s.listing.source).toBe('courtauction');
    expect(s.listing.inquiryCount).toBe(19);   // 경쟁 신호(조회수)
    expect(s.listing.interestCount).toBe(2);   // 경쟁 신호(관심수)
  });

  it('목록의 건물 표시에서 면적을 채운다 — 소수점 없는 표기 포함', () => {
    expect(rowToScraped({ ...sampleRow, pjbBuldList: '철근콘크리트구조 49.53 ㎡' }, 'B000210')!.listing.areaM2).toBe(49.53);
    expect(rowToScraped({ ...sampleRow, pjbBuldList: '철근콘크리트구조 오피스텔\n27㎡' }, 'B000210')!.listing.areaM2).toBe(27);
    expect(rowToScraped({ ...sampleRow, pjbBuldList: undefined }, 'B000210')!.listing.areaM2).toBeUndefined();
  });

  it('법원 좌표(xCordi·yCordi, KATEC)를 위·경도로 채운다 — 없으면 비워 둔다', () => {
    const s = rowToScraped({ ...sampleRow, xCordi: '303802', yCordi: '555437' }, 'B000210')!;
    expect(s.listing.lat).toBeCloseTo(37.5962, 3);
    expect(s.listing.lng).toBeCloseTo(126.9084, 3);
    const none = rowToScraped({ ...sampleRow, xCordi: '', yCordi: '' }, 'B000210')!;
    expect(none.listing.lat).toBeUndefined();
    expect(none.listing.lng).toBeUndefined();
  });

  it('유찰 물건 최저가는 이번 기일 공고가(notifyMinmaePrice1) — minmaePrice는 직전 회차 값', () => {
    // 라이브 행 2024타경99671(2회 유찰): 결과의 최저가 851,050,000 = notifyMinmaePrice1
    const row = { ...sampleRow, gamevalAmt: '1736837000', minmaePrice: '1215786000', notifyMinmaePrice1: '851050000', yuchalCnt: '2' };
    const s = rowToScraped(row, 'B000210')!;
    expect(s.listing.minBidPrice).toBe(851_050_000);
    expect(s.listing.minBidRatio).toBe(49);
  });

  it('종결(mulJinYn=N)·금액0·주소없음 → 제외(null)', () => {
    expect(rowToScraped({ ...sampleRow, mulJinYn: 'N' }, 'B000210')).toBeNull();
    expect(rowToScraped({ ...sampleRow, gamevalAmt: '0', minmaePrice: '0', notifyMinmaePrice1: '0' }, 'B000210')).toBeNull();
    expect(rowToScraped({ ...sampleRow, printSt: '' }, 'B000210')).toBeNull();
  });
});

// 실제 selectAuctnCsSrchRslt.on → dma_result(라이브 캡처) — 매각물건명세서 기반 권리 파싱 회귀.
const sampleDma = {
  dspslGdsDxdyInfo: {
    tprtyRnkHypthcStngDts: '508-123번지, 508-124번지 토지 : 2003.05.23. 근저당권\n집합건물 : 2008.07.09 근저당권',
    gdsSpcfcRmk: '-개시결정 당시에는 대지권 미등기이나, 이후 대지권등기가 완료됨\n-2008.11.28. 이재선 유치권신고(879,596,895원)하였으나, 성립여부 불분명함\n-토지 별도등기 있음(가등기, 근저당권)',
    ndstrcRghCtt: null,
    sprfcExstcDts: null,
  },
  dstrtDemnInfo: [{ orddcsDvsCd: '021', dstrtDemnLstprdYmd: '20081128' }],
  gdsDspslObjctLst: [{ rletDvsDts: '전유', pjbBuldList: '철근콘크리트조\r\n67.87㎡', aeeEvlAmt: 194000000 }],
};

describe('parseCourtDetail', () => {
  it('최선순위설정 → registry(말소기준) + statementSeniorDate, 비고 → notes, 배당종기', () => {
    const d = parseCourtDetail(sampleDma);
    // 최선순위설정의 날짜 2건이 근저당 registry로
    expect(d.registry.length).toBe(2);
    expect(d.registry.every((r) => r.kind === 'geunjeodang')).toBe(true);
    expect(d.registry.map((r) => r.receiptDate).sort()).toEqual(['2003-05-23', '2008-07-09']);
    expect(d.statementSeniorDate).toBe('2003-05-23'); // 최선(가장 이른) 설정일
    // 비고 redflag가 notes에
    expect(d.notes.some((n) => n.includes('유치권'))).toBe(true);
    expect(d.notes.some((n) => n.includes('토지 별도등기'))).toBe(true);
    expect(d.notes.some((n) => n.startsWith('최선순위설정:'))).toBe(true);
    // 배당요구종기·면적·집합건물
    expect(d.demandDeadline).toBe('2008-11-28');
    expect(d.areaM2).toBe(67.87);
    expect(d.isCollective).toBe(true);
    expect(d.tenants).toEqual([]); // baseline: 점유자 표는 e-doc, notes로만
    expect(d.siteAssumedAmount).toBeNull(); // 유치권 등 자동 인수 처리 안 함(보수적)
  });

  it("최선순위설정의 '년·월·일' 표기도 인식한다", () => {
    const d = parseCourtDetail({ dspslGdsDxdyInfo: { tprtyRnkHypthcStngDts: '2016년5월31일 근저당권', gdsSpcfcRmk: '' } });
    expect(d.registry).toEqual([expect.objectContaining({ kind: 'geunjeodang', receiptDate: '2016-05-31' })]);
  });

  it('최선순위설정 날짜의 구분자 뒤 공백("2022. 7. 5.")도 인식한다', () => {
    const d = parseCourtDetail({
      dspslGdsDxdyInfo: { tprtyRnkHypthcStngDts: '최선순위설정: 2022. 7. 5. 가압류', gdsSpcfcRmk: '' },
    });
    expect(d.registry.length).toBe(1);
    expect(d.registry[0]?.receiptDate).toBe('2022-07-05');
  });

  it('빈/누락 dma_result → 빈 결과(throw 없음)', () => {
    const d = parseCourtDetail({});
    expect(d.registry).toEqual([]);
    expect(d.statementSeniorDate).toBeUndefined();
    expect(d.notes).toEqual([]);
  });
});


describe('extractCourtPhotoUrls', () => {
  it('상세 dma_result에서 법원 매물 사진 URL만 추출한다', () => {
    const detail = {
      photoList: [
        { fileUrl: '/down/image/photo1.jpg' },
        { imgUrl: 'https://www.courtauction.go.kr/down/image/photo2.jpeg?x=1' },
        { fileUrl: '/images/logo.png' },
        { fileUrl: 'data:image/png;base64,abc' },
        { fileUrl: '/down/image/photo1.jpg' },
      ],
      nested: { thumUrl: '/files/thumb_photo3.png' },
    };

    expect(extractCourtPhotoUrls(detail)).toEqual([
      'https://www.courtauction.go.kr/down/image/photo1.jpg',
      'https://www.courtauction.go.kr/down/image/photo2.jpeg?x=1',
      'https://www.courtauction.go.kr/files/thumb_photo3.png',
    ]);
  });

  it('법원 상세의 JPEG base64 사진을 data URL로 추출한다', () => {
    const rawJpegBase64 = `/9j/${'A'.repeat(160)}`;

    expect(extractCourtPhotoUrls({ photoList: [{ photo: rawJpegBase64 }] })).toEqual([
      `data:image/jpeg;base64,${rawJpegBase64}`,
    ]);
  });

  it('picFile base64에 icon 글자가 있어도 data URL로 받고 경로 조각은 버린다', () => {
    const picFile = `/9j/${'A'.repeat(40)}icon${'B'.repeat(40)}`;
    expect(extractCourtPhotoUrls({
      csPicLst: [{ picFileUrl: '/nas_e_image_pgj/kj/2023/1105/', picTitlNm: 'B000210202301300048691.jpg', picFile }],
    })).toEqual([`data:image/jpeg;base64,${picFile}`]);
  });

  it.each([
    ['gif', 'R0lGODlhTwK8AvcAAA', 'image/gif'],
    ['png', 'iVBORw0KGgoAAAANSU', 'image/png'],
    ['webp', 'UklGRiQAAABXRUJQVl', 'image/webp'],
  ])('법원 상세의 %s base64 사진도 data URL로 추출한다', (_label, prefix, mime) => {
    const raw = `${prefix}${'A/b+'.repeat(40)}`;
    expect(extractCourtPhotoUrls({ photoList: [{ photo: raw }] })).toEqual([`data:${mime};base64,${raw}`]);
  });

  it('알 수 없는 긴 base64 문자열은 사이트 URL로 붙이지 않는다', () => {
    const raw = `Qk2${'A/img+file'.repeat(20)}`;
    expect(extractCourtPhotoUrls({ photoList: [{ photo: raw }] })).toEqual([]);
  });

  it('null, undefined, 원시값 등 비정상 입력에 대해 빈 배열을 안전하게 반환한다', () => {
    expect(extractCourtPhotoUrls(null)).toEqual([]);
    expect(extractCourtPhotoUrls(undefined)).toEqual([]);
    expect(extractCourtPhotoUrls('invalid')).toEqual([]);
    expect(extractCourtPhotoUrls(12345)).toEqual([]);
    expect(extractCourtPhotoUrls({})).toEqual([]);
  });

  it('프로토콜 상대 경로(//) 이미지를 https URL로 정규화한다', () => {
    const detail = {
      photo: '//www.courtauction.go.kr/images/photo.jpg',
    };
    expect(extractCourtPhotoUrls(detail)).toEqual([
      'https://www.courtauction.go.kr/images/photo.jpg',
    ]);
  });

  it('순환 참조(circular reference)가 있는 객체에서도 무한루프 없이 안전하게 추출한다', () => {
    const cyclic: Record<string, unknown> = {
      photo: '/down/photo1.jpg',
    };
    cyclic.self = cyclic;
    expect(extractCourtPhotoUrls(cyclic)).toEqual([
      'https://www.courtauction.go.kr/down/photo1.jpg',
    ]);
  });

  it('사진이 15장을 초과하면 최대 15장까지만 반환한다', () => {
    const list = Array.from({ length: 25 }, (_, i) => ({
      url: `/down/photo_${i + 1}.jpg`,
    }));
    const urls = extractCourtPhotoUrls({ photoList: list });
    expect(urls).toHaveLength(15);
    expect(urls[0]).toBe('https://www.courtauction.go.kr/down/photo_1.jpg');
    expect(urls[14]).toBe('https://www.courtauction.go.kr/down/photo_15.jpg');
  });

  it('배너, 버튼, 아이콘, svg 등 매물이 아닌 이미지는 제외한다', () => {
    const detail = {
      list: [
        { file: '/images/btn_search.png' },
        { file: '/images/icon_alert.gif' },
        { file: '/images/banner_top.jpg' },
        { file: '/images/diagram.svg' },
        { file: '/down/real_photo.jpg' },
      ],
    };
    expect(extractCourtPhotoUrls(detail)).toEqual([
      'https://www.courtauction.go.kr/down/real_photo.jpg',
    ]);
  });
});

describe('isKnownForIncremental (증분 상세 skip 판정)', () => {
  const keys = new Set(['2024타경1|1', '2024타경2|1']);
  it('비증분 모드 → 항상 false(전량 상세)', () => {
    expect(isKnownForIncremental({ incremental: false, knownKeys: keys }, '2024타경1|1')).toBe(false);
    expect(isKnownForIncremental({ knownKeys: keys }, '2024타경1|1')).toBe(false);
  });
  it('증분 + knownKeys에 있음 → true(상세 skip)', () => {
    expect(isKnownForIncremental({ incremental: true, knownKeys: keys }, '2024타경1|1')).toBe(true);
  });
  it('증분 + knownKeys에 없음(신규) → false(상세 수집)', () => {
    expect(isKnownForIncremental({ incremental: true, knownKeys: keys }, '2025타경999|1')).toBe(false);
  });
  it('증분이지만 knownKeys 미제공 → false', () => {
    expect(isKnownForIncremental({ incremental: true }, '2024타경1|1')).toBe(false);
  });
});

describe('shouldFetchDetailNow (신규 상세 예산)', () => {
  it('known → 예산 무관 false(메타만)', () => {
    expect(shouldFetchDetailNow(true, 0, 200)).toBe(false);
    expect(shouldFetchDetailNow(true, 0, undefined)).toBe(false);
  });
  it('신규 + 예산 미설정 → 무제한 true', () => {
    expect(shouldFetchDetailNow(false, 9999, undefined)).toBe(true);
  });
  it('신규 + 예산 내 → true', () => {
    expect(shouldFetchDetailNow(false, 199, 200)).toBe(true);
  });
  it('신규 + 예산 소진 → false(메타만, 다음 실행 이월)', () => {
    expect(shouldFetchDetailNow(false, 200, 200)).toBe(false);
  });
});

describe('shouldFetchPhotoDetail (사진 보강 예산)', () => {
  const filter = { photosOnly: true, photoKeys: new Set(['2024타경1|1']), maxPhotoDetails: 2 };

  it('활성 사진이 없는 사건만 bounded 상세를 받는다', () => {
    expect(shouldFetchPhotoDetail(filter, '2024타경2|1', 0)).toBe(true);
    expect(shouldFetchPhotoDetail(filter, '2024타경2|1', 2)).toBe(false);
  });

  it('이미 사진이 있거나 일반 모드면 받지 않는다', () => {
    expect(shouldFetchPhotoDetail(filter, '2024타경1|1', 0)).toBe(false);
    expect(shouldFetchPhotoDetail({ photosOnly: false }, '2024타경2|1', 0)).toBe(false);
  });
});

describe('photoScanAction (사진 보강 검색 상한)', () => {
  const filter = { photosOnly: true, photoKeys: new Set(['2024타경1|1']), maxPhotoDetails: 2 };

  it('이미 사진이 있으면 상한을 소모하지 않고 건너뛴다', () => {
    expect(photoScanAction(filter, '2024타경1|1', 0)).toBe('skip');
  });

  it('예산이 남았고 사진이 없으면 상세를 받는다', () => {
    expect(photoScanAction(filter, '2024타경9|1', 1)).toBe('fetch');
  });

  it('예산이 소진되면 다음 법원 검색을 멈춘다', () => {
    expect(photoScanAction(filter, '2024타경9|1', 2)).toBe('stop');
  });
});

describe('detailDecision (증분 상세 수집 판정)', () => {
  const caps = { maxNew: 200, maxRefresh: 250, refreshDays: 14 };
  const cnt = { nNew: 0, nRefresh: 0 };
  const today = '2026-07-12', thr = '2026-07-26';
  it('신규(예산 내) → new', () => {
    expect(detailDecision(false, '2026-08-01', today, thr, cnt, caps)).toBe('new');
  });
  it('신규 + 예산 소진 → skip', () => {
    expect(detailDecision(false, null, today, thr, { nNew: 200, nRefresh: 0 }, caps)).toBe('skip');
  });
  it('기존 + 매각 임박(창 내) → refresh(명세서 변경감지)', () => {
    expect(detailDecision(true, '2026-07-20', today, thr, cnt, caps)).toBe('refresh');
    expect(detailDecision(true, today, today, thr, cnt, caps)).toBe('refresh'); // 당일도 임박
  });
  it('기존 + 임박 아님(창 밖/과거) → skip', () => {
    expect(detailDecision(true, '2026-08-15', today, thr, cnt, caps)).toBe('skip'); // 창 밖
    expect(detailDecision(true, '2026-07-01', today, thr, cnt, caps)).toBe('skip'); // 과거(D+)
    expect(detailDecision(true, null, today, thr, cnt, caps)).toBe('skip');         // 기일미정
  });
  it('기존 + 임박이지만 재수집 예산 소진 → skip', () => {
    expect(detailDecision(true, '2026-07-20', today, thr, { nNew: 0, nRefresh: 250 }, caps)).toBe('skip');
  });
  it('우선 대상(공개 전에 받아 명세서가 빈 물건)은 일반 예산이 소진돼도 재수집', () => {
    expect(detailDecision(true, '2026-07-20', today, thr, { nNew: 0, nRefresh: 250 }, caps, true)).toBe('refresh');
  });
  it('우선 대상에 떼어 둔 몫만큼 일반 임박 재수집 예산이 줄어든다(총량 유지)', () => {
    const reserved = { ...caps, reservedRefresh: 200 };
    expect(detailDecision(true, '2026-07-20', today, thr, { nNew: 0, nRefresh: 49 }, reserved)).toBe('refresh');
    expect(detailDecision(true, '2026-07-20', today, thr, { nNew: 0, nRefresh: 50 }, reserved)).toBe('skip');
  });
  it('refreshDays=0 → 우선 대상이어도 재수집 안 함', () => {
    expect(detailDecision(true, '2026-07-13', today, thr, cnt, { ...caps, refreshDays: 0 }, true)).toBe('skip');
  });
  it('refreshDays=0 → 기존은 임박이어도 재수집 안 함(순수 skip)', () => {
    expect(detailDecision(true, '2026-07-13', today, thr, cnt, { ...caps, refreshDays: 0 })).toBe('skip');
  });
});

describe('courtInternalCaseNo', () => {
  it('타경 사건번호를 법원 내부 14자리로 바꾼다', () => {
    expect(courtInternalCaseNo('2026타경50708')).toBe('20260130050708');
    expect(courtInternalCaseNo('2024타경511860')).toBe('20240130511860');
    expect(courtInternalCaseNo('2025 타경 1263')).toBe('20250130001263');
  });
  it('타경이 아니거나 형식이 다르면 null', () => {
    expect(courtInternalCaseNo('2026타채123')).toBeNull();
    expect(courtInternalCaseNo('2026-50708')).toBeNull();
    expect(courtInternalCaseNo('2026타경1234567')).toBeNull();
  });
});

describe('parseCaseDocuments', () => {
  // 2026-12-04 실제 응답(서울서부 2026타경50708)에서 줄만 줄인 것.
  const data = {
    dlt_mrgDpcnSbxLst: [], dma_trnscsBfCsInfo: {}, ipcheck: true,
    dlt_ofdocDtsLst: [
      { ofdocRcptYmd: '20260619', rcptDts: '채권자  강OO  보정서 제출', rcptRslt: null },
      { ofdocRcptYmd: '', rcptDts: '날짜 없는 줄', rcptRslt: null },
      { ofdocRcptYmd: '20260701', rcptDts: '', rcptRslt: null },
    ],
    dlt_dlvrDtsLst: [
      { dlvrbkRegYmd: '20260619', lastDlvrblRchYmd: '2026.06.19 도달', dlvrDts: '채권자대리인 랜OO 보정명령등본 발송' },
    ],
  };
  it('문건·송달 목록을 날짜·문구·결과로 읽고 빈 줄은 버린다', () => {
    expect(parseCaseDocuments(data)).toEqual({
      docs: [{ kind: 'doc', date: '2026-06-19', text: '채권자 강OO 보정서 제출', result: '' }],
      deliveries: [{ kind: 'delivery', date: '2026-06-19', text: '채권자대리인 랜OO 보정명령등본 발송', result: '2026.06.19 도달' }],
    });
  });
  it('문건이 0건인 사건과 목록이 없는 응답을 구분한다', () => {
    expect(parseCaseDocuments({ dlt_ofdocDtsLst: [], dlt_dlvrDtsLst: [] })).toEqual({ docs: [], deliveries: [] });
    expect(parseCaseDocuments({ ipcheck: false })).toBeNull();
    expect(parseCaseDocuments({ ipcheck: false, dlt_ofdocDtsLst: [], dlt_dlvrDtsLst: [] })).toBeNull();
    expect(parseCaseDocuments({ dlt_ofdocDtsLst: 'x', dlt_dlvrDtsLst: [] })).toBeNull();
    expect(parseCaseDocuments(null)).toBeNull();
  });
});

describe('parseCaseDocuments — 날짜', () => {
  it('달력에 없는 날짜의 줄은 버린다(한 줄 때문에 사건 전체 저장이 실패하지 않게)', () => {
    const out = parseCaseDocuments({
      dlt_ofdocDtsLst: [
        { ofdocRcptYmd: '00000000', rcptDts: '날짜 0', rcptRslt: null },
        { ofdocRcptYmd: '20260230', rcptDts: '2월 30일', rcptRslt: null },
        { ofdocRcptYmd: '2026.06.19', rcptDts: '점 찍힌 날짜', rcptRslt: null },
        { ofdocRcptYmd: '20260619', rcptDts: '정상', rcptRslt: null },
      ],
      dlt_dlvrDtsLst: [],
    });
    expect(out?.docs.map((d) => [d.date, d.text])).toEqual([['2026-06-19', '정상']]);
  });
});

describe('runCaseDocsCollection', () => {
  const target = (n: number): CaseDocsTarget => ({ court: '테스트법원', caseNo: `2026타경${n}`, cortOfcCd: 'B000210' });
  const ok = { data: { ipcheck: true, dlt_ofdocDtsLst: [{ ofdocRcptYmd: '20260619', rcptDts: '보정서 제출', rcptRslt: null }], dlt_dlvrDtsLst: [] } };

  function harness(responses: (unknown | Error)[]) {
    const log: string[] = [];
    let i = 0;
    let pauses = 0;
    const requested: string[] = [];
    const run = (targets: CaseDocsTarget[]) => runCaseDocsCollection(
      targets,
      {
        request: async (t, csNo) => {
          requested.push(`${t.caseNo}:${csNo}`);
          const r = responses[i++];
          if (r instanceof Error) throw r;
          return r;
        },
        pause: async () => { pauses += 1; },
      },
      async (t, d) => { log.push(`ok ${t.caseNo} ${d.docs.length}`); },
      async (t, m) => { log.push(`fail ${t.caseNo} ${m}`); },
    );
    return { run, log, requested, pauses: () => pauses };
  }

  it('사건마다 한 번 요청하고 사이마다 쉰다', async () => {
    const h = harness([ok, ok]);
    await h.run([target(1), target(2)]);
    expect(h.requested).toEqual(['2026타경1:20260130000001', '2026타경2:20260130000002']);
    expect(h.log).toEqual(['ok 2026타경1 1', 'ok 2026타경2 1']);
    expect(h.pauses()).toBe(2);
  });

  it('차단 응답이면 그 사건을 실패로 남기고 즉시 멈춘다 — 목록 필드가 null 이어도', async () => {
    const h = harness([ok, { data: { ipcheck: false, dlt_ofdocDtsLst: null, dlt_dlvrDtsLst: null } }, ok]);
    await expect(h.run([target(1), target(2), target(3)])).rejects.toBeInstanceOf(CourtAuctionBlockedError);
    expect(h.log).toEqual(['ok 2026타경1 1', 'fail 2026타경2 IP 차단(ipcheck=false)']);
    expect(h.requested).toHaveLength(2);
  });

  it('요청이 차단 오류를 던져도 같은 방식으로 멈춘다', async () => {
    const h = harness([new CourtAuctionBlockedError()]);
    await expect(h.run([target(1), target(2)])).rejects.toBeInstanceOf(CourtAuctionBlockedError);
    expect(h.log).toEqual(['fail 2026타경1 IP 차단(ipcheck=false)']);
  });

  it('연속 실패가 한도에 이르면 남은 사건을 요청하지 않는다', async () => {
    const bad = { data: { ipcheck: true } };
    const h = harness(Array.from({ length: 10 }, () => bad));
    await expect(h.run(Array.from({ length: 10 }, (_, n) => target(n + 1)))).rejects.toThrow('연속 5건 실패');
    expect(h.requested).toHaveLength(CASE_DOCS_MAX_CONSECUTIVE_FAILURES);
    expect(h.log).toHaveLength(CASE_DOCS_MAX_CONSECUTIVE_FAILURES);
    expect(h.log[0]).toBe('fail 2026타경1 응답에 문건·송달 목록이 없음');
  });

  it('성공이 끼면 연속 실패 수를 다시 세고, 요청 오류는 그 사건만 실패로 남긴다', async () => {
    const bad = new Error('HTTP 500');
    const h = harness([bad, bad, bad, bad, ok, bad, bad, bad, bad, ok]);
    await h.run(Array.from({ length: 10 }, (_, n) => target(n + 1)));
    expect(h.log.filter((l) => l.startsWith('ok'))).toHaveLength(2);
    expect(h.log[0]).toBe('fail 2026타경1 HTTP 500');
  });

  it('타경이 아닌 사건은 요청하지 않고 실패로 남긴다', async () => {
    const h = harness([ok]);
    await h.run([{ court: '테스트법원', caseNo: '2026타채5', cortOfcCd: 'B000210' }, target(2)]);
    expect(h.requested).toEqual(['2026타경2:20260130000002']);
    expect(h.log).toEqual(['fail 2026타채5 타경 사건번호가 아님', 'ok 2026타경2 1']);
  });
});

describe('parseUpcomingCases — 배당요구종기 공고', () => {
  // 2026-12-04 서울서부 경매1계 응답의 모양(이름은 지어낸 것).
  const raw = {
    orddcsDvsCd: '021', cortOfcCd: 'B000215', cortSptNm: '서울서부지방법원', csNo: '20260130000144', userCsNo: '2026타경144',
    adongSdNm: '서울특별시', adongSggNm: '마포구', adongEmdNm: '공덕동', adongRiNm: null, rprsLtnoAddr: '476',
    bldNm: '공덕파크자이아파트', bldDtlDts: '101동 11층1104호', dspslObjctCnt: 1, auctnLstDvsCd: '03',
    rprsCrdtrNm: '주식회사 가나다', rprsDebtrNm: null, rprsOwnrNm: null, rprsDebtrOwnrNm: '홍길동', realOwnr: '홍OO', realDebtr: '홍OO',
    csCmdcYmd: '20260922', dstrtDemnLstprdPbancYmd: '20260929', dstrtDemnLstprdYmd: '20261207', jdbnCd: '1001', cortAuctnJdbnNm: '경매1계',
    rdnmSdNm: '서울특별시', rdnmSggNm: '마포구', rdEubMyun: null, rdnm: '백범로', rdnmBldNo: 152, rdnmRefcAddr: '(공덕동,공덕파크자이아파트)',
    realSt: '서울특별시 마포구 공덕동 476 공덕파크자이아파트 101동  11층1104호', addrTypCd: 'A',
  };

  it('사건·소재지·날짜만 남기고 채권자·채무자·소유자 이름은 버린다', () => {
    const out = parseUpcomingCases({ ipcheck: true, dlt_lstprdPbancCorOfc: [raw] });
    expect(out).toEqual([{
      caseNo: '2026타경144', dept: '경매1계', listKind: '03', objectCount: 1,
      sido: '서울특별시', sigungu: '마포구', dong: '공덕동',
      address: '서울특별시 마포구 공덕동 476 공덕파크자이아파트 101동 11층1104호',
      jibunAddress: '서울특별시 마포구 공덕동 476', roadAddress: '서울특별시 마포구 백범로 152', buildingName: '공덕파크자이아파트',
      decidedOn: '2026-09-22', announcedOn: '2026-09-29', claimDeadline: '2026-12-07',
    }]);
    const text = JSON.stringify(out);
    for (const name of ['가나다', '홍길동', '홍OO']) expect(text).not.toContain(name);
  });

  it('리·도로명 없음·목적물 수·불가능한 날짜를 다룬다', () => {
    const out = parseUpcomingCases({ dlt_lstprdPbancCorOfc: [{
      ...raw, userCsNo: '2026타경177', adongSdNm: '경기도', adongSggNm: '양평군', adongEmdNm: '양서면', adongRiNm: '목왕리', rprsLtnoAddr: '산 12-3',
      bldNm: null, dspslObjctCnt: '3', auctnLstDvsCd: '01', rdnm: null, realSt: ' ', csCmdcYmd: '20260230', dstrtDemnLstprdYmd: null,
    }] });
    expect(out?.[0]).toMatchObject({
      caseNo: '2026타경177', objectCount: 3, listKind: '01', buildingName: '', roadAddress: '',
      jibunAddress: '경기도 양평군 양서면 목왕리 산 12-3', address: '경기도 양평군 양서면 목왕리 산 12-3',
      decidedOn: null, announcedOn: '2026-09-29', claimDeadline: null,
    });
  });

  it('번지나 건물번호가 없으면 좌표 찾기용 주소를 비운다(읍면동·도로 한가운데 좌표 방지)', () => {
    const out = parseUpcomingCases({ dlt_lstprdPbancCorOfc: [
      { ...raw, userCsNo: '2026타경201', rprsLtnoAddr: null, rdnmBldNo: null, realSt: null },
      { ...raw, userCsNo: '2026타경202', rprsLtnoAddr: ' ', rdnmBldNo: '' },
    ] });
    expect(out?.[0]).toMatchObject({ caseNo: '2026타경201', jibunAddress: '', roadAddress: '', address: '서울특별시 마포구 공덕동' });
    expect(out?.[1]).toMatchObject({ caseNo: '2026타경202', jibunAddress: '', roadAddress: '', address: raw.realSt.replace(/\s+/g, ' ') });
  });

  it('타경이 아니거나 소재지가 없는 줄은 버리고, 빈 목록과 형식이 다른 응답을 구분한다', () => {
    expect(parseUpcomingCases({ dlt_lstprdPbancCorOfc: [
      { ...raw, userCsNo: '2026타채5' }, { ...raw, userCsNo: null }, { ...raw, adongSdNm: null }, raw,
    ] })?.map((c) => c.caseNo)).toEqual(['2026타경144']);
    // 자동차(04)와 모르는 구분은 부동산이 아니라 받지 않는다.
    expect(parseUpcomingCases({ dlt_lstprdPbancCorOfc: [
      { ...raw, userCsNo: '2026타경62408', auctnLstDvsCd: '04', realSt: '사용본거지 : 경기도 고양시 덕양구 통일로 1753' },
      { ...raw, userCsNo: '2026타경9', auctnLstDvsCd: '07' }, { ...raw, userCsNo: '2026타경10', auctnLstDvsCd: null },
      { ...raw, userCsNo: '2026타경11', auctnLstDvsCd: '02' },
    ] })?.map((c) => c.caseNo)).toEqual(['2026타경11']);
    expect(parseUpcomingCases({ ipcheck: true, dlt_lstprdPbancCorOfc: [] })).toEqual([]);
    expect(parseUpcomingCases({ ipcheck: true })).toBeNull();
    // 차단 응답은 빈 목록이 딸려 와도 "사건 없음"이 아니다.
    expect(parseUpcomingCases({ ipcheck: false, dlt_lstprdPbancCorOfc: [] })).toBeNull();
    expect(parseUpcomingCases({ ipcheck: false, dlt_lstprdPbancCorOfc: [raw] })).toBeNull();
    expect(parseUpcomingCases({ dlt_lstprdPbancCorOfc: null })).toBeNull();
    expect(parseUpcomingCases(null)).toBeNull();
  });
});

describe('parseCourtDepts', () => {
  it('관리자 계와 빈 코드·중복을 빼고, 형식이 다르면 null', () => {
    expect(parseCourtDepts({ data: { cortOfcDeptLst: [
      { name: '경매1계', code: '1001', value: '경매1계' }, { name: '경매3-1계', code: 1013 }, { name: '관리자', code: '1099' },
      { name: '경매1계', code: '1001' }, { name: '', code: '1002' }, { name: '경매9계', code: null },
    ] } })).toEqual([{ code: '1001', name: '경매1계' }, { code: '1013', name: '경매3-1계' }]);
    expect(parseCourtDepts({ data: {} })).toBeNull();
    expect(parseCourtDepts({ data: { cortOfcDeptLst: [] } })).toEqual([]);
    expect(parseCourtDepts({ data: { ipcheck: false, cortOfcDeptLst: [] } })).toBeNull();
    expect(parseCourtDepts({ data: { ipcheck: true, cortOfcDeptLst: [{ name: '경매1계', code: '1001' }] } })).toEqual([{ code: '1001', name: '경매1계' }]);
  });
});

describe('runUpcomingSweep', () => {
  const court = (n: number, estimatedRequests = 3): UpcomingCourt => ({ court: `법원${n}`, cortOfcCd: `B00000${n}`, estimatedRequests });
  const deptsOf = (n: number) => ({ data: { cortOfcDeptLst: Array.from({ length: n }, (_, i) => ({ code: `100${i + 1}`, name: `경매${i + 1}계` })) } });
  const casesOf = (...nos: number[]) => ({ data: { ipcheck: true, dlt_lstprdPbancCorOfc: nos.map((no) => ({
    userCsNo: `2026타경${no}`, adongSdNm: '서울특별시', adongSggNm: '은평구', adongEmdNm: '신사동', rprsLtnoAddr: String(no), cortAuctnJdbnNm: null, auctnLstDvsCd: '03', realSt: `서울특별시 은평구 신사동 ${no}`,
  })) } });
  const blockedRes = { data: { ipcheck: false, dlt_lstprdPbancCorOfc: null } };

  function harness(depts: Record<string, unknown | Error>, cases: Record<string, unknown | Error>) {
    const log: string[] = [];
    const sent: string[] = [];
    let pauses = 0;
    const run = (courts: UpcomingCourt[], limit: number) => runUpcomingSweep(
      courts, limit,
      {
        depts: async (c) => { sent.push(`${c.court}:계`); const r = depts[c.court]; if (r instanceof Error) throw r; return r; },
        cases: async (c, code) => { sent.push(`${c.court}:${code}`); const r = cases[`${c.court}:${code}`]; if (r instanceof Error) throw r; return r; },
        pause: async () => { pauses += 1; },
      },
      async (c, deptCount, list) => { log.push(`ok ${c.court} 계${deptCount} ${list.map((x) => `${x.caseNo}/${x.dept}`).join(',')}`); },
      async (c, message, deptCount) => { log.push(`fail ${c.court} ${message} 계${deptCount}`); },
    );
    return { run, log, sent, pauses: () => pauses };
  }

  it('법원마다 담당계 목록 1건 + 담당계마다 1건을 보내고, 같은 사건은 한 번만 남긴다', async () => {
    const h = harness(
      { 법원1: deptsOf(2), 법원2: deptsOf(1) },
      { '법원1:1001': casesOf(1, 2), '법원1:1002': casesOf(2, 3), '법원2:1001': casesOf() },
    );
    expect(await h.run([court(1), court(2, 2)], 60)).toBe(5);
    expect(h.sent).toEqual(['법원1:계', '법원1:1001', '법원1:1002', '법원2:계', '법원2:1001']);
    expect(h.pauses()).toBe(5);
    expect(h.log).toEqual([
      'ok 법원1 계2 2026타경1/경매1계,2026타경2/경매2계,2026타경3/경매2계',
      'ok 법원2 계1 ',
    ]);
  });

  it('어림한 요청 수가 남은 상한을 넘으면 그 법원은 시작하지 않는다', async () => {
    const h = harness({ 법원1: deptsOf(2), 법원2: deptsOf(2) }, { '법원1:1001': casesOf(1), '법원1:1002': casesOf(2) });
    expect(await h.run([court(1), court(2)], 5)).toBe(3);
    expect(h.sent).toHaveLength(3);
    expect(h.log).toEqual(['ok 법원1 계2 2026타경1/경매1계,2026타경2/경매2계']);
  });

  it('어림이 상한 전체보다 큰 법원은 요청 없이 실패로만 남기고, 뒤의 작은 법원은 훑는다', async () => {
    const h = harness({ 법원1: deptsOf(18), 법원2: deptsOf(1), 법원3: deptsOf(1) }, { '법원2:1001': casesOf(7), '법원3:1001': casesOf(8) });
    expect(await h.run([court(1, 19), court(2, 2), court(3, 2)], 15)).toBe(4);
    expect(h.sent).toEqual(['법원2:계', '법원2:1001', '법원3:계', '법원3:1001']);
    expect(h.log).toEqual([
      'fail 법원1 요청 상한(15건)보다 큰 법원이라 건너뜀(어림 19건) 계null',
      'ok 법원2 계1 2026타경7/경매1계',
      'ok 법원3 계1 2026타경8/경매1계',
    ]);
    // 건너뛴 법원은 연속 실패로 세지 않는다.
    const all = harness({}, {});
    expect(await all.run([court(1, 19), court(2, 20), court(3, 21)], 15)).toBe(0);
    expect(all.sent).toEqual([]);
    expect(all.log).toHaveLength(3);
  });

  it('담당계가 어림보다 많아 상한을 넘으면 담당계 수만 남기고 멈춘다', async () => {
    const h = harness({ 법원1: deptsOf(9), 법원2: deptsOf(1) }, {});
    expect(await h.run([court(1, 3), court(2, 2)], 6)).toBe(1);
    expect(h.sent).toEqual(['법원1:계']);
    expect(h.log).toEqual(['fail 법원1 요청 상한이 모자라 미룸(담당계 9곳) 계9']);
  });

  it('담당계 하나라도 실패하면 그 법원은 저장하지 않고 다음 법원으로 간다', async () => {
    const h = harness(
      { 법원1: deptsOf(2), 법원2: deptsOf(1) },
      { '법원1:1001': casesOf(1), '법원1:1002': { data: { ipcheck: true } }, '법원2:1001': casesOf(7) },
    );
    expect(await h.run([court(1), court(2, 2)], 60)).toBe(5);
    expect(h.log).toEqual(['fail 법원1 경매2계 응답에 공고 목록이 없음 계2', 'ok 법원2 계1 2026타경7/경매1계']);
  });

  it('차단 응답이면 그 법원을 실패로 남기고 즉시 멈춘다', async () => {
    const h = harness({ 법원1: deptsOf(2), 법원2: deptsOf(1) }, { '법원1:1001': casesOf(1), '법원1:1002': blockedRes });
    await expect(h.run([court(1), court(2, 2)], 60)).rejects.toBeInstanceOf(CourtAuctionBlockedError);
    expect(h.sent).toEqual(['법원1:계', '법원1:1001', '법원1:1002']);
    expect(h.log).toEqual(['fail 법원1 IP 차단(ipcheck=false) 계2']);
  });

  it('요청이 차단 오류를 던져도 같은 방식으로 멈춘다', async () => {
    const h = harness({ 법원1: new CourtAuctionBlockedError() }, {});
    await expect(h.run([court(1), court(2)], 60)).rejects.toBeInstanceOf(CourtAuctionBlockedError);
    expect(h.log).toEqual(['fail 법원1 IP 차단(ipcheck=false) 계null']);
  });

  it('법원 2곳이 연속으로 실패하면 남은 법원을 요청하지 않는다', async () => {
    const h = harness({ 법원1: new Error('HTTP 500'), 법원2: { data: {} }, 법원3: deptsOf(1) }, { '법원3:1001': casesOf(1) });
    await expect(h.run([court(1), court(2), court(3)], 60)).rejects.toThrow('법원 2곳 연속 실패');
    expect(h.sent).toEqual(['법원1:계', '법원2:계']);
    expect(h.log).toEqual(['fail 법원1 HTTP 500 계null', 'fail 법원2 담당계 목록이 없음 계null']);
  });

  it('성공이 끼면 연속 실패 수를 다시 센다', async () => {
    const h = harness(
      { 법원1: new Error('HTTP 500'), 법원2: deptsOf(1), 법원3: new Error('HTTP 500'), 법원4: deptsOf(1) },
      { '법원2:1001': casesOf(1), '법원4:1001': casesOf(2) },
    );
    expect(await h.run([court(1), court(2), court(3), court(4)], 60)).toBe(6);
    expect(h.log.filter((l) => l.startsWith('ok'))).toHaveLength(2);
  });
});
