-- gyeongmae-agent 자체호스팅 PostgreSQL 스키마 (Supabase 미사용)
-- Spring Boot 앱이 유일한 DB 클라이언트이므로 RLS는 사용하지 않는다(앱이 접근 통제).
-- 적용: psql -d gyeongmae -f db/schema.sql

create extension if not exists vector;

-- 매물 마스터
create table if not exists gm_listings (
  id            bigint generated always as identity primary key,
  case_no       text not null,
  item_no       text not null default '1', -- NULL이면 유니크 키가 중복을 허용한다 → 기본 물건번호 '1'
  court         text not null,             -- 법원명(담당계 표기 아님). 사건번호는 법원마다 따로 매겨져 식별 키에 들어간다
  address       text not null,
  road_address  text,
  lat           double precision,
  lng           double precision,
  property_type text not null check (property_type in
                  ('apartment','villa','officetel','house','land','commercial','other')),
  appraisal_value bigint,
  min_bid_price   bigint,
  min_bid_ratio   numeric,
  fail_count      int default 0,
  sale_date       date,
  demand_deadline date,
  area_m2         numeric,
  building_area_m2 numeric,
  is_collective_building boolean default false,
  inq_cnt       int,  -- 조회수(경쟁 신호)
  interest_cnt  int,  -- 관심물건 등록수(경쟁 신호)
  is_favorite   boolean default false,
  source        text not null check (source in ('deonakchal','courtauction')),
  source_url    text,
  raw_json      jsonb,
  crawled_at    timestamptz not null default now(),
  constraint gm_listings_court_case_item_source_key unique (court, case_no, item_no, source)
);
create index if not exists gm_listings_type_sale_idx on gm_listings (property_type, sale_date);
create index if not exists gm_listings_case_item_idx on gm_listings (case_no, item_no);

create table if not exists gm_listing_docs (
  id          bigint generated always as identity primary key,
  listing_id  bigint references gm_listings(id) on delete cascade,
  doc_type    text not null check (doc_type in
                ('rights_summary','registry_summary','sale_statement',
                 'survey_report','appraisal_report','site_metrics','registry_pdf')),
  parsed_json jsonb,
  pdf_path    text,
  created_at  timestamptz not null default now()
);
create index if not exists gm_listing_docs_listing_idx on gm_listing_docs (listing_id);
-- 목록 API의 더낙찰 확인 링크 조회용. 조건 없는 listing_idx 로는 행마다 문서 본문(parsed_json)을 풀어 걸러야 해 느리다.
create index if not exists gm_listing_docs_deonak_url_idx on gm_listing_docs (listing_id, created_at desc)
  where (parsed_json->>'source') = 'deonakchal' and (parsed_json->>'sourceUrl') is not null;

create table if not exists gm_rights_analysis (
  id              bigint generated always as identity primary key,
  listing_id      bigint references gm_listings(id) on delete cascade,
  malso_basis     jsonb,
  classified      jsonb,
  tenants         jsonb,
  distribution    jsonb,
  assumed_amount  bigint default 0,
  assumed_breakdown jsonb,
  max_safe_bid    bigint,
  red_flags       jsonb,
  risk_grade      text check (risk_grade in ('clean','caution','risky','review_required')),
  is_clean        boolean default false,
  citations       jsonb,
  warnings        jsonb,
  engine_version  text,
  model_version   text,
  analyzed_at     timestamptz not null default now(),
  unique (listing_id)
);

create table if not exists gm_location_analysis (
  id            bigint generated always as identity primary key,
  listing_id    bigint references gm_listings(id) on delete cascade,
  market_price  bigint,
  comps         jsonb,
  market_confidence text,
  comp_basis    text,
  safety_margin numeric,
  transit       jsonb,
  schools       jsonb,
  amenities     jsonb,
  dev_signals   jsonb,
  expected_bid_price bigint,        -- 예상낙찰가(감정가×낙찰가율)
  expected_bid_basis text,
  acquisition_cost   jsonb,         -- 총취득비용 내역 + 진짜 안전마진
  site_comps         jsonb,         -- 사이트 동일건물 실거래
  sale_rounds        jsonb,         -- 매각기일 차수표
  building           jsonb,         -- 건축물 표제부
  land_use_flags     jsonb,         -- 토지이용 규제 flags
  admin_offices      jsonb,         -- 관할 행정기관
  report             jsonb,         -- 매물별 보고서 + 입찰 전 체크리스트
  photos             jsonb,         -- 매물 사진 URL
  income             jsonb,         -- 임대수익·출구 분석
  eviction           jsonb,         -- 명도 난이도 분석
  analyzed_at   timestamptz not null default now(),
  unique (listing_id)
);



create table if not exists gm_listing_photos (
  id           bigint generated always as identity primary key,
  listing_id   bigint references gm_listings(id) on delete cascade,
  case_no      text not null,
  item_no      text not null default '1',
  source       text not null default 'courtauction',
  source_url   text not null,
  cache_path   text not null,
  public_url   text not null,
  content_hash text not null,
  status       text not null default 'active' check (status in ('active','deleted','failed')),
  delete_reason text,
  captured_at  timestamptz not null default now(),
  deleted_at   timestamptz,
  unique (listing_id, content_hash)
);
create index if not exists idx_gm_listing_photos_listing_active on gm_listing_photos (listing_id, status);
create index if not exists idx_gm_listing_photos_case_item on gm_listing_photos (case_no, item_no, status);

create table if not exists gm_scores (
  id                  bigint generated always as identity primary key,
  listing_id          bigint references gm_listings(id) on delete cascade,
  safety_margin_score numeric,
  clean_rights_score  numeric,
  total_score         numeric,
  passed_filter       boolean default false,
  reason              text,
  scored_at           timestamptz not null default now(),
  unique (listing_id)
);
create index if not exists gm_scores_total_idx on gm_scores (passed_filter, total_score desc);

-- 법률 RAG 코퍼스 (임베딩 1536차원)
create table if not exists gm_legal_chunks (
  id          bigint generated always as identity primary key,
  source      text not null check (source in ('law','precedent')),
  law_name    text,
  article     text,
  content     text not null,
  embedding   vector(1536),
  content_tsv tsvector generated always as (
                to_tsvector('simple',
                  coalesce(law_name,'') || ' ' || coalesce(article,'') || ' ' || coalesce(content,''))
              ) stored,
  created_at  timestamptz not null default now()
);
create index if not exists gm_legal_chunks_embedding_idx on gm_legal_chunks using hnsw (embedding vector_cosine_ops);
create index if not exists gm_legal_chunks_tsv_idx on gm_legal_chunks using gin (content_tsv);

create or replace function match_legal_chunks(
  query_embedding vector(1536),
  query_text      text default '',
  match_count     int default 8
)
returns table (id bigint, source text, law_name text, article text, content text, similarity float)
language sql stable as $$
  select c.id, c.source, c.law_name, c.article, c.content,
         1 - (c.embedding <=> query_embedding) as similarity
  from gm_legal_chunks c
  where query_text = '' or c.content_tsv @@ websearch_to_tsquery('simple', query_text)
     or c.embedding is not null
  order by c.embedding <=> query_embedding
  limit match_count;
$$;

-- 모의경매 정답 사건 (평가셋 + 사례 RAG)
create table if not exists gm_solved_cases (
  id            bigint generated always as identity primary key,
  case_no       text,
  source        text not null,
  input_json    jsonb not null,
  expected_json jsonb not null,
  note          text,
  embedding     vector(1536),
  created_at    timestamptz not null default now(),
  unique (source, case_no)
);
create index if not exists gm_solved_cases_embedding_idx on gm_solved_cases using hnsw (embedding vector_cosine_ops);

