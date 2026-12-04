import { describe, expect, it } from 'vitest';
import { classifyZone, jibunQuery, pickZones, pnuMatchesLot, renamedQuery, sameLot, stagePhase, zoneRelation } from './zones.ts';

describe('shared/zones — 지정 분류', () => {
  it('확인한 코드는 코드로, 모르는 코드는 이름으로 가른다', () => {
    expect(classifyZone('UDT100', '정비구역')).toBe('redevelopment');
    expect(classifyZone('UDA100', '재정비촉진지구')).toBe('promotion');
    expect(classifyZone('UDK200', '소규모주택정비 관리지역')).toBe('small');
    expect(classifyZone('UDK300', '소규모주택정비사업의 사업시행구역')).toBe('small');
    expect(classifyZone('UDS100', '주거환경개선지구')).toBe('improvement');
    expect(classifyZone('UBX200', '도시재생 활성화 계획이 수립된 도시재생 활성화 지역')).toBe('regeneration');
    expect(classifyZone('ZZZ999', '정비예정구역')).toBe('planned');
    expect(classifyZone('ZZZ998', '주택재개발정비구역')).toBe('redevelopment');
    expect(classifyZone('ZZZ997', '재정비촉진구역')).toBe('promotion');
  });

  it('이름이 비슷해도 정비사업이 아닌 지정은 고르지 않는다', () => {
    for (const [code, name] of [
      ['UII100', '도시교통정비지역'], ['UDP100', '택지개발지구'], ['UDW100', '도시개발구역'], ['UHG200', '벤처기업육성촉진지구'],
      ['UQP130', '리모델링지구'], ['UQQ300', '지구단위계획구역'], ['UBA100', '과밀억제권역'], ['UHA700', '재생사업지구'],
      ['UDX100', '건축허가·착공제한지역'], ['UQN110', '주거개발진흥지구'],
    ] as const) expect(classifyZone(code, name), name).toBeNull();
  });

  it('관계 코드', () => {
    expect([zoneRelation('1'), zoneRelation('2'), zoneRelation('3'), zoneRelation('9'), zoneRelation('')]).toEqual(['inside', 'partial', 'adjacent', null, null]);
  });

  it('정비사업 지정만 남기고, 같은 지정은 더 깊이 걸친 관계 하나로 합치고, 안쪽 지정을 앞에 둔다', () => {
    expect(pickZones([
      { code: 'UQA122', name: '제2종일반주거지역', conflictCode: '1' },
      { code: 'UDA100', name: '재정비촉진지구', conflictCode: '3' },
      { code: 'UDT100', name: '정비구역', conflictCode: '3' },
      { code: 'UDT100', name: '정비구역', conflictCode: '1' },
      { code: 'UDK200', name: '소규모주택정비 관리지역', conflictCode: '2' },
      { code: 'UII100', name: '도시교통정비지역', conflictCode: '1' },
      { code: 'UDS100', name: '주거환경개선지구', conflictCode: '7' },
    ])).toEqual([
      { code: 'UDT100', name: '정비구역', kind: 'redevelopment', relation: 'inside' },
      { code: 'UDK200', name: '소규모주택정비 관리지역', kind: 'small', relation: 'partial' },
      { code: 'UDA100', name: '재정비촉진지구', kind: 'promotion', relation: 'adjacent' },
    ]);
    expect(pickZones([])).toEqual([]);
  });
});

