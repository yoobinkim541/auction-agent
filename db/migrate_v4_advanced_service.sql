-- v4 고도화 서비스 마이그레이션:
--   1) 투자자 세무·금융 프로파일 (gm_investor_profiles)
--   2) PDF/원문 구조화 추출 및 결정형 재판정 이력 (gm_document_extractions)
--   3) 현장 사진 VLM 컨디션·하자 판독 캐시 (gm_photo_inspections)
--   4) 복기 폐루프 규칙·피처 개선 제안서 저장소 (gm_postmortem_proposals)
--   5) 다음 회차 유찰 대기 레이더 뷰 (gm_next_round_watchlist)
--
-- 적용: psql -d gyeongmae -f db/migrate_v4_advanced_service.sql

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

insert into gm_investor_profiles (name, is_default)
values ('개인 1주택 기본', true)
on conflict (name) do nothing;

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