-- 크롤 실행 로그
create table if not exists gm_crawl_runs (
  id         bigint generated always as identity primary key,
  source     text not null,
  region     text,
  n_found    int default 0,
  n_new      int default 0,
  status     text not null default 'running' check (status in ('running','ok','error','blocked')),
  error      text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists gm_crawl_runs_started_idx on gm_crawl_runs (source, started_at desc);

-- 국토부(MOLIT) 실거래 원자료 영구 캐시 — 법정동·월 단위. 개발계정 일일쿼터 소진 방지.
-- 과거 월의 신고는 사실상 불변 → 한 번 받으면 재호출 없이 income/시세 분석 재실행 가능.
create table if not exists gm_molit_cache (
  ep         text not null,           -- 엔드포인트(예: RTMSDataSvcRHRent)
  lawd_cd    text not null,           -- 법정동코드 앞 5자리(시군구)
  ym         text not null,           -- 거래년월(YYYYMM)
  items      jsonb not null default '[]'::jsonb,
  n          int not null default 0,
  fetched_at timestamptz not null default now(),
  primary key (ep, lawd_cd, ym)
);

-- 공시가격·개별공시지가·건축물대장 조회 캐시. 후보가 없거나 동호가 안 좁혀진 실패도 적재해 매일 재호출하지 않는다.
-- payload null = 조회했으나 확정 불가. 분석 코드가 테이블을 없으면 만든다.
create table if not exists gm_public_record_cache (
  kind       text not null,          -- geocode | building | apartment | house | gongsijiga | poi
  cache_key  text not null,
  payload    jsonb,
  fetched_at timestamptz not null default now(),
  primary key (kind, cache_key)
);

-- 현장 임장 체크리스트 — 사용자가 직접 체크/메모하는 데이터.
-- 주의: report(gm_location_analysis.report)는 매일 재분석 시 덮어쓰이므로 사용자 입력은 여기 별도 보관.
-- item_key = 발품 체크리스트 항목 라벨(매물별 고유·안정적). 재분석돼도 라벨이 같으면 메모 유지.
create table if not exists gm_fieldwork_notes (
  listing_id bigint not null references gm_listings(id) on delete cascade,
  item_key   text not null,                       -- 체크리스트 항목 식별자(라벨)
  checked    boolean not null default false,      -- 현장 확인 완료 여부
  note       text not null default '',            -- 현장 메모
  updated_at timestamptz not null default now(),
  primary key (listing_id, item_key)
);

-- 낙찰 후 관리(매물별 1건) — 기한 타임라인은 shared/post-win.ts 가 이 날짜들로 계산한다.
create table if not exists gm_post_win (
  listing_id     bigint primary key references gm_listings(id) on delete cascade,
  won_on         date not null,                      -- 매각기일(낙찰일)
  winning_bid    bigint not null check (winning_bid > 0),
  balance_due_on date,                               -- 법원 대금지급기한 통지서 날짜(없으면 추정)
  paid_on        date,                               -- 잔금 납부일(취득세·인도명령 기한의 기준)
  checklist      jsonb not null default '{}'::jsonb, -- {항목키: true}
  note           text not null default '',
  updated_at     timestamptz not null default now()
);

-- 온비드 공매 물건(차세대 온비드 부동산 물건목록 API, data.go.kr 15157207) — 공매조건(회차)별 1행.
-- 법원경매와 절차가 달라(인도명령 없음·명도책임 공고별) gm_listings·정밀 평가와 섞지 않고 따로 보여 준다.
-- 목록에서 사라진 물건은 지우지 않고 last_seen_at 으로 거른다(scripts/crawl-onbid.ts).
create table if not exists gm_onbid_items (
  cltr_mng_no     text not null,          -- 물건관리번호
  pbct_cdtn_no    bigint not null,        -- 공매조건번호(회차)
  onbid_cltr_no   bigint not null,
  pbanc_no        bigint not null,        -- 온비드 공고번호
  pbct_no         bigint not null,        -- 공매번호
  prpt_div_cd     text not null,          -- 재산유형코드(0007 압류재산 등) — 상세 링크에 쓴다
  prpt_div        text not null,          -- 재산유형명
  name            text not null,          -- 물건명(대개 소재지)
  sido            text not null,
  sgg             text,
  emd             text,
  usage_mid       text,                   -- 용도 중분류(주거용건물·토지 …)
  usage_small     text,                   -- 용도 소분류(아파트·다세대주택 …)
  property_type   text not null check (property_type in
                    ('apartment','villa','officetel','house','land','commercial','other')),
  appraisal_value bigint,
  min_bid_price   bigint,                 -- 비공개면 NULL
  fail_count      int not null default 0,
  bid_round       text,
  bid_begin_at    timestamptz,
  bid_end_at      timestamptz,
  status          text,                   -- 입찰준비중 등
  private_contract boolean not null default false, -- 수의계약 가능
  share_sale      boolean not null default false,  -- 지분 물건
  bundle_sale     boolean not null default false,  -- 일괄 입찰
  eviction_by     text,                   -- 명도책임(매수인·매도인 …)
  land_m2         numeric,
  building_m2     numeric,
  org_name        text,                   -- 의뢰·공고 기관
  raw_json        jsonb not null,
  first_seen_at   timestamptz not null default now(),
  last_seen_at    timestamptz not null default now(),
  primary key (cltr_mng_no, pbct_cdtn_no)
);
create index if not exists gm_onbid_items_seen_idx on gm_onbid_items (last_seen_at, bid_end_at);

-- 온비드 공매 입찰결과(차세대 온비드 물건 입찰결과목록 API, data.go.kr 15157252) — 개찰된 공매조건별 1행.
create table if not exists gm_onbid_results (
  cltr_mng_no     text not null,
  pbct_cdtn_no    bigint not null,
  name            text not null,
  sido            text not null,          -- 수집할 때 건 시도 필터(응답에는 시도 칸이 없다)
  usage_mid       text,
  usage_small     text,
  property_type   text not null check (property_type in
                    ('apartment','villa','officetel','house','land','commercial','other')),
  prpt_div        text not null,
  appraisal_value bigint,
  min_bid_price   bigint,
  opened_at       timestamptz not null,   -- 개찰일시
  status          text not null,          -- 낙찰·유찰·수의계약가능·입찰마감·취소
  winning_bid     bigint,
  valid_bidders   int,
  raw_json        jsonb not null,
  crawled_at      timestamptz not null default now(),
  primary key (cltr_mng_no, pbct_cdtn_no)
);
create index if not exists gm_onbid_results_opened_idx on gm_onbid_results (opened_at);

-- 온비드 공매 물건 상세(15157247)·입찰정보(15157251) — 공매조건별 1행. 정규화한 모양(shared/onbid-detail.ts)만 담고
-- 원본 응답은 저장하지 않는다(사람 이름이 들어 있어 가린 뒤 저장). *_fetched_at 은 있는데 jsonb 가 NULL 이면 온비드가 자료를 주지 않은 것.
create table if not exists gm_onbid_details (
  cltr_mng_no       text not null,
  pbct_cdtn_no      bigint not null,
  detail            jsonb,
  bid               jsonb,
  list_mdfcn_dt     text,                  -- 받을 때 물건목록의 최종수정일시(바뀌면 다시 받는다). 양쪽을 다 받았을 때만 적는다
  detail_fetched_at timestamptz,
  bid_fetched_at    timestamptz,
  primary key (cltr_mng_no, pbct_cdtn_no)
);

-- 신탁사 자체 공매 공고(누리집 게시판 첫 쪽의 제목·상태·게시일·원문 주소) — scripts/collect-trust-notices.ts.
create table if not exists gm_trust_notices (
  source        text not null check (source in ('woori','ktrust','koramco','hana')),
  key           text not null,             -- 게시글 고유번호
  title         text not null,
  status        text not null default '',
  posted_on     date,
  url           text not null,
  region        text not null check (region in ('서울','경기','인천','other')),  -- 제목에 처음 나오는 시도
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  primary key (source, key)
);
create index if not exists gm_trust_notices_posted_idx on gm_trust_notices (posted_on desc);

-- 실제 경매 결과(결과 피드백 학습 Phase 1) — 상세 gdsDspslDxdyLst 회차별 결과·낙찰가.
-- sold = dspslAmt>0(매각). 응찰자수는 이 엔드포인트 미제공(추후). 회차가 확정되며 upsert 갱신.
create table if not exists gm_auction_results (
  id          serial primary key,
  case_no     text not null,
  item_no     text not null default '1',
  court       text not null,
  dxdy_date   date not null,                       -- 기일
  kind_cd     text,                                -- auctnDxdyKndCd (01 매각기일 / 02 매각결정기일)
  result_cd   text,                                -- auctnDxdyRsltCd 원본(002=유찰 등)
  min_price   bigint,                              -- 해당 기일 최저매각가
  sold_amount bigint,                              -- 매각가(낙찰가)
  sold        boolean not null default false,
  captured_at timestamptz not null default now(),
  constraint gm_auction_results_court_case_item_dxdy_key unique (court, case_no, item_no, dxdy_date)
);
create index if not exists idx_gm_auction_results_date on gm_auction_results (dxdy_date);
create index if not exists gm_auction_results_case_item_idx on gm_auction_results (case_no, item_no);

create table if not exists gm_data_trust (
  listing_id bigint primary key references gm_listings(id) on delete cascade,
  status text not null check (status in ('trusted','hold','quarantined')),
  score int not null check (score between 0 and 100),
  reason_codes jsonb not null default '[]'::jsonb,
  checks jsonb not null default '{}'::jsonb,
  evaluator_version text not null,
  input_hash text not null,
  evaluated_at timestamptz not null default now()
);

create table if not exists gm_precision_evaluations (
  listing_id bigint primary key references gm_listings(id) on delete cascade,
  status text not null check (status in ('recommended','conditional','hold','rejected')),
  confidence text not null check (confidence in ('high','medium','low')),
  conservative_value bigint,
  recommended_bid bigint,
  hard_cap_bid bigint,
  reason_codes jsonb not null default '[]'::jsonb,
  strengths jsonb not null default '[]'::jsonb,
  risks jsonb not null default '[]'::jsonb,
  required_checks jsonb not null default '[]'::jsonb,
  evaluator_version text not null,
  input_hash text not null,
  evaluated_at timestamptz not null default now(),
  constraint gm_precision_recommended_bid_bounds check (
    status <> 'recommended'
    or (recommended_bid is not null and hard_cap_bid is not null and recommended_bid <= hard_cap_bid)
  )
);
create index if not exists gm_precision_evaluations_status_idx
  on gm_precision_evaluations (status, confidence, evaluated_at desc);

create table if not exists gm_decision_events (
  id bigint generated always as identity primary key,
  listing_id bigint not null references gm_listings(id) on delete cascade,
  decision text not null check (decision in ('reviewing','favorite','hold','fieldwork','bid_review','rejected')),
  reason_code text,
  note text not null default '',
  target_bid bigint,
  precision_snapshot jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists gm_decision_events_listing_created_idx
  on gm_decision_events (listing_id, created_at desc, id desc);

create or replace view gm_current_decisions as
  select distinct on (listing_id)
         id, listing_id, decision, reason_code, note, target_bid, precision_snapshot, created_at
    from gm_decision_events
   order by listing_id, created_at desc, id desc;

create or replace view gm_decision_preference_summary as
  with totals as (
    select count(*)::int as sample_size
      from gm_decision_events
  )
  select e.decision,
         e.reason_code,
         count(*)::int as event_count,
         totals.sample_size,
         (totals.sample_size >= 50) as eligible_for_personalization
    from gm_decision_events e
   cross join totals
   group by e.decision, e.reason_code, totals.sample_size;

create or replace view gm_precision_shortlist as
with eligible as (
  select
    l.id as listing_id,
    l.case_no,
    l.item_no,
    l.address,
    l.property_type,
    l.sale_date,
    l.min_bid_price,
    t.status as trust_status,
    r.assumed_amount,
    p.status,
    p.confidence,
    p.conservative_value,
    p.recommended_bid,
    p.hard_cap_bid,
    p.reason_codes,
    p.strengths,
    p.risks,
    p.required_checks,
    p.evaluator_version,
    p.evaluated_at,
    p.conservative_value - p.recommended_bid as conservative_margin,
    row_number() over (
      partition by l.court, l.case_no
      order by
        case p.confidence when 'high' then 3 when 'medium' then 2 else 1 end desc,
        p.conservative_value - p.recommended_bid desc nulls last,
        l.sale_date asc nulls last,
        l.id asc
    ) as case_rank
  from gm_precision_evaluations p
  join gm_listings l on l.id = p.listing_id
  join gm_data_trust t on t.listing_id = l.id
  join gm_rights_analysis r on r.listing_id = l.id
  join gm_location_analysis loc on loc.listing_id = l.id
  where p.status = 'recommended'
    and (l.sale_date is null or l.sale_date >= current_date)
    and t.status = 'trusted'
    and p.evaluated_at >= l.crawled_at
    and t.evaluated_at >= l.crawled_at
    and r.analyzed_at >= l.crawled_at
    and loc.analyzed_at >= l.crawled_at
    and r.assumed_amount = 0
    and coalesce(loc.report->>'recommendation', '') <> 'avoid'
    and p.hard_cap_bid >= l.min_bid_price
    and p.recommended_bid is not null
    and p.recommended_bid >= l.min_bid_price
    and p.recommended_bid <= p.hard_cap_bid
)
select
  listing_id, case_no, item_no, address, property_type, sale_date, min_bid_price,
  trust_status, assumed_amount, status, confidence, conservative_value, recommended_bid,
  hard_cap_bid, reason_codes, strengths, risks, required_checks, evaluator_version,
  evaluated_at, conservative_margin
from eligible
where case_rank = 1
order by
  case confidence when 'high' then 3 when 'medium' then 2 else 1 end desc,
  conservative_margin desc nulls last,
  sale_date asc nulls last,
  listing_id asc;

create table if not exists gm_outcome_trust (
  court text not null, case_no text not null, item_no text not null, sale_date date not null,
  status text not null check (status in ('trusted','hold','quarantined')),
  sold boolean not null default false,
  appraisal_value bigint,
  sold_amount bigint,
  sale_ratio numeric, reason_codes jsonb not null default '[]'::jsonb,
  checks jsonb not null default '{}'::jsonb, evaluator_version text not null,
  evaluated_at timestamptz not null default now(),
  primary key (court,case_no,item_no,sale_date)
);

-- 관심물건(★) 변동 감시 상태(발품절감 ②) — watch-favorites가 직전 상태와 diff 후 갱신.
create table if not exists gm_watch_state (
  listing_id    bigint primary key references gm_listings(id) on delete cascade,
  sale_date     date,
  min_bid_price bigint,
  fail_count    int,
  sold          boolean not null default false,   -- 매각됨 알림 1회만
  updated_at    timestamptz not null default now()
);

-- 문서(명세서·현황조사 등) 갱신 이력(발품절감 ⑤) — 크롤러가 재수집 시 내용 변화를 기록,
-- watch-favorites가 ★매물 것을 알림에 태우고 notified 마킹(중복 발송 방지).
create table if not exists gm_doc_changes (
  id          bigint generated always as identity primary key,
  listing_id  bigint references gm_listings(id) on delete cascade,
  case_no     text not null,
  doc_types   text,                               -- 변경된 문서 타입(쉼표 구분)
  changed_at  timestamptz not null default now(),
  notified    boolean not null default false
);
create index if not exists gm_doc_changes_pending_idx on gm_doc_changes (notified, listing_id);

-- 경쟁 열기 시계열 — 크롤 시 일별 관심수/조회수 스냅샷(현재값만 덮어쓰던 gm_listings 보완).
-- ★매물 관심 급증 알림(watch-favorites)·저경쟁 추세 신호용.
create table if not exists gm_competition_history (
  court         text not null,
  case_no       text not null,
  item_no       text not null default '1',
  captured_date date not null default current_date,
  inq_cnt       int,
  interest_cnt  int,
  primary key (court, case_no, item_no, captured_date)
);

-- 교차 보강(courtauction ↔ deonakchal): courtauction은 임차인 표를 못 파싱(명세서 PDF) → 명도판정 '점유관계 미상'.
-- deonakchal에서 사건번호로 조회한 임차인(대항력·확정일자·배당요구)을 여기 저장. analyze가 최우선으로 읽고(pipeline/run.ts),
-- courtauction 재크롤(gm_listing_docs 삭제)로 안 지워짐. found=false = 조회했으나 deonakchal에 없음(재시도 마커).
create table if not exists gm_deonak_tenants (
  listing_id  bigint primary key references gm_listings(id) on delete cascade,
  case_no     text not null,
  item_no     text not null default '1',
  tenants     jsonb not null default '[]'::jsonb,     -- Tenant[] (found=true일 때 채워짐)
  found       boolean not null default false,
  fetched_at  timestamptz not null default now()
);
create index if not exists gm_deonak_tenants_case_item_idx on gm_deonak_tenants (case_no, item_no);

-- 예측 스냅샷(Phase 0) — analyze가 점수를 덮어쓰므로, 매각 직전 예측을 동결해 사후 결과와 비교.
create table if not exists gm_prediction_snapshots (
  id             serial primary key,
  court          text not null,
  case_no        text not null,
  item_no        text not null default '1',
  sale_date      date,                             -- 이 예측이 겨눈 매각기일
  appraisal_value bigint,                           -- 스냅샷 당시 감정가(사후 listing 변경 격리)
  expected_bid   bigint,                           -- 예상낙찰가(loc.expected_bid_price)
  market_price   bigint,                           -- 추정시세
  min_bid_price  bigint,                           -- 스냅샷 시점 최저가
  total_score    int,
  passed_filter  boolean,
  recommendation text,
  true_margin    double precision,                 -- 진짜 안전마진
  max_safe_bid   bigint,                           -- 최대 안전 입찰가(스냅샷 시점)
  inq_cnt        int,
  interest_cnt   int,
  snapped_at     timestamptz not null default now(),
  constraint gm_prediction_snapshots_court_case_item_sale_key unique (court, case_no, item_no, sale_date)
);

-- 시점 고정 입력 스냅샷 — 매각 D-7·D-1(KST)에 한 번만 기록하고 덮어쓰지 않는다.
-- feature-v2 행만 입찰·비용·숏리스트·AVM 출처를 함께 얼린다. snapshot_version 이 비어 있는 과거 행은 승격하지 않고, 나중 모델로 메우지 않는다.
create table if not exists gm_feature_snapshots (
  court          text not null,
  case_no        text not null,
  item_no        text not null default '1',
  sale_date      date not null,                    -- 이 스냅샷이 겨눈 매각기일
  horizon_days   int not null check (horizon_days in (1, 7)),
  days_to_sale   int not null,                     -- 기록 시점의 실제 잔여 일수(KST). D-7 창에 늦게 들어오면 7보다 작다
  listing_id     bigint,
  property_type  text,
  appraisal_value bigint,
  min_bid_price  bigint,
  fail_count     int,
  area_m2        numeric,
  building_area_m2 numeric,
  is_collective_building boolean,
  inq_cnt        int,
  interest_cnt   int,
  listing_crawled_at timestamptz,
  risk_grade     text,
  assumed_amount bigint,
  max_safe_bid   bigint,
  has_opposition_tenant boolean,
  tenant_count   int,
  red_flag_count int,
  rights_analyzed_at timestamptz,
  market_price   bigint,
  market_confidence text,
  comp_basis     text,
  comp_count     int,
  expected_bid   bigint,
  safety_margin  numeric,
  true_margin    double precision,
  recommendation text,
  location_analyzed_at timestamptz,
  total_score    numeric,
  passed_filter  boolean,
  precision_status text,
  precision_confidence text,
  conservative_value bigint,
  recommended_bid bigint,
  hard_cap_bid   bigint,
  reason_codes   jsonb,
  trust_status   text,
  address        text,
  source         text,
  snapshot_version text,                  -- feature-v2. null 이면 과거 동결(승격 불가, 소급 채움 금지)
  observed_on    date,                    -- 동결 실행의 KST 날짜
  target_margin_pct numeric,              -- 평가기가 실제로 쓴 목표 마진. 설정값이 없으면 평가기 기본 0.15
  target_margin_source text,              -- configured | evaluator-default
  price_floor    bigint,                  -- 관측 시점 최저가. 이후 결과 최저가와 섞지 않는다
  shortlist_eligible boolean,             -- 동결 순간 listing_id 가 gm_precision_shortlist 에 있었는지(신선도 포함)
  comparison_eligible boolean,            -- 동결 순간 신뢰·권리·입찰 범위 게이트 통과(recommended·conditional). 순위 비교·섀도 학습 후보군
  precision_evaluator_version text,
  trust_score    int,
  trust_evaluator_version text,
  fixed_costs    bigint,                  -- 취득세+명도+채권+기타. 입찰가·인수금액은 제외. 비용 객체가 없으면 null
  acq_tax        bigint,
  acq_tax_rate_pct numeric,
  move_out_cost  bigint,
  bond_cost      bigint,
  etc_cost       bigint,
  cost_bid_price bigint,                  -- 얼린 취득세를 계산한 가정 낙찰가
  cost_bid_basis text,
  costs_captured boolean,                 -- v2 가 비용을 조회했으면 true. null 은 과거 행
  avm_value      bigint,
  avm_low        bigint,
  avm_high       bigint,
  avm_basis      text,
  avm_kind       text,
  avm_model_version text,                 -- 동결 순간 gm_avm_estimates.model_version. 나중 버전으로 다시 쓰지 않는다
  avm_as_of      date,
  avm_available  boolean,                 -- 추정 행이 있었으면 true. null 은 과거 행
  avm_building_comps int,
  avm_dong_comps int,
  snapped_at     timestamptz not null default now(),
  primary key (court, case_no, item_no, sale_date, horizon_days)
);
create index if not exists gm_feature_snapshots_observed_idx
  on gm_feature_snapshots (observed_on)
  where snapshot_version is not null;
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'gm_feature_snapshots_target_margin_pct'
       and conrelid = 'gm_feature_snapshots'::regclass
  ) then
    alter table gm_feature_snapshots
      add constraint gm_feature_snapshots_target_margin_pct
      check (target_margin_pct is null or (target_margin_pct >= 0 and target_margin_pct < 1));
  end if;
  if not exists (
    select 1 from pg_constraint
     where conname = 'gm_feature_snapshots_target_margin_source'
       and conrelid = 'gm_feature_snapshots'::regclass
  ) then
    alter table gm_feature_snapshots
      add constraint gm_feature_snapshots_target_margin_source
      check (target_margin_source is null or target_margin_source in ('configured', 'evaluator-default'));
  end if;
end
$$;


-- 매각 전 D-7/D-1 판단 확률. 같은 키는 한 번만 쓰고 나중 모델이 덮지 않는다.
-- 채점은 그날 동결된 feature-v2 입력만 쓴다. 매각 후 스냅샷이나 최신 목록으로 다시 채점하지 않는다.
create table if not exists gm_decision_probabilities (
  court          text not null,
  case_no        text not null,
  item_no        text not null default '1',
  sale_date      date not null,
  horizon_days   int not null check (horizon_days in (1, 7)),
  model_name     text not null,
  model_version  text not null,
  label_version  text not null,
  probability    double precision not null check (probability >= 0 and probability <= 1),
  feature_snapshot_hash text not null,
  feature_snapped_at timestamptz not null,
  scored_at      timestamptz not null default now(),
  primary key (court, case_no, item_no, sale_date, horizon_days, model_name, model_version)
);
create index if not exists gm_decision_probabilities_model_idx
  on gm_decision_probabilities (model_name, model_version, horizon_days, sale_date);

-- 시세 모델(AVM) 추정값 — 국토부 매매 실거래로 학습한 report-only 시세. 운영 시세(gm_location_analysis.market_price)와 별개.
-- as_of = 평가 기준일(매각 7일 전, 아직 멀었으면 실행일). 그날로부터 신고 지연 30일 이전 거래만 썼다.
-- as_of 가 매각 7일 전에 닿은 행은 다시 쓰지 않는다(ml:avm --rebuild 제외).
create table if not exists gm_avm_estimates (
  court          text not null,
  case_no        text not null,
  item_no        text not null default '1',
  sale_date      date not null,
  as_of          date not null,
  kind           text not null,                    -- apt | rh | offi
  value          bigint,                           -- null = 추정 불가(basis 참고)
  value_low      bigint,                           -- 80% 구간 하한
  value_high     bigint,
  basis          text not null,                    -- building_area | building | dong_area | dong | sgg_area | sgg | no_area | no_comps
  building_comps int not null default 0,           -- 같은 건물 12개월 거래 수
  dong_comps     int not null default 0,
  model_version  text not null,
  created_at     timestamptz not null default now(),
  primary key (court, case_no, item_no, sale_date)
);

-- 매각 후 실거래 시세 — 라벨(post-sale-margin-v3) 전용. 매각일 다음 날부터 180일 안의 같은 건물·같은 평형(±5%)
-- 매매를 대상 면적으로 환산한 중앙값. 창이 닫히고 신고 지연(30일)이 지난 뒤 한 번만 쓰고 덮지 않는다.
create table if not exists gm_post_sale_values (
  court          text not null,
  case_no        text not null,
  item_no        text not null default '1',
  sale_date      date not null,
  value          bigint,                           -- null = 창 안에 같은 건물·같은 평형 거래 없음
  confirms       int not null,                     -- 사용한 후속 거래 수(value 가 null 이면 0)
  window_days    int not null,
  method_version text not null,
  computed_at    timestamptz not null default now(),
  primary key (court, case_no, item_no, sale_date)
);

-- 라벨 데이터셋(Phase 2) — 예측 스냅샷 ⋈ 실제 결과 ⋈ 매물. 보정·서프라이즈 복기의 단일 소스.
-- matched=결과 매칭됨, sold/sold_amount=낙찰, residual=실제−예상, sale_ratio=낙찰가/감정가.
create or replace view gm_outcome_eval as
  with L as (
    select distinct on (court, case_no, item_no) court, case_no, item_no,
           property_type, address, appraisal_value
      from gm_listings order by court, case_no, item_no, crawled_at desc nulls last, id desc
  )
  select s.case_no, s.item_no, s.sale_date,
         l.property_type, s.court, l.address, coalesce(s.appraisal_value, l.appraisal_value) as appraisal_value,
         s.expected_bid, s.market_price, s.min_bid_price, s.total_score, s.passed_filter,
         s.recommendation, s.true_margin, s.max_safe_bid, s.inq_cnt, s.interest_cnt,
         r.sold, r.sold_amount, r.result_cd, r.min_price as result_min_price,
         (r.dxdy_date is not null) as matched,
         case when r.sold then r.sold_amount - s.expected_bid end as residual,
         case when r.sold and s.expected_bid > 0 then (r.sold_amount - s.expected_bid)::float8 / s.expected_bid end as residual_pct,
         case when r.sold and coalesce(s.appraisal_value, l.appraisal_value) > 0 then r.sold_amount::float8 / coalesce(s.appraisal_value, l.appraisal_value) end as sale_ratio,
         case when r.sold and s.max_safe_bid is not null then r.sold_amount <= s.max_safe_bid end as would_have_won_under_max_safe_bid,
         case when r.sold and s.market_price > 0 then (s.market_price - r.sold_amount)::float8 / s.market_price end as realized_bid_margin
    from gm_prediction_snapshots s
    join L l on l.court = s.court and l.case_no = s.case_no and l.item_no = s.item_no
    left join gm_auction_results r on r.court = s.court and r.case_no = s.case_no and r.item_no = s.item_no and r.dxdy_date = s.sale_date;

create or replace view gm_trusted_outcome_eval as
  select e.*
    from gm_outcome_eval e
    join gm_outcome_trust t
     on t.court = e.court
     and t.case_no = e.case_no
     and t.item_no = coalesce(nullif(e.item_no, ''), '1')
     and t.sale_date = e.sale_date
   where t.status = 'trusted'
     and t.sold is not distinct from e.sold
     and t.appraisal_value is not distinct from e.appraisal_value
     and t.sold_amount is not distinct from e.sold_amount;


-- Phase2 operational review/cache views.

create or replace view gm_ml_price_calibration as
  with sold as (
    select property_type,
           case
             when split_part(address, ' ', 1) in ('서울특별시','부산광역시','대구광역시','인천광역시','광주광역시','대전광역시','울산광역시','세종특별자치시')
               then split_part(address, ' ', 1) || ' ' || split_part(address, ' ', 2)
             when split_part(address, ' ', 1) like '%도'
               then split_part(address, ' ', 1) || ' ' || split_part(address, ' ', 2)
             else split_part(address, ' ', 1)
           end as region,
           sale_ratio,
           realized_bid_margin
      from gm_trusted_outcome_eval
     where sale_date < current_date
       and sold
       and sale_ratio is not null
  )
  select property_type, region,
         count(*)::int as sample_size,
         percentile_cont(0.5) within group (order by sale_ratio) as median_sale_ratio,
         percentile_cont(0.5) within group (order by realized_bid_margin) as median_realized_margin
    from sold
   group by property_type, region
  having count(*) >= 5;

create or replace view gm_rights_risk_eval as
  -- 최신 매물은 (court, case_no, item_no) 인덱스로 행마다 찾는다. 세 컬럼 조인은 플래너가 결과를
  -- 1~2행으로 잡아 중첩 루프로 매물 전체를 행마다 다시 훑는다(복기 API 4분 이상).
  select e.case_no, coalesce(nullif(e.item_no,''),'1') as item_no, e.sale_date, e.matched, e.sold,
         e.sold_amount, e.sale_ratio, e.realized_bid_margin, e.would_have_won_under_max_safe_bid,
         r.risk_grade, r.assumed_amount, r.max_safe_bid,
         jsonb_array_length(coalesce(r.tenants, '[]'::jsonb)) as tenant_count,
         exists (
           select 1 from jsonb_array_elements(coalesce(r.tenants, '[]'::jsonb)) t
            where coalesce((t->>'hasOpposition')::boolean, false)
         ) as has_opposition_tenant,
         jsonb_array_length(coalesce(r.red_flags, '[]'::jsonb)) as red_flag_count,
         e.court
    from gm_trusted_outcome_eval e
    left join lateral (
      select g.id as listing_id
        from gm_listings g
       where g.court = e.court and g.case_no = e.case_no and g.item_no = coalesce(nullif(e.item_no,''),'1')
       order by g.crawled_at desc nulls last, g.id desc
       limit 1
    ) l on true
    left join gm_rights_analysis r on r.listing_id = l.listing_id
   where e.sale_date < current_date;

create table if not exists gm_result_retry_status (
  court text not null,
  case_no text not null,
  item_no text not null default '1',
  sale_date date not null,
  attempts int not null default 0,
  last_status text not null default 'pending',
  last_phase text,
  last_error text,
  last_http_status int,
  captcha_detected boolean not null default false,
  blocked_reason text,
  last_round_count int not null default 0,
  last_attempted_at timestamptz,
  succeeded_at timestamptz,
  primary key (court, case_no, item_no, sale_date),
  check (last_status in ('pending','success','empty','blocked','error'))
);

create index if not exists gm_result_retry_status_status_idx on gm_result_retry_status (last_status, last_attempted_at desc);

create table if not exists gm_shadow_scores (
  id bigint generated always as identity primary key,
  court text not null,
  case_no text not null,
  item_no text not null default '1',
  sale_date date not null,
  model_name text not null,
  model_version text not null,
  predicted_sale_ratio double precision not null,
  conservative_sale_ratio double precision,
  confidence double precision,
  feature_snapshot_hash text not null,
  features jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint gm_shadow_scores_court_case_item_sale_model_key unique (court, case_no, item_no, sale_date, model_name, model_version),
  check (predicted_sale_ratio > 0),
  check (conservative_sale_ratio is null or conservative_sale_ratio > 0),
  check (confidence is null or (confidence >= 0 and confidence <= 1))
);

create index if not exists gm_shadow_scores_model_idx on gm_shadow_scores (model_name, model_version, created_at desc);

-- 좋은 매물 확률의 점수 자동 반영. ml:shadow가 주간 판정 통과 시 한 번 넣고 끄지 않는다
-- (켜진 뒤의 total_score는 확률을 담아 점수 대비 판정이 성립하지 않는다). 끄려면 행을 지운다.
create table if not exists gm_ml_rollout (
  name text primary key check (name = 'good_listing'),
  source text not null check (source in ('champion', 'challenger')),
  activated_at timestamptz not null default now(),
  source_changed_at timestamptz not null default now(),
  evidence jsonb not null default '{}'::jsonb
);

-- 켜져 있을 때만 행이 있다. 매각 전이고 3일 안에 저장된 확률만 쓴다 — ml:shadow가 멈추면 점수는 실익 낙찰 곡선으로 돌아간다.
create or replace view gm_ml_good_listing_probability as
  select distinct on (s.court, s.case_no, s.item_no, s.sale_date)
         s.court, s.case_no, s.item_no, s.sale_date, ro.source,
         (s.features -> ro.feature_key ->> 'probability')::float8 as probability,
         s.created_at as scored_at
    from (select source, case source when 'challenger' then 'good_listing_challenger' else 'good_listing' end as feature_key
            from gm_ml_rollout where name = 'good_listing') ro
    join gm_shadow_scores s on s.model_name = 'sale-ratio-ensemble' and s.features ? ro.feature_key
   where s.sale_date >= (now() at time zone 'Asia/Seoul')::date
     and s.created_at >= now() - interval '3 days'
   order by s.court, s.case_no, s.item_no, s.sale_date, s.created_at desc;

create or replace view gm_result_retry_queue as
  select e.case_no, coalesce(nullif(e.item_no,''),'1') as item_no, e.sale_date, e.court, e.property_type, e.address,
         (current_date - e.sale_date)::int as days_overdue,
         e.total_score, e.passed_filter, e.recommendation, e.expected_bid, e.min_bid_price, e.inq_cnt, e.interest_cnt,
         coalesce(rs.attempts, 0) as retry_attempts,
         rs.last_status as retry_last_status,
         rs.last_attempted_at as retry_last_attempted_at,
         case
           when e.sale_date < current_date - 14 then 100
           when e.passed_filter then 80
           when e.total_score >= 70 then 70
           else 50
         end as retry_priority
    from gm_outcome_eval e
    left join gm_result_retry_status rs
      on rs.court = e.court
     and rs.case_no = e.case_no
     and rs.item_no = coalesce(nullif(e.item_no,''),'1')
     and rs.sale_date = e.sale_date
   where e.sale_date < current_date
     and e.matched = false
     and coalesce(rs.last_status, 'pending') <> 'success'
     and (rs.last_attempted_at is null or rs.last_attempted_at < now() - interval '24 hours')
   order by retry_priority desc, e.sale_date desc, e.case_no, item_no;

create or replace view gm_shadow_score_eval as
  select s.id, s.case_no, s.item_no, s.sale_date, s.model_name, s.model_version,
         s.predicted_sale_ratio, s.confidence, s.feature_snapshot_hash, s.created_at,
         e.property_type, s.court, e.address, e.appraisal_value, e.matched, e.sold,
         e.sold_amount, e.sale_ratio, e.realized_bid_margin,
         case when e.sale_ratio is not null then s.predicted_sale_ratio - e.sale_ratio end as sale_ratio_error,
         case when e.sale_ratio is not null then abs(s.predicted_sale_ratio - e.sale_ratio) end as abs_sale_ratio_error,
         (e.sale_date <= current_date - 14) as eligible_for_review,
         s.conservative_sale_ratio
    from gm_shadow_scores s
    left join gm_trusted_outcome_eval e
      on e.court = s.court
     and e.case_no = s.case_no
     and coalesce(nullif(e.item_no,''),'1') = s.item_no
     and e.sale_date = s.sale_date;

create or replace view gm_today_actions as
with active_listings as (
  select l.id, l.case_no, coalesce(nullif(l.item_no, ''), '1') as item_no,
         l.source, l.source_url, l.sale_date, l.is_favorite,
         s.passed_filter, s.total_score,
         r.id as rights_id,
         loc.id as location_id,
         loc.report,
         loc.eviction,
         coalesce(jsonb_array_length(loc.report->'fieldwork'->'fieldChecklist'), 0) as field_total,
         coalesce((select count(*) from gm_fieldwork_notes fn where fn.listing_id = l.id and fn.checked), 0) as field_done
    from gm_listings l
    left join gm_scores s on s.listing_id = l.id
    left join gm_rights_analysis r on r.listing_id = l.id
    left join gm_location_analysis loc on loc.listing_id = l.id
   where l.sale_date is null or l.sale_date >= current_date - 2
), recrawl_needed as (
  select id as listing_id, case_no, item_no,
         'recrawl_needed'::text as action_type,
         110::int as priority,
         'danger'::text as severity,
         '재수집 필요'::text as title,
         case
           when report->>'headline' like '[데이터 불완전]%' then '등기/명세서 데이터가 불완전해 권리분석을 신뢰할 수 없습니다.'
           when rights_id is null then '권리분석 결과가 없어 재수집 또는 재분석이 필요합니다.'
           else '입지분석 결과가 없어 재분석이 필요합니다.'
         end as reason,
         null::date as due_date,
         current_date as sort_date,
         source_url
    from active_listings
   where report->>'headline' like '[데이터 불완전]%'
      or rights_id is null
      or location_id is null
), rights_enrichment as (
  select id as listing_id, case_no, item_no,
         'rights_enrichment'::text as action_type,
         75::int as priority,
         'warn'::text as severity,
         '권리 보강 필요'::text as title,
         '법원경매 원천의 점유관계가 미상입니다. deonakchal 임차인 보강 대상으로 올립니다.'::text as reason,
         null::date as due_date,
         coalesce(sale_date, current_date + 30) as sort_date,
         source_url
    from active_listings
   where source = 'courtauction'
     and eviction->>'occupantLabel' = '점유관계 미상'
     and (passed_filter = true or is_favorite = true or coalesce(total_score, 0) >= 70)
), bid_soon as (
  select id as listing_id, case_no, item_no,
         'bid_soon'::text as action_type,
         (case when sale_date = current_date then 120 else 90 - greatest(0, sale_date - current_date) end)::int as priority,
         (case when sale_date = current_date then 'danger' else 'warn' end)::text as severity,
         '입찰 임박'::text as title,
         ('매각기일이 ' || sale_date::text || '입니다. 보증금, 원본 문서, 최대입찰가를 확인하세요.')::text as reason,
         sale_date as due_date,
         sale_date as sort_date,
         source_url
    from active_listings
   where sale_date between current_date and current_date + 7
     and (passed_filter = true or is_favorite = true)
), fieldwork as (
  select id as listing_id, case_no, item_no,
         'fieldwork'::text as action_type,
         65::int as priority,
         'info'::text as severity,
         '현장 확인 남음'::text as title,
         ('임장 체크리스트 ' || field_done || '/' || field_total || ' 완료 상태입니다.')::text as reason,
         sale_date as due_date,
         coalesce(sale_date, current_date + 30) as sort_date,
         source_url
    from active_listings
   where field_total > 0
     and field_done < field_total
     and (passed_filter = true or is_favorite = true)
), review_result as (
  select l.id as listing_id, q.case_no, q.item_no,
         'review_result'::text as action_type,
         55::int as priority,
         'info'::text as severity,
         '결과 수집 복기'::text as title,
         ('매각기일이 ' || q.sale_date::text || '로 ' || q.days_overdue || '일 지났지만 결과 재시도가 남아 있습니다.')::text as reason,
         q.sale_date as due_date,
         q.sale_date as sort_date,
         l.source_url
    from gm_result_retry_queue q
    join gm_listings l on l.court = q.court and l.case_no = q.case_no and coalesce(nullif(l.item_no, ''), '1') = q.item_no
   where q.days_overdue > 0
  union all
  select l.id as listing_id, e.case_no, coalesce(nullif(e.item_no, ''), '1') as item_no,
         'review_result'::text as action_type,
         45::int as priority,
         'info'::text as severity,
         '낙찰 결과 복기'::text as title,
         case
           when e.sold and e.residual_pct > 0 then '예상보다 높은 가격에 낙찰된 케이스입니다.'
           when e.sold and (e.passed_filter = false or e.recommendation = 'avoid') then '회피/탈락 판단이었지만 낙찰된 케이스입니다.'
           when e.matched and not e.sold and e.passed_filter = true then '추천 통과였지만 유찰된 케이스입니다.'
           else '최근 결과 복기 대상입니다.'
         end as reason,
         e.sale_date as due_date,
         e.sale_date as sort_date,
         l.source_url
    from gm_outcome_eval e
    join gm_listings l on l.court = e.court and l.case_no = e.case_no and coalesce(nullif(l.item_no, ''), '1') = coalesce(nullif(e.item_no, ''), '1')
   where e.sale_date >= current_date - 14
     and (
       (e.sold and e.residual_pct > 0.15)
       or (e.sold and (e.passed_filter = false or e.recommendation = 'avoid'))
       or (e.matched and not e.sold and e.passed_filter = true)
     )
)
select * from recrawl_needed
union all select * from rights_enrichment
union all select * from bid_soon
union all select * from fieldwork
union all select * from review_result;

-- v4 고도화 서비스 테이블·뷰 (db/migrate_v4_advanced_service.sql 동기화)
create table if not exists gm_investor_profiles (
  id                    bigint generated always as identity primary key,
  name                  text not null unique,
  is_default            boolean not null default false,
  home_count_after      int not null default 1 check (home_count_after >= 1),
  is_regulated_area     boolean not null default false,
  is_corporation        boolean not null default false,
  is_dealer             boolean not null default false,
  target_hold_years     int not null default 2 check (target_hold_years >= 1),
  loan_ltv_pct          numeric not null default 70 check (loan_ltv_pct >= 0 and loan_ltv_pct <= 90),
  loan_rate_pct         numeric not null default 5.0 check (loan_rate_pct >= 0 and loan_rate_pct <= 25),
  target_net_margin_pct numeric not null default 0.15 check (target_net_margin_pct >= 0 and target_net_margin_pct < 1),
  available_cash_won    bigint,
  updated_at            timestamptz not null default now()
);

create table if not exists gm_document_extractions (
  id             bigint generated always as identity primary key,
  listing_id     bigint not null references gm_listings(id) on delete cascade,
  doc_type       text not null check (doc_type in ('registry_pdf','sale_statement','survey_report')),
  source_hash    text not null,
  extracted_json jsonb not null default '{}'::jsonb,
  diff_json      jsonb not null default '{}'::jsonb,
  model_version  text not null,
  applied        boolean not null default false,
  created_at     timestamptz not null default now()
);
create index if not exists gm_document_extractions_listing_idx
  on gm_document_extractions (listing_id, created_at desc);

create table if not exists gm_photo_inspections (
  listing_id             bigint primary key references gm_listings(id) on delete cascade,
  exterior_age_score     int not null check (exterior_age_score between 1 and 5),
  condition_discount_pct numeric not null default 0 check (condition_discount_pct >= 0 and condition_discount_pct <= 0.25),
  estimated_repair_tier  text not null check (estimated_repair_tier in ('light','standard','full')),
  visual_red_flags       jsonb not null default '[]'::jsonb,
  summary                text not null default '',
  model_version          text not null,
  photo_count            int not null default 0,
  inspected_at           timestamptz not null default now()
);

create table if not exists gm_postmortem_proposals (
  tag                 text primary key,
  sample_count        int not null,
  dominant_surprise   text not null,
  top_property_types  jsonb not null default '[]'::jsonb,
  target_module       text not null,
  action_summary      text not null,
  sample_cases        jsonb not null default '[]'::jsonb,
  regression_hint     text not null default '',
  status              text not null default 'open' check (status in ('open','accepted','dismissed')),
  updated_at          timestamptz not null default now()
);

create or replace view gm_next_round_watchlist as
  select l.id as listing_id,
         l.court,
         l.case_no,
         coalesce(nullif(l.item_no, ''), '1') as item_no,
         l.property_type,
         l.address,
         l.sale_date,
         l.appraisal_value,
         l.min_bid_price,
         (loc.report->'profitAnalysis'->'nextRound'->>'nextMinBid')::bigint as next_min_bid,
         (loc.report->'profitAnalysis'->'nextRound'->>'discountRatePct')::int as discount_rate_pct,
         (loc.report->'profitAnalysis'->'nextRound'->>'hardCapBid')::bigint as hard_cap_bid,
         (loc.report->'profitAnalysis'->'nextRound'->>'projectedNetMarginPct')::float8 as projected_net_margin_pct,
         (loc.report->'profitAnalysis'->'nextRound'->>'projectedAfterTaxProfit')::bigint as projected_after_tax_profit,
         loc.report->'profitAnalysis'->'nextRound'->>'reason' as reason,
         r.risk_grade,
         r.assumed_amount,
         loc.market_price,
         loc.market_confidence
    from gm_listings l
    join gm_location_analysis loc on loc.listing_id = l.id
    left join gm_rights_analysis r on r.listing_id = l.id
   where (l.sale_date is null or l.sale_date >= current_date)
     and (loc.report->'profitAnalysis'->'nextRound'->>'eligible')::boolean = true
     and coalesce(r.assumed_amount, 0) = 0
     and coalesce(r.risk_grade, '') <> 'risky'
   order by (loc.report->'profitAnalysis'->'nextRound'->>'projectedNetMarginPct')::float8 desc nulls last,
            l.sale_date asc nulls last;

-- 사건 문건·송달 내역(법원경매정보 사건상세조회 > 문건/송달내역). 사건 단위라 물건번호가 없다.
-- body·result 의 이름은 법원이 가린 그대로(김OO)다. signal 은 shared/case-signals.ts 의 분류(없으면 null).
-- notified: 관심물건 변동 알림(watch-favorites)에 실었는지. 사건을 처음 수집할 때의 과거 줄은 true 로 넣는다.
create table if not exists gm_case_events (
  id            bigint generated always as identity primary key,
  court         text not null,
  case_no       text not null,
  kind          text not null check (kind in ('doc','delivery')),
  event_date    date not null,
  body          text not null,
  seq           int not null default 1,            -- 같은 날 같은 문구의 n번째(법원 목록 순서)
  result        text not null default '',
  signal        text,
  notified      boolean not null default false,
  first_seen_at timestamptz not null default now(),
  unique (court, case_no, kind, event_date, body, seq)
);
create index if not exists gm_case_events_pending_idx on gm_case_events (notified, court, case_no) where signal is not null;

-- 사건별 문건·송달 수집 상태 — 다음 수집 대상을 고르고, 화면에 "언제 본 것인지"를 밝힌다.
-- fetched_at 은 마지막 성공 시각(실패만 한 사건은 null), tried_at 은 마지막 시도 시각.
create table if not exists gm_case_doc_fetches (
  court        text not null,
  case_no      text not null,
  fetched_at   timestamptz,
  tried_at     timestamptz not null default now(),
  n_docs       int not null default 0,
  n_deliveries int not null default 0,
  error        text,
  primary key (court, case_no)
);

-- 경매 예정 사건 — 법원경매정보 배당요구종기 공고에 올라온 사건(개시결정은 났고 매각기일은 아직 없다).
-- 공고의 채권자·채무자·소유자 이름은 저장하지 않는다. address 는 사건의 대표 목적물 1건이고 object_count 가 전체 수다.
-- last_seen_at 이 멈춘 사건은 종기가 지나 공고에서 빠진 것이다(취하·기각일 수도 있다). 좌표는 지번 주소로 찾는다.
-- notified: 신규 접수 알림(watch-upcoming)에 실었는지. 법원을 처음 훑을 때의 사건은 true 로 넣는다.
create table if not exists gm_upcoming_cases (
  court            text not null,
  case_no          text not null,
  dept             text not null default '',
  list_kind        text not null default '',       -- 법원 목록 구분 코드(01 토지 · 02 건물 · 03 집합건물)
  object_count     int not null default 1,
  sido             text not null,
  sigungu          text not null default '',
  dong             text not null default '',
  address          text not null,
  jibun_address    text not null default '',
  road_address     text not null default '',
  building_name    text not null default '',
  decided_on       date,
  announced_on     date,
  claim_deadline   date,
  lat              double precision,
  lng              double precision,
  geocode_tried_at timestamptz,
  first_seen_at    timestamptz not null default now(),
  last_seen_at     timestamptz not null default now(),
  notified         boolean not null default false,
  primary key (court, case_no)
);
create index if not exists gm_upcoming_cases_geo_idx on gm_upcoming_cases (lat, lng) where lat is not null;
create index if not exists gm_upcoming_cases_pending_idx on gm_upcoming_cases (first_seen_at) where not notified;

-- 법원별 배당요구종기 공고 수집 상태. swept_at 은 마지막으로 끝까지 훑은 시각, tried_at 은 마지막 시도 시각.
create table if not exists gm_upcoming_sweeps (
  court    text primary key,
  swept_at timestamptz,
  tried_at timestamptz not null default now(),
  n_depts  int,
  n_cases  int,
  error    text
);

-- ── R6 정비구역 표시 ─────────────────────────────────────────────────
-- 매물 필지의 토지이용계획(VWorld)에서 고른 정비사업 관련 지정. 표시 전용 — 추천·정밀 평가·ML 입력으로 쓰지 않는다.
--   status: ok(토지이용계획을 읽음. zones 가 비면 해당 없음) · no_jibun(지번 없는 주소) · not_found(주소 검색 실패)
--           · mismatch(다른 필지로 보정됨) · no_data(대장에 없는 필지)
--   zones: [{code, name, kind, relation}] — shared/zones.ts 의 ParcelZone
create table if not exists gm_listing_zones (
  listing_id bigint primary key references gm_listings(id) on delete cascade,
  status     text not null,
  jibun      text,
  pnu        text,
  zones      jsonb not null default '[]'::jsonb,
  checked_at timestamptz not null default now()
);
create index if not exists gm_listing_zones_checked_idx on gm_listing_zones (checked_at);

-- 정비사업장 목록과 진행단계. source 'seoul' = 서울시 정비사업 정보몽땅(서울만 있다).
--   lot 은 대표지번(구역 안의 한 필지)이고 lat·lng 는 그 필지의 좌표다. 구역 경계가 아니다.
create table if not exists gm_redevelopment_projects (
  source           text not null,
  key              text not null,
  gu               text not null,
  kind             text not null default '',
  name             text not null,
  lot              text not null,
  stage            text not null default '',
  map_id           text,
  lat              double precision,
  lng              double precision,
  geocode_tried_at timestamptz,
  fetched_at       timestamptz not null default now(),
  primary key (source, key)
);
create index if not exists gm_redevelopment_projects_geo_idx on gm_redevelopment_projects (lat, lng) where lat is not null;