describe('shared/zones — 지번', () => {
  it('매물 주소에서 지번까지만 자르고 PNU 뒤 9자리를 만든다', () => {
    expect(jibunQuery('경기도 파주시 야당동 198-2 가림빌라 212동 2층202호')).toEqual({ query: '경기도 파주시 야당동 198-2', lotCode: '101980002' });
    expect(jibunQuery('서울특별시 은평구  갈현동 300')).toEqual({ query: '서울특별시 은평구 갈현동 300', lotCode: '103000000' });
    expect(jibunQuery('경기도 양평군 양서면 목왕리 산 12-3 외 2필지')).toEqual({ query: '경기도 양평군 양서면 목왕리 산 12-3', lotCode: '200120003' });
    expect(jibunQuery('경기도 양평군 양서면 목왕리 산12')).toEqual({ query: '경기도 양평군 양서면 목왕리 산 12', lotCode: '200120000' });
    expect(jibunQuery('서울특별시 성동구 성수동1가 13-207 101동 302호')).toEqual({ query: '서울특별시 성동구 성수동1가 13-207', lotCode: '100130207' });
    expect(jibunQuery('서울특별시 중구 을지로6가 18-21 5층')).toEqual({ query: '서울특별시 중구 을지로6가 18-21', lotCode: '100180021' });
    expect(jibunQuery('경기도 파주시 문산읍 당동리 135-4')).toEqual({ query: '경기도 파주시 문산읍 당동리 135-4', lotCode: '101350004' });
  });

  it('도로명 주소·지번 없는 주소·부동산이 아닌 주소는 null', () => {
    expect(jibunQuery('경기도 고양시 덕양구 권율대로 726, 1405동 1403호 (원흥동, 삼송마을14단지아파트)')).toBeNull();
    expect(jibunQuery('사용본거지 : 경기도 고양시 덕양구 원흥동 12')).toBeNull();
    expect(jibunQuery('서울특별시 은평구 갈현동')).toBeNull();
    expect(jibunQuery('서울특별시 은평구 갈현동 12345')).toBeNull();
    expect(jibunQuery('')).toBeNull();
  });

  it('이름이 바뀐 자치구만 자치구를 뺀 검색어를 만든다', () => {
    expect(renamedQuery('인천광역시 서구 가좌동 144-28')).toEqual({ query: '인천광역시 가좌동 144-28', districts: ['서해구', '검단구'] });
    expect(renamedQuery('인천광역시 중구 운서동 3092-7')).toEqual({ query: '인천광역시 운서동 3092-7', districts: ['제물포구', '영종구'] });
    expect(renamedQuery('인천광역시 남구 문학동 340-6')?.districts).toEqual(['미추홀구']);
    expect(renamedQuery('인천광역시 연수구 선학동 1')).toBeNull();
    expect(renamedQuery('서울특별시 중구 을지로6가 18-21')).toBeNull();
    expect(renamedQuery('대구광역시 서구 평리동 1')).toBeNull();
  });

  it('검색 결과가 다른 필지로 보정됐으면 받지 않는다', () => {
    expect(pnuMatchesLot('1138010400103000000', '103000000')).toBe(true);
    expect(pnuMatchesLot('1138010400103000001', '103000000')).toBe(false);
    expect(pnuMatchesLot('1138010400203000000', '103000000')).toBe(false);
    expect(pnuMatchesLot('11380104001030000', '103000000')).toBe(false);
  });

  it('사업장 대표지번과 매물 지번이 같은지 숫자 경계까지 본다', () => {
    expect(sameLot('서울특별시 강남구 개포동 138 개포주공 3동 101호', '개포동 138')).toBe(true);
    expect(sameLot('서울특별시 강남구 개포동 1380', '개포동 138')).toBe(false);
    expect(sameLot('서울특별시 강남구 개포동 138-2', '개포동 138')).toBe(false);
    expect(sameLot('서울특별시 강남구 신개포동 138', '개포동 138')).toBe(false);
    expect(sameLot('서울특별시 서대문구 홍제동 326-5', '홍제동  326-5')).toBe(true);
    expect(sameLot('서울특별시 서대문구 홍제동 326-5', '홍제동')).toBe(false);
    expect(sameLot('서울특별시 서대문구 홍제동 326-5', '')).toBe(false);
  });
});

describe('shared/zones — 진행단계 묶음', () => {
  it('서울시 정보몽땅의 진행단계 문구를 묶는다', () => {
    const cases: [string, string | null][] = [
      ['정비계획 수립', 'planning'], ['정비구역지정', 'planning'], ['안전진단(1차)', 'planning'], ['도시계획심의', 'planning'],
      ['추진위원회승인', 'association'], ['조합설립인가', 'association'], ['조합원 모집신고', 'association'], ['조합창립총회', 'association'], ['추진위구성', 'association'],
      ['사업시행인가', 'approval'], ['사업계획승인', 'approval'], ['지구단위계획수립/건축심의/교통심의', 'approval'], ['시공사 선정', 'approval'],
      ['관리처분인가', 'disposal'],
      ['철거', 'construction'], ['착공', 'construction'], ['철거 및 착공', 'construction'], ['분양', 'construction'], ['조합원 동 호수 추첨, 일반분양', 'construction'],
      ['준공인가', 'finished'], ['부분준공인가', 'finished'], ['이전고시', 'finished'], ['조합해산', 'finished'], ['조합청산', 'finished'], ['청산 및 조합해산', 'finished'],
      ['', null], ['기타', null],
    ];
    for (const [stage, phase] of cases) expect(stagePhase(stage), stage).toBe(phase);
  });
});
