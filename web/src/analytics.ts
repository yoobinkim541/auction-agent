// 운영 허브(hub.ybkim.pe.kr) 연결 — 방문·체류·재방문은 허브의 t.js 가 직접 세고, 여기서는 화면 전환 같은 이름 붙은 이벤트만 보낸다.
// 주소가 바뀌지 않는 한 화면 앱이라 경로별 조회 대신 이벤트 이름(page_today 등)으로 어느 화면을 봤는지 남긴다.
// 사건번호·주소·검색어 같은 매물 내용은 보내지 않는다. 방문자 구분값은 t.js 가 브라우저 localStorage 에 만든 임의 값이다.
const HUB_TRACKER = 'https://hub.ybkim.pe.kr/t.js';
const HUB_SITE = 'gyeongmae';

type HubEvent = [name: string, props?: Record<string, string | number | boolean>];

declare global {
  interface Window {
    /** t.js 가 뜨기 전에는 배열(대기열)이고, 뜬 뒤에는 t.js 가 push 를 바로 보내기로 바꾼다. */
    ybkq?: { push(item: HubEvent): unknown };
  }
}

/** 운영 빌드에서만 켠다 — 개발 서버·테스트 방문이 지표에 섞이지 않게. */
export function initAnalytics(enabled: boolean = import.meta.env.PROD): void {
  if (!enabled || window.ybkq) return;
  window.ybkq = [];
  const script = document.createElement('script');
  script.src = HUB_TRACKER;
  script.async = true;
  script.dataset.site = HUB_SITE;
  document.head.append(script);
}

/** 이름은 허브가 소문자·숫자·밑줄만 받는다. 켜지지 않았으면 아무 일도 하지 않는다. */
export function track(name: string, props?: HubEvent[1]): void {
  window.ybkq?.push(props ? [name, props] : [name]);
}
