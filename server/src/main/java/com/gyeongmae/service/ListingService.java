package com.gyeongmae.service;

import javax.sql.DataSource;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 매물 + 권리/입지/점수 조인 결과를 Postgres가 직접 JSON으로 조립해 반환.
 * (JPA jsonb 매핑을 피하고 응답을 그대로 전달)
 */
@Service
public class ListingService {

  private final NamedParameterJdbcTemplate jdbc;

  public ListingService(DataSource ds) {
    this.jdbc = new NamedParameterJdbcTemplate(ds);
  }

  private static final String SELECT_BODY = """
      select l.id, l.case_no, l.item_no, l.court, l.address, l.property_type,
             l.appraisal_value, l.min_bid_price, l.fail_count, l.sale_date, l.area_m2, l.source,
             l.source_url, l.is_favorite, l.crawled_at, l.lat, l.lng, l.inq_cnt, l.interest_cnt,
             listing_photos.cover_photo_url,
             coalesce(case when l.source = 'courtauction' then l.source_url end, 'https://www.courtauction.go.kr/pgj/index.on') as court_check_url,
             coalesce(
               case when l.source = 'deonakchal' then l.source_url end,
               deonak_doc.source_url,
               case when l.case_no ~ '^[0-9]{4}타경[0-9]+'
                    then 'https://www.xn--b20bu5cuwtpue8ui.com/auction/list.html?'
                         || case when deonak_court.court1 is not null then 'court1=' || deonak_court.court1 || '&' else '' end
                         || 'syear=' || substring(l.case_no from '([0-9]{4})타경')
                         || '&sno=' || substring(l.case_no from '타경([0-9]+)')
                    else 'https://www.xn--b20bu5cuwtpue8ui.com/auction/list.html' end
             ) as deonakchal_check_url,
             case when p.listing_id is null then null
                  else jsonb_build_object(
                    'status', p.status,
                    'confidence', p.confidence,
                    'conservative_value', p.conservative_value,
                    'recommended_bid', p.recommended_bid,
                    'hard_cap_bid', p.hard_cap_bid,
                    'reason_codes', p.reason_codes,
                    'strengths', p.strengths,
                    'risks', p.risks,
                    'required_checks', p.required_checks,
                    'evaluator_version', p.evaluator_version,
                    'evaluated_at', p.evaluated_at
                  ) end as precision,
             case when cal.sample_size is null then null
                  else jsonb_build_object(
                    'method', 'group_median_v1',
                    'status', 'reference_only',
                    'region', listing_region.region,
                    'sample_size', cal.sample_size,
                    'median_sale_ratio', cal.median_sale_ratio,
                    'median_realized_margin', cal.median_realized_margin,
                    'reference_bid_price', case when l.appraisal_value is null then null else round(l.appraisal_value * cal.median_sale_ratio)::bigint end,
                    'delta_vs_expected_bid', case when loc.expected_bid_price is null or l.appraisal_value is null then null else round(l.appraisal_value * cal.median_sale_ratio)::bigint - loc.expected_bid_price end
                  ) end as ml_calibration,
             (to_jsonb(r)   - 'id' - 'listing_id') as rights,
             case when loc.id is null and listing_photos.photos = '[]'::jsonb then null
                  else jsonb_set(coalesce(to_jsonb(loc) - 'id' - 'listing_id', '{}'::jsonb), '{photos}', listing_photos.photos, true)
             end as location,
             s.total_score, s.passed_filter, s.safety_margin_score, s.clean_rights_score, s.reason,
             mlp.probability as ml_good_probability
      from gm_listings l
      left join gm_rights_analysis   r   on r.listing_id   = l.id
      left join gm_location_analysis loc on loc.listing_id = l.id
      left join gm_scores            s   on s.listing_id   = l.id
      left join gm_ml_good_listing_probability mlp
        on mlp.court = l.court and mlp.case_no = l.case_no
       and mlp.item_no = coalesce(nullif(l.item_no, ''), '1') and mlp.sale_date = l.sale_date
      left join gm_precision_evaluations p on p.listing_id = l.id

      left join lateral (
        select case
          when split_part(l.address, ' ', 1) in ('서울특별시','부산광역시','대구광역시','인천광역시','광주광역시','대전광역시','울산광역시','세종특별자치시')
            then split_part(l.address, ' ', 1) || ' ' || split_part(l.address, ' ', 2)
          when split_part(l.address, ' ', 1) like '%도'
            then split_part(l.address, ' ', 1) || ' ' || split_part(l.address, ' ', 2)
          else split_part(l.address, ' ', 1)
        end as region
      ) listing_region on true
      left join gm_ml_price_calibration cal on cal.property_type = l.property_type and cal.region = listing_region.region
      left join lateral (
        select case l.court
          when '서울중앙지방법원' then 'A1' when '서울동부지방법원' then 'A2' when '서울서부지방법원' then 'A3'
          when '서울남부지방법원' then 'A4' when '서울북부지방법원' then 'A5'
          when '의정부지방법원' then 'D1' when '고양지원' then 'D2' when '남양주지원' then 'D3'
          when '인천지방법원' then 'C1' when '부천지원' then 'C2'
          when '수원지방법원' then 'E1' when '성남지원' then 'E2' when '여주지원' then 'E3'
          when '평택지원' then 'E4' when '안산지원' then 'E5' when '안양지원' then 'E6'
          else null end as court1
      ) deonak_court on true
      left join lateral (
        select d.parsed_json->>'sourceUrl' as source_url
        from gm_listing_docs d
        where d.listing_id = l.id
          and d.parsed_json->>'source' = 'deonakchal'
          and d.parsed_json->>'sourceUrl' is not null
        order by d.created_at desc
        limit 1
      ) deonak_doc on true
      left join lateral (
        select min(p.public_url) filter (where p.status = 'active') as cover_photo_url,
               coalesce(jsonb_agg(p.public_url order by p.captured_at, p.id) filter (where p.status = 'active'), '[]'::jsonb) as photos
          from gm_listing_photos p
         where p.listing_id = l.id
      ) listing_photos on true
      """;


  public Path photoPath(long listingId, String filename) {
    if (filename == null || !filename.matches("(?i)^[a-f0-9]{64}\\.(jpg|jpeg|png|webp|gif)$")) return null;
    List<Map<String, Object>> rows = jdbc.queryForList("""
        select cache_path
          from gm_listing_photos
         where listing_id = :id
           and status = 'active'
           and public_url = '/api/listings/' || cast(:id as text) || '/photos/' || :filename
         order by id desc
         limit 1
        """, new MapSqlParameterSource().addValue("id", listingId).addValue("filename", filename));
    if (rows.isEmpty()) return null;
    Object rawPath = rows.get(0).get("cache_path");
    if (rawPath == null) return null;
    Path path = Path.of(rawPath.toString()).normalize();
    return Files.isRegularFile(path) ? path : null;
  }

  /** 목록용 경량 쿼리 — comps/photos/report 본문/tenants/classified 등 무거운 필드 제외 (~10× 경량) */
  private static final String SELECT_SLIM = """
      select l.id, l.case_no, l.item_no, l.court, l.address, l.property_type,
             l.appraisal_value, l.min_bid_price, l.fail_count, l.sale_date, l.area_m2, l.source,
             l.source_url, l.is_favorite, l.crawled_at, l.lat, l.lng, l.inq_cnt, l.interest_cnt,
             listing_photos.cover_photo_url,
             coalesce(case when l.source = 'courtauction' then l.source_url end, 'https://www.courtauction.go.kr/pgj/index.on') as court_check_url,
             coalesce(
               case when l.source = 'deonakchal' then l.source_url end,
               deonak_doc.source_url,
               case when l.case_no ~ '^[0-9]{4}타경[0-9]+'
                    then 'https://www.xn--b20bu5cuwtpue8ui.com/auction/list.html?'
                         || case when deonak_court.court1 is not null then 'court1=' || deonak_court.court1 || '&' else '' end
                         || 'syear=' || substring(l.case_no from '([0-9]{4})타경')
                         || '&sno=' || substring(l.case_no from '타경([0-9]+)')
                    else 'https://www.xn--b20bu5cuwtpue8ui.com/auction/list.html' end
             ) as deonakchal_check_url,
             case when cal.sample_size is null then null
                  else jsonb_build_object(
                    'method', 'group_median_v1',
                    'status', 'reference_only',
                    'region', listing_region.region,
                    'sample_size', cal.sample_size,
                    'median_sale_ratio', cal.median_sale_ratio,
                    'median_realized_margin', cal.median_realized_margin,
                    'reference_bid_price', case when l.appraisal_value is null then null else round(l.appraisal_value * cal.median_sale_ratio)::bigint end,
                    'delta_vs_expected_bid', case when loc.expected_bid_price is null or l.appraisal_value is null then null else round(l.appraisal_value * cal.median_sale_ratio)::bigint - loc.expected_bid_price end
                  ) end as ml_calibration,
             (select count(*) from gm_fieldwork_notes fn where fn.listing_id = l.id and fn.checked) as field_done,
             coalesce(jsonb_array_length(rp.fieldwork->'fieldChecklist'), 0) as field_total,
             (select count(*) from gm_fieldwork_notes fn where fn.listing_id = l.id and fn.note <> '') as field_notes,
             case when r.id is null then null
                  else jsonb_build_object(
                    'risk_grade', r.risk_grade,
                    'assumed_amount', r.assumed_amount,
                    'max_safe_bid', r.max_safe_bid,
                    'red_flags', r.red_flags,
                    'is_clean', r.is_clean
                  ) end as rights,
             case when loc.id is null then null
                  else jsonb_build_object(
                    'market_price', loc.market_price,
                    'market_confidence', loc.market_confidence,
                    'safety_margin', loc.safety_margin,
                    'expected_bid_price', loc.expected_bid_price,
                    'acquisition_cost', case when loc.acquisition_cost is not null
                                             then jsonb_build_object('trueSafetyMargin', loc.acquisition_cost->'trueSafetyMargin')
                                             else null end,
                    'sale_rounds', loc.sale_rounds,
                    'report', case when loc.report is not null
                                   then jsonb_build_object(
                                     'headline', rp.headline,
                                     'recommendation', rp.recommendation,
                                     'dangerCount', rp."dangerCount",
                                     'warnCount',   rp."warnCount"
                                   )
                                   else null end,
                    'income', case when loc.income is null then null
                                   else jsonb_build_object(
                                     'jeonseDeposit', loc.income->'jeonseDeposit',
                                     'gapInvestment', loc.income->'gapInvestment',
                                     'grossYieldPct', loc.income->'grossYieldPct',
                                     'zeroPiCandidate', loc.income->'zeroPiCandidate',
                                     'estimated', loc.income->'estimated'
                                   ) end
                  ) end as location,
             s.total_score, s.passed_filter, s.safety_margin_score, s.clean_rights_score, s.reason,
             mlp.probability as ml_good_probability
      from gm_listings l
      left join gm_rights_analysis   r   on r.listing_id   = l.id
      left join gm_location_analysis loc on loc.listing_id = l.id
      left join gm_scores            s   on s.listing_id   = l.id
      -- 좋은 매물 모델 자동 반영이 켜졌을 때만 값이 있다 — 웹 점수가 서버 점수와 같은 확률을 쓴다.
      left join gm_ml_good_listing_probability mlp
        on mlp.court = l.court and mlp.case_no = l.case_no
       and mlp.item_no = coalesce(nullif(l.item_no, ''), '1') and mlp.sale_date = l.sale_date
      -- report(TOAST, 평균 4.7KB)는 행당 한 번만 풀어 필요한 키만 꺼낸다 — 키마다 loc.report->>… 를 쓰면 매번 다시 detoast.
      left join lateral jsonb_to_record(loc.report)
        as rp(headline text, recommendation text, "dangerCount" int, "warnCount" int, fieldwork jsonb) on true

      left join lateral (
        select case
          when split_part(l.address, ' ', 1) in ('서울특별시','부산광역시','대구광역시','인천광역시','광주광역시','대전광역시','울산광역시','세종특별자치시')
            then split_part(l.address, ' ', 1) || ' ' || split_part(l.address, ' ', 2)
          when split_part(l.address, ' ', 1) like '%도'
            then split_part(l.address, ' ', 1) || ' ' || split_part(l.address, ' ', 2)
          else split_part(l.address, ' ', 1)
        end as region
      ) listing_region on true
      left join gm_ml_price_calibration cal on cal.property_type = l.property_type and cal.region = listing_region.region
      left join lateral (
        select case l.court
          when '서울중앙지방법원' then 'A1' when '서울동부지방법원' then 'A2' when '서울서부지방법원' then 'A3'
          when '서울남부지방법원' then 'A4' when '서울북부지방법원' then 'A5'
          when '의정부지방법원' then 'D1' when '고양지원' then 'D2' when '남양주지원' then 'D3'
          when '인천지방법원' then 'C1' when '부천지원' then 'C2'
          when '수원지방법원' then 'E1' when '성남지원' then 'E2' when '여주지원' then 'E3'
          when '평택지원' then 'E4' when '안산지원' then 'E5' when '안양지원' then 'E6'
          else null end as court1
      ) deonak_court on true
      left join lateral (
        select d.parsed_json->>'sourceUrl' as source_url
        from gm_listing_docs d
        where d.listing_id = l.id
          and d.parsed_json->>'source' = 'deonakchal'
          and d.parsed_json->>'sourceUrl' is not null
        order by d.created_at desc
        limit 1
      ) deonak_doc on true
      left join lateral (
        select p.public_url as cover_photo_url
          from gm_listing_photos p
         where p.listing_id = l.id and p.status = 'active'
         order by p.captured_at, p.id
         limit 1
      ) listing_photos on true
      """;

  /** 매물 목록(JSON 배열 문자열) — 경량(목록 뷰용) */
  public String listSlimJson(boolean passedOnly, String type, String q) {
    String sql = "select coalesce(json_agg(t order by t.total_score desc nulls last), '[]'::json)::text from (\n"
        + SELECT_SLIM
        + " where (:passedOnly = false or s.passed_filter = true)\n"
        + "   and (:type = 'all' or l.property_type = :type)\n"
        + "   and (:q = '' or l.address ilike '%'||:q||'%' or l.case_no ilike '%'||:q||'%'\n"
        + "        or (regexp_replace(lower(:q), '[^0-9]', '', 'g') <> ''\n"
        + "            and regexp_replace(l.case_no, '[^0-9]', '', 'g') like '%'||regexp_replace(lower(:q), '[^0-9]', '', 'g')||'%'))\n"
        // 정지/경과 매물 제외: 최근 7일 내 수집된 것만(차단으로 굳은 deonakchal 등 제외) + 매각기일 경과(D+) 제외(2일 유예).
        // 목록·페이로드 정리용. 차단 해제·재수집 시 crawled_at 갱신으로 자동 복귀. 상세/다이제스트/학습 쿼리는 무관.
        + "   and l.crawled_at >= current_date - 7\n"
        + "   and (l.sale_date is null or l.sale_date >= current_date - 2)\n"
        + ") t";
    var params = new MapSqlParameterSource()
        .addValue("passedOnly", passedOnly)
        .addValue("type", type == null ? "all" : type)
        .addValue("q", q == null ? "" : q);
    return jdbc.queryForObject(sql, params, String.class);
  }

  /** 정밀 추천 후보(JSON 배열) — 후보 뷰의 추천 행만 기존 경량 매물 JSON에 결합한다. */
  public String precisionRecommendationsJson(int requestedLimit) {
    int limit = Math.max(3, Math.min(7, requestedLimit));
    String sql = """
        with picked as materialized (
          select * from gm_precision_shortlist
           where status = 'recommended'
             and recommended_bid is not null
             and recommended_bid >= min_bid_price
             and recommended_bid <= hard_cap_bid
        )
        select coalesce(json_agg(t order by t.conservative_margin desc nulls last, t.sale_date asc nulls last, t.id asc), '[]'::json)::text
          from (
            select slim.*,
                   jsonb_build_object(
                     'status', shortlist.status,
                     'confidence', shortlist.confidence,
                     'conservative_value', shortlist.conservative_value,
                     'recommended_bid', shortlist.recommended_bid,
                     'hard_cap_bid', shortlist.hard_cap_bid,
                     'reason_codes', shortlist.reason_codes,
                     'strengths', shortlist.strengths,
                     'risks', shortlist.risks,
                     'required_checks', shortlist.required_checks,
                     'evaluator_version', shortlist.evaluator_version,
                     'evaluated_at', shortlist.evaluated_at
                   ) as precision,
                   case when decision.listing_id is null then null else jsonb_build_object(
                     'id', decision.id,
                     'listing_id', decision.listing_id,
                     'decision', decision.decision,
                     'reason_code', decision.reason_code,
                     'note', decision.note,
                     'target_bid', decision.target_bid,
                     'created_at', decision.created_at
                   ) end as current_decision,
                   shortlist.conservative_margin
              from (
        """ + SELECT_SLIM + """
              -- 후보 id를 경량 쿼리 안쪽에서 먼저 거른다. 바깥 조인에만 두면 후보 1건마다 전체 매물 경량 쿼리를 다시 돈다.
              where l.id = any(array(select listing_id from picked))
              ) slim
              join picked shortlist on shortlist.listing_id = slim.id
              left join gm_current_decisions decision on decision.listing_id = slim.id
             order by shortlist.conservative_margin desc nulls last, slim.sale_date asc nulls last, slim.id asc
             limit :limit
          ) t
        """;
    return jdbc.queryForObject(sql, new MapSqlParameterSource("limit", limit), String.class);
  }

  /** 결정 이력(JSON 배열). 존재하지 않는 매물은 null로 구분한다. */
  public String decisionHistoryJson(long listingId) {
    Integer exists = jdbc.queryForObject(
        "select count(*)::int from gm_listings where id = :id",
        new MapSqlParameterSource("id", listingId), Integer.class);
    if (exists == null || exists == 0) return null;
    String sql = """
        select coalesce(json_agg(jsonb_build_object(
                 'id', id,
                 'listing_id', listing_id,
                 'decision', decision,
                 'reason_code', reason_code,
                 'note', note,
                 'target_bid', target_bid,
                 'precision_snapshot', precision_snapshot,
                 'created_at', created_at
               ) order by created_at desc, id desc), '[]'::json)::text
          from gm_decision_events
         where listing_id = :id
        """;
    return jdbc.queryForObject(sql, new MapSqlParameterSource("id", listingId), String.class);
  }

  /** 매물 존재와 최신 정밀 평가 스냅샷을 한 insert-select로 원자적으로 보존한다. */
  public String recordDecision(
      long listingId, String decision, String reasonCode, String note, Long targetBid) {
    String sql = """
        insert into gm_decision_events (
          listing_id, decision, reason_code, note, target_bid, precision_snapshot
        )
        select l.id,
               :decision,
               :reasonCode,
               :note,
               :targetBid,
               coalesce(to_jsonb(precision) - 'listing_id', '{}'::jsonb)
          from gm_listings l
          left join gm_precision_evaluations precision on precision.listing_id = l.id
         where l.id = :listingId
        returning jsonb_build_object(
          'id', id,
          'listing_id', listing_id,
          'decision', decision,
          'reason_code', reason_code,
          'note', note,
          'target_bid', target_bid,
          'precision_snapshot', precision_snapshot,
          'created_at', created_at
        )::text
        """;
    var params = new MapSqlParameterSource()
        .addValue("listingId", listingId)
        .addValue("decision", decision)
        .addValue("reasonCode", reasonCode)
        .addValue("note", note == null ? "" : note)
        .addValue("targetBid", targetBid);
    List<String> rows = jdbc.queryForList(sql, params, String.class);
    return rows.isEmpty() ? null : rows.get(0);
  }

  /** 결정 저널 집계(JSON 객체) — 개인화 순위에는 사용하지 않는 읽기 전용 리포트다. */
  public String decisionReviewJson() {
    String sql = """
        with summary as (
          select coalesce(max(sample_size), 0)::int as sample_size,
                 coalesce(bool_or(eligible_for_personalization), false) as eligible_for_personalization
            from gm_decision_preference_summary
        ), decision_counts as (
          select decision, sum(event_count)::int as event_count
            from gm_decision_preference_summary
           group by decision
        ), reason_distribution as (
          select reason_code, sum(event_count)::int as event_count
            from gm_decision_preference_summary
           where reason_code is not null
           group by reason_code
        ), current_counts as (
          select decision, count(*)::int as listing_count
            from gm_current_decisions
           group by decision
        ), funnel as (
          select coalesce(max(listing_count) filter (where decision = 'reviewing'), 0)::float8 as reviewing,
                 coalesce(max(listing_count) filter (where decision = 'favorite'), 0)::float8 as favorite,
                 coalesce(max(listing_count) filter (where decision = 'fieldwork'), 0)::float8 as fieldwork,
                 coalesce(max(listing_count) filter (where decision = 'bid_review'), 0)::float8 as bid_review
            from current_counts
        )
        select jsonb_build_object(
          'decision_counts', coalesce((select jsonb_object_agg(decision, event_count) from decision_counts), '{}'::jsonb),
          'reason_distribution', coalesce((select jsonb_object_agg(reason_code, event_count) from reason_distribution), '{}'::jsonb),
          'funnel_conversion', jsonb_build_object(
            'reviewing_to_favorite', case when funnel.reviewing + funnel.favorite > 0 then funnel.favorite / (funnel.reviewing + funnel.favorite) else null end,
            'favorite_to_fieldwork', case when funnel.favorite + funnel.fieldwork > 0 then funnel.fieldwork / (funnel.favorite + funnel.fieldwork) else null end,
            'fieldwork_to_bid_review', case when funnel.fieldwork + funnel.bid_review > 0 then funnel.bid_review / (funnel.fieldwork + funnel.bid_review) else null end
          ),
          'sample_size', summary.sample_size,
          'eligible_for_personalization', summary.eligible_for_personalization
        )::text
          from summary cross join funnel
        """;
    return jdbc.queryForObject(sql, new MapSqlParameterSource(), String.class);
  }

  /** listing id로 식별한 단일 매물 상세(JSON 객체 문자열 또는 null) */
  public String detailByIdJson(long listingId) {
    String sql = "select row_to_json(t)::text from (\n" + SELECT_BODY
        + " where l.id = :listingId) t";
    List<String> rows = jdbc.queryForList(sql, new MapSqlParameterSource("listingId", listingId), String.class);
    return rows.isEmpty() ? null : rows.get(0);
  }

  /** 같은 사건번호가 둘 이상의 법원에 있을 때. 컨트롤러가 409로 옮긴다. */
  public static final class AmbiguousCourtException extends RuntimeException {
    private final List<String> courts;

    public AmbiguousCourtException(List<String> courts) {
      super("ambiguous_court");
      this.courts = List.copyOf(courts);
    }

    public List<String> courts() {
      return courts;
    }
  }

  /** 사건/물건번호 상세. court가 없으면 법원이 하나일 때만 조회하고, 둘 이상이면 고르지 않는다. */
  public String detailJson(String caseNo, String itemNo, String court) {
    String item = itemNo == null || itemNo.isBlank() ? null : itemNo.trim();
    String courtName = court == null || court.isBlank() ? null : court.trim();
    if (courtName == null) {
      List<String> courts = jdbc.queryForList("""
          select distinct l.court
            from gm_listings l
           where l.case_no = :caseNo
             and (cast(:itemNo as text) is null
               or coalesce(nullif(l.item_no, ''), '1') = cast(:itemNo as text))
           order by l.court
          """, new MapSqlParameterSource().addValue("caseNo", caseNo).addValue("itemNo", item), String.class);
      if (courts.size() > 1) throw new AmbiguousCourtException(courts);
    }
    String sql = "select row_to_json(t)::text from (\n" + SELECT_BODY
        + " where l.case_no = :caseNo\n"
        + "   and (cast(:court as text) is null or l.court = cast(:court as text))\n"
        + "   and ((cast(:itemNo as text) is not null and coalesce(nullif(l.item_no, ''), '1') = cast(:itemNo as text))\n"
        + "     or (cast(:itemNo as text) is null and 1 = (\n"
        + "       select count(distinct coalesce(nullif(sibling.item_no, ''), '1'))\n"
        + "         from gm_listings sibling\n"
        + "        where sibling.case_no = :caseNo\n"
        + "          and (cast(:court as text) is null or sibling.court = cast(:court as text)))))\n"
        + " order by l.crawled_at desc nulls last, l.id desc limit 1) t";
    var params = new MapSqlParameterSource()
        .addValue("caseNo", caseNo)
        .addValue("itemNo", item)
        .addValue("court", courtName);
    List<String> rows = jdbc.queryForList(sql, params, String.class);
    return rows.isEmpty() ? null : rows.get(0);
  }

  public String detailJson(String caseNo) {
    return detailJson(caseNo, null, null);
  }


  /** 관심(즐겨찾기) 토글 */
  public int setFavorite(long id, boolean favorite) {
    return jdbc.getJdbcTemplate().update("update gm_listings set is_favorite=? where id=?", favorite, id);
  }

  /** 현장 임장 체크리스트 메모(매물별) — JSON 배열 문자열 */
  public String fieldworkNotesJson(long id) {
    String sql = "select coalesce(json_agg(jsonb_build_object("
        + "'item_key', item_key, 'checked', checked, 'note', note, 'updated_at', updated_at)"
        + " order by item_key), '[]'::json)::text"
        + " from gm_fieldwork_notes where listing_id = :id";
    return jdbc.queryForObject(sql, new MapSqlParameterSource("id", id), String.class);
  }

  /** 체크리스트 항목 1건 upsert (체크 여부 + 메모) */
  public void saveFieldworkNote(long id, String itemKey, boolean checked, String note) {
    String sql = "insert into gm_fieldwork_notes(listing_id, item_key, checked, note, updated_at)"
        + " values(:id, :k, :c, :n, now())"
        + " on conflict (listing_id, item_key)"
        + " do update set checked = excluded.checked, note = excluded.note, updated_at = now()";
    var params = new MapSqlParameterSource()
        .addValue("id", id)
        .addValue("k", itemKey)
        .addValue("c", checked)
        .addValue("n", note == null ? "" : note);
    jdbc.update(sql, params);
  }

  /** 낙찰 후 관리 1건(JSON 객체 문자열) — 없으면 "null". */
  public String postWinJson(long id) {
    String sql = """
        select coalesce((
          select jsonb_build_object(
                   'listing_id', listing_id, 'won_on', won_on::text, 'winning_bid', winning_bid,
                   'balance_due_on', balance_due_on::text, 'paid_on', paid_on::text,
                   'checklist', checklist, 'note', note, 'updated_at', updated_at)::text
            from gm_post_win where listing_id = :id), 'null')
        """;
    return jdbc.queryForObject(sql, new MapSqlParameterSource("id", id), String.class);
  }

  /**
   * 낙찰 후 관리 upsert. checkedKeys 는 호출부가 [a-z_] 로 검증한 체크 항목 키(쉼표 결합).
   * 매물이 없으면 false.
   */
  public boolean savePostWin(long id, java.time.LocalDate wonOn, long winningBid, java.time.LocalDate balanceDueOn,
      java.time.LocalDate paidOn, List<String> checkedKeys, String note) {
    String sql = """
        insert into gm_post_win (listing_id, won_on, winning_bid, balance_due_on, paid_on, checklist, note, updated_at)
        select l.id, cast(:wonOn as date), :bid, cast(:due as date), cast(:paid as date),
               coalesce((select jsonb_object_agg(k, true) from unnest(string_to_array(cast(:keys as text), ',')) k where k <> ''), '{}'::jsonb),
               :note, now()
          from gm_listings l where l.id = :id
        on conflict (listing_id) do update set
          won_on = excluded.won_on, winning_bid = excluded.winning_bid, balance_due_on = excluded.balance_due_on,
          paid_on = excluded.paid_on, checklist = excluded.checklist, note = excluded.note, updated_at = now()
        """;
    var params = new MapSqlParameterSource()
        .addValue("id", id)
        .addValue("wonOn", wonOn)
        .addValue("bid", winningBid)
        .addValue("due", balanceDueOn, java.sql.Types.DATE)
        .addValue("paid", paidOn, java.sql.Types.DATE)
        .addValue("keys", String.join(",", checkedKeys))
        .addValue("note", note == null ? "" : note);
    return jdbc.update(sql, params) > 0;
  }

  public void deletePostWin(long id) {
    jdbc.update("delete from gm_post_win where listing_id = :id", new MapSqlParameterSource("id", id));
  }

  /** 오늘 할 일 큐(JSON 배열 문자열) — DB view가 우선순위와 사유를 산출한다. */
  public String todayActionsJson(int requestedLimit) {
    int limit = Math.max(1, Math.min(50, requestedLimit));
    String sql = """
        select coalesce(json_agg(t order by t.priority desc, t.sort_date asc nulls last, t.case_no, t.item_no), '[]'::json)::text
          from (
            select listing_id, case_no, item_no, action_type, priority, severity,
                   title, reason, due_date::text, sort_date::text, source_url
              from gm_today_actions
             order by priority desc, sort_date asc nulls last, case_no, item_no
             limit :limit
          ) t
        """;
    return jdbc.queryForObject(sql, new MapSqlParameterSource("limit", limit), String.class);
  }

  /** Phase2 복기/ML 대시보드 데이터 — 운영 추천에는 반영하지 않는 read-only 지표. */
  public Map<String, Object> mlReview() {
    String summarySql = """
        with raw as (
          select * from gm_outcome_eval where sale_date < current_date
        ), trusted as (
          select * from gm_trusted_outcome_eval where sale_date < current_date
        ), trust_counts as (
          select t.status, count(*)::int as rows
            from gm_outcome_trust t
            join raw r on r.case_no = t.case_no
             and r.court = t.court
             and coalesce(nullif(r.item_no, ''), '1') = t.item_no
             and r.sale_date = t.sale_date
           group by t.status
        )
        select (select count(*)::int from raw) as raw_rows,
               (select count(*)::int from raw) as past_snapshots,
               (select count(*) filter (where matched)::int from raw) as matched,
               (select count(*) filter (where matched and sold)::int from raw) as sold,
               (select count(*) filter (where matched and not sold)::int from raw) as unsold,
               (select case when count(*) > 0 then 1 - count(*) filter (where matched)::float8 / count(*) else 0 end from raw) as miss_rate,
               (select count(*)::int from trusted) as trusted,
               coalesce((select rows from trust_counts where status = 'hold'), 0) as held,
               coalesce((select rows from trust_counts where status = 'quarantined'), 0) as quarantined,
               count(*) filter (where sold and sale_ratio is not null)::int as sale_ratio_labels,
               avg(abs(residual_pct)) filter (where sold and residual_pct is not null) as expected_bid_mape,
               avg(abs(sale_ratio - expected_bid::float8 / nullif(appraisal_value, 0)))
                 filter (where sold and sale_ratio is not null and expected_bid is not null and appraisal_value > 0) as current_expected_mae,
               avg(case when realized_bid_margin > 0 then 1.0 else 0.0 end)
                 filter (where sold and realized_bid_margin is not null) as positive_margin_rate,
               count(*) filter (where sold and would_have_won_under_max_safe_bid is not null)::int as safe_bid_rows,
               avg(case when would_have_won_under_max_safe_bid then 1.0 else 0.0 end)
                 filter (where sold and would_have_won_under_max_safe_bid is not null) as safe_bid_hit_rate
          from trusted
        """;
    Map<String, Object> summary = jdbc.getJdbcTemplate().queryForMap(summarySql);

    String groupsSql = """
        with sold as (
          select property_type,
                 case
                   when split_part(address, ' ', 1) in ('서울특별시','부산광역시','대구광역시','인천광역시','광주광역시','대전광역시','울산광역시','세종특별자치시')
                     then split_part(address, ' ', 1) || ' ' || split_part(address, ' ', 2)
                   when split_part(address, ' ', 1) like '%도'
                     then split_part(address, ' ', 1) || ' ' || split_part(address, ' ', 2)
                   else split_part(address, ' ', 1)
                 end as region,
                 sale_ratio, realized_bid_margin
            from gm_trusted_outcome_eval
           where sale_date < current_date and sold and sale_ratio is not null
        )
        select property_type, region, count(*)::int as rows,
               percentile_cont(0.5) within group (order by sale_ratio) as median_sale_ratio,
               percentile_cont(0.5) within group (order by realized_bid_margin) as median_realized_margin
          from sold
         group by property_type, region
        having count(*) >= 5
         order by rows desc, median_sale_ratio desc
         limit 20
        """;
    List<Map<String, Object>> groups = jdbc.getJdbcTemplate().queryForList(groupsSql);

    String coverageSql = """
        with base as (select * from gm_outcome_eval where sale_date < current_date),
        metrics(feature, non_null_rows) as (values
          ('max_safe_bid', (select count(*) from base where max_safe_bid is not null)),
          ('expected_bid', (select count(*) from base where expected_bid is not null)),
          ('inq_cnt', (select count(*) from base where inq_cnt is not null)),
          ('interest_cnt', (select count(*) from base where interest_cnt is not null)),
          ('appraisal_value', (select count(*) from base where appraisal_value is not null)),
          ('market_price', (select count(*) from base where market_price is not null)),
          ('min_bid_price', (select count(*) from base where min_bid_price is not null)),
          ('total_score', (select count(*) from base where total_score is not null)),
          ('true_margin', (select count(*) from base where true_margin is not null))
        ), total as (select greatest(count(*), 1)::float8 as n from base)
        select feature, non_null_rows::int, non_null_rows::float8 / total.n as coverage
          from metrics cross join total
         order by coverage asc, non_null_rows desc
        """;
    List<Map<String, Object>> featureCoverage = jdbc.getJdbcTemplate().queryForList(coverageSql);

    String surpriseSql = """
        with base as (
          select case_no, coalesce(nullif(item_no,''),'1') as item_no, sale_date, property_type, court, address,
                 expected_bid, sold_amount, sale_ratio, residual_pct, total_score, passed_filter,
                 recommendation, true_margin, inq_cnt, interest_cnt, realized_bid_margin, matched, sold
            from gm_trusted_outcome_eval
           where sale_date < current_date
        ), ranked as (
          (select 'overpriced' as surprise_kind, residual_pct as surprise_score, *
             from base
            where sold and residual_pct > 0
            order by residual_pct desc nulls last
            limit 10)
          union all
          (select 'avoid_but_sold' as surprise_kind, coalesce(sale_ratio, 0) as surprise_score, *
             from base
            where sold and (passed_filter = false or recommendation = 'avoid')
            order by coalesce(sale_ratio, 0) desc
            limit 10)
          union all
          (select 'passed_but_unsold' as surprise_kind, coalesce(total_score, 0) as surprise_score, *
             from base
            where matched and not sold and passed_filter = true
            order by coalesce(total_score, 0) desc
            limit 10)
        )
        select surprise_kind, surprise_score, case_no, item_no, sale_date::text, property_type, court, address,
               expected_bid, sold_amount, sale_ratio, residual_pct, total_score, passed_filter,
               recommendation, true_margin, inq_cnt, interest_cnt, realized_bid_margin
          from ranked
         order by case surprise_kind
                    when 'overpriced' then 1
                    when 'avoid_but_sold' then 2
                    else 3
                  end,
                  surprise_score desc nulls last, court, case_no, item_no
        """;
    List<Map<String, Object>> surprises = jdbc.getJdbcTemplate().queryForList(surpriseSql);

    String retrySql = """
        select case_no, item_no, sale_date::text, court, property_type, address,
               days_overdue, retry_priority, total_score, passed_filter, recommendation,
               expected_bid, min_bid_price, inq_cnt, interest_cnt
          from gm_result_retry_queue
         order by retry_priority desc, sale_date desc, case_no, item_no, court
         limit 30
        """;
    List<Map<String, Object>> retryQueue = jdbc.getJdbcTemplate().queryForList(retrySql);

    String calibrationPerformanceSql = """
        with trusted_sold as (
          select property_type,
                 case
                   when split_part(address, ' ', 1) in ('서울특별시','부산광역시','대구광역시','인천광역시','광주광역시','대전광역시','울산광역시','세종특별자치시')
                     then split_part(address, ' ', 1) || ' ' || split_part(address, ' ', 2)
                   when split_part(address, ' ', 1) like '%도'
                     then split_part(address, ' ', 1) || ' ' || split_part(address, ' ', 2)
                   else split_part(address, ' ', 1)
                 end as region,
                 sale_ratio, realized_bid_margin
            from gm_trusted_outcome_eval
           where sale_date < current_date and sold and sale_ratio is not null
        ), calibration as (
          select property_type, region,
                 percentile_cont(0.5) within group (order by sale_ratio) as median_sale_ratio
            from trusted_sold
           group by property_type, region
          having count(*) >= 5
        ), scored as (
          select e.case_no, e.item_no, e.property_type, e.address, e.appraisal_value,
                 e.expected_bid, e.sale_ratio, c.median_sale_ratio,
                 abs(e.sale_ratio - c.median_sale_ratio) as reference_abs_error,
                 abs(e.sale_ratio - e.expected_bid::float8 / nullif(e.appraisal_value, 0)) as current_abs_error
            from gm_trusted_outcome_eval e
            join calibration c on c.property_type = e.property_type
             and c.region = case
               when split_part(e.address, ' ', 1) in ('서울특별시','부산광역시','대구광역시','인천광역시','광주광역시','대전광역시','울산광역시','세종특별자치시')
                 then split_part(e.address, ' ', 1) || ' ' || split_part(e.address, ' ', 2)
               when split_part(e.address, ' ', 1) like '%도'
                 then split_part(e.address, ' ', 1) || ' ' || split_part(e.address, ' ', 2)
               else split_part(e.address, ' ', 1)
             end
           where e.sale_date < current_date
             and e.sold
             and e.sale_ratio is not null
             and e.appraisal_value > 0
        )
        select count(*)::int as rows,
               avg(reference_abs_error) as reference_mae,
               avg(current_abs_error) filter (where current_abs_error is not null) as current_mae,
               avg(case when reference_abs_error < current_abs_error then 1.0 else 0.0 end)
                 filter (where current_abs_error is not null) as reference_win_rate
          from scored
        """;
    Map<String, Object> calibrationPerformance = jdbc.getJdbcTemplate().queryForMap(calibrationPerformanceSql);

    String rightsRiskSql = """
        select coalesce(r.risk_grade, 'unknown') as risk_grade,
               count(*)::int as rows,
               count(*) filter (where r.matched)::int as matched,
               count(*) filter (where r.sold)::int as sold,
               avg(case when r.sold then 1.0 else 0.0 end) filter (where r.matched) as sold_rate,
               avg(r.realized_bid_margin) filter (where r.sold and r.realized_bid_margin is not null) as median_proxy_margin,
               avg(r.assumed_amount) filter (where r.assumed_amount is not null) as avg_assumed_amount,
               count(*) filter (where r.has_opposition_tenant)::int as opposition_rows,
               avg(case when r.would_have_won_under_max_safe_bid then 1.0 else 0.0 end)
                 filter (where r.would_have_won_under_max_safe_bid is not null) as safe_bid_hit_rate
          from gm_rights_risk_eval r
         group by coalesce(r.risk_grade, 'unknown')
         order by rows desc
        """;
    List<Map<String, Object>> rightsRisk = jdbc.getJdbcTemplate().queryForList(rightsRiskSql);

    // 예상낙찰가 적중률 — 매각 직전에 동결한 예상낙찰가(gm_prediction_snapshots.expected_bid)와 신뢰 결과의 실제 낙찰가.
    // residual_pct = (실제 − 예상) / 예상. ±10%·±20% 안에 든 비율과 쏠림(과소·과대 예측)을 월별·종류별로 공개한다.
    String bandSelect = """
        count(*)::int as rows,
        avg(case when abs(residual_pct) <= 0.10 then 1.0 else 0.0 end) as hit10,
        avg(case when abs(residual_pct) <= 0.20 then 1.0 else 0.0 end) as hit20,
        avg(case when residual_pct > 0.10 then 1.0 else 0.0 end) as above_rate,
        avg(case when residual_pct < -0.10 then 1.0 else 0.0 end) as below_rate,
        percentile_cont(0.5) within group (order by residual_pct) as median_residual
        """;
    String bandWhere = "where sale_date < current_date and sold and expected_bid > 0 and residual_pct is not null";
    List<Map<String, Object>> bandByMonth = jdbc.getJdbcTemplate().queryForList(
        "select to_char(sale_date, 'YYYY-MM') as bucket, " + bandSelect
            + " from gm_trusted_outcome_eval " + bandWhere + " group by 1 order by 1 desc limit 12");
    List<Map<String, Object>> bandByType = jdbc.getJdbcTemplate().queryForList(
        "select coalesce(property_type, 'unknown') as bucket, " + bandSelect
            + " from gm_trusted_outcome_eval " + bandWhere + " group by 1 order by rows desc");

    String reportPath = System.getenv().getOrDefault("ML_REPORT_PATH", "docs/phase2/ml-offline-report.md");
    String markdown = null;
    try {
      Path path = Path.of(reportPath);
      if (Files.exists(path)) markdown = Files.readString(path);
    } catch (Exception ignored) { }

    return Map.of(
        "summary", summary,
        "groupMedian", groups,
        "featureCoverage", featureCoverage,
        "surprises", surprises,
        "retryQueue", retryQueue,
        "calibrationPerformance", calibrationPerformance,
        "rightsRisk", rightsRisk,
        "bandHitRate", Map.of("byMonth", bandByMonth, "byType", bandByType),
        "reportMarkdown", markdown == null ? "" : markdown
    );
  }

  private static final Set<String> STATS_TYPES = Set.of("apartment", "villa", "officetel", "house", "land", "commercial", "other");

  /**
   * 낙찰 통계 — 법원 매각기일(kind_cd 01) 중 결과가 난 기일(001 매각·002 유찰)만 센다.
   * 낙찰률 = 매각 / (매각+유찰), 낙찰가율 = 낙찰가 / 감정가(사건별 최신 매물행). 입찰자 수는 수집하지 않아 없다.
   */
  public Map<String, Object> auctionStats(int requestedMonths, String requestedType) {
    int months = Math.max(1, Math.min(36, requestedMonths));
    String type = STATS_TYPES.contains(requestedType) ? requestedType : null;
    String base = """
        with coverage as (
          -- 광역 수집(법원경매 1회 1,000건+) 전 기일은 그때 아직 진행 중이던 사건의 과거 회차만 남아 있어
          -- 매각된 사건이 빠진다(생존 편향 → 매각률이 0.3~3 퍼센트로 찍힌다). 그 날짜부터만 센다.
          -- 주의: 이 문자열은 String.formatted 를 거치므로 퍼센트 기호를 쓰지 않는다.
          select coalesce(min(started_at)::date, current_date) as d
            from gm_crawl_runs where source = 'courtauction' and n_found >= 1000
        ), L as (
          select distinct on (court, case_no, item_no) court, case_no, item_no, property_type, address, appraisal_value
            from gm_listings order by court, case_no, item_no, crawled_at desc nulls last, id desc
        ), r as (
          select r.dxdy_date, r.sold, l.property_type,
                 case when split_part(l.address, ' ', 2) <> '' then split_part(l.address, ' ', 1) || ' ' || split_part(l.address, ' ', 2)
                      else split_part(l.address, ' ', 1) end as region,
                 case when r.sold and l.appraisal_value > 0 then r.sold_amount::float8 / l.appraisal_value end as ratio
            from gm_auction_results r
            join L l on l.court = r.court and l.case_no = r.case_no and l.item_no = r.item_no
           where r.kind_cd = '01' and r.result_cd in ('001', '002')
             and r.dxdy_date >= greatest((current_date - make_interval(months => :months))::date, (select d from coverage))
             and r.dxdy_date < current_date
             and (cast(:type as text) is null or l.property_type = cast(:type as text))
        )
        select %s as bucket,
               count(*)::int as rows,
               count(*) filter (where sold)::int as sold,
               avg(case when sold then 1.0 else 0.0 end) as sale_rate,
               percentile_cont(0.25) within group (order by ratio) as p25_ratio,
               percentile_cont(0.5) within group (order by ratio) as median_ratio,
               percentile_cont(0.75) within group (order by ratio) as p75_ratio
          from r
         group by 1
         %s
        """;
    var params = new MapSqlParameterSource().addValue("months", months).addValue("type", type);
    String coverageFrom = jdbc.queryForObject(
        "select coalesce(min(started_at)::date, current_date)::text from gm_crawl_runs where source = 'courtauction' and n_found >= 1000",
        new MapSqlParameterSource(), String.class);
    return Map.of(
        "months", months,
        "type", type == null ? "all" : type,
        "coverageFrom", coverageFrom,
        "byMonth", jdbc.queryForList(base.formatted("to_char(dxdy_date, 'YYYY-MM')", "order by 1"), params),
        "byType", jdbc.queryForList(base.formatted("property_type", "order by rows desc"), params),
        // 표본 20건 미만 지역은 비율이 흔들려 뺀다.
        "byRegion", jdbc.queryForList(base.formatted("region", "having count(*) >= 20 order by rows desc limit 40"), params)
    );
  }

  /**
   * 주변 낙찰 사례·진행 물건(JSON 객체 문자열) — 기준 매물 좌표에서 반경 안(하버사인, 위·경도 상자로 먼저 거름).
   * 한 문장으로 조회해 목록과 건수가 같은 스냅샷을 본다. 없는 매물이면 null.
   * <ul>
   * <li>낙찰 사례: 사건·물건별 가장 최근 매각(kind_cd 01 · result_cd 001) 한 건. 결과 신뢰 판정이 격리(quarantined)인
   *     행은 목록·건수에서 빼고 soldExcluded 로 센다(낙찰가율 이상치·중복·일괄매각 의심).</li>
   * <li>진행 물건: 목록 화면과 같은 기준(최근 7일 안 수집) + 그 기일에 이미 매각된 것은 제외.</li>
   * <li>예정 사건(upcoming): 배당요구종기 공고로 수집한 사건 가운데 매물 목록에 아직 없고 종기가 1년 넘게 지나지 않은 것.
   *     물건 종류가 없어 sameType·months 와 무관하다. upcomingSweptAt 은 기준 매물 법원의 공고를 마지막으로 훑은 시각.</li>
   * </ul>
   */
  public String nearbyJson(long id, int requestedRadiusM, int requestedMonths, boolean sameType) {
    int radius = Math.max(100, Math.min(5000, requestedRadiusM));
    int months = Math.max(1, Math.min(36, requestedMonths));
    // 물건번호는 빈 값을 '1' 로 맞춘다(낙찰 결과 테이블에 빈 값이 있다).
    // 위·경도 상자는 하버사인보다 조금 넓게 잡는다(1도 = 111,195m 보다 작은 111,000m).
    String sql = """
        with o as materialized (
          select court, case_no, coalesce(nullif(item_no, ''), '1') as item_no, property_type, lat, lng
            from gm_listings where id = :id
        ), L as (
          select distinct on (court, case_no, coalesce(nullif(item_no, ''), '1'))
                 id, court, case_no, coalesce(nullif(item_no, ''), '1') as item_no, address, property_type,
                 appraisal_value, min_bid_price, fail_count, sale_date, crawled_at, lat, lng
            from gm_listings
           where lat is not null and lng is not null
           order by court, case_no, coalesce(nullif(item_no, ''), '1'), crawled_at desc nulls last, id desc
        ), near as materialized (
          select l.*, g.d
            from L l
            cross join o
            cross join lateral (
              select 6371000 * 2 * asin(sqrt(least(1.0,
                       power(sin(radians(l.lat - o.lat) / 2), 2)
                       + cos(radians(o.lat)) * cos(radians(l.lat)) * power(sin(radians(l.lng - o.lng) / 2), 2)))) as d
            ) g
           where l.lat between o.lat - :radius / 111000.0 and o.lat + :radius / 111000.0
             and l.lng between o.lng - :radius / (111000.0 * greatest(cos(radians(o.lat)), 0.01))
                           and o.lng + :radius / (111000.0 * greatest(cos(radians(o.lat)), 0.01))
             and g.d <= :radius
             and not (l.court = o.court and l.case_no = o.case_no and l.item_no = o.item_no)
             and (not :sameType or l.property_type = o.property_type)
        ), sold_all as materialized (
          select n.id, n.court, n.case_no, n.item_no, n.address, n.property_type, n.appraisal_value, n.d,
                 s.dxdy_date, s.sold_amount,
                 (s.sold_amount::float8 / n.appraisal_value < 0.2
                  or s.sold_amount::float8 / n.appraisal_value > 1.5
                  or exists (select 1 from gm_outcome_trust t
                              where t.court = n.court and t.case_no = n.case_no
                                and coalesce(nullif(t.item_no, ''), '1') = n.item_no
                                and t.sale_date = s.dxdy_date and t.status = 'quarantined')) as quarantined
            from near n
            join lateral (
              select r.dxdy_date, r.sold_amount
                from gm_auction_results r
               where r.court = n.court and r.case_no = n.case_no and coalesce(nullif(r.item_no, ''), '1') = n.item_no
                 and r.kind_cd = '01' and r.result_cd = '001' and r.sold and r.sold_amount > 0
               order by r.dxdy_date desc, r.captured_at desc, r.id desc
               limit 1
            ) s on true
           where n.appraisal_value > 0
             and s.dxdy_date >= (current_date - make_interval(months => :months))::date
        ), sold_page as (
          select s.id as listing_id, s.court, s.case_no, s.item_no, s.address, s.property_type,
                 s.appraisal_value, s.sold_amount, s.dxdy_date::text as sold_on, round(s.d)::int as distance_m,
                 (select count(*)::int from gm_auction_results f
                   where f.court = s.court and f.case_no = s.case_no and coalesce(nullif(f.item_no, ''), '1') = s.item_no
                     and f.kind_cd = '01' and f.result_cd = '002' and f.dxdy_date < s.dxdy_date) as fail_count
            from sold_all s
           where not s.quarantined
           order by s.dxdy_date desc, s.d, s.id
           limit 50
        ), active_all as materialized (
          select n.*
            from near n
           where n.sale_date >= current_date
             and n.crawled_at >= current_date - 7
             and not exists (select 1 from gm_auction_results r
                              where r.court = n.court and r.case_no = n.case_no
                                and coalesce(nullif(r.item_no, ''), '1') = n.item_no
                                and r.dxdy_date = n.sale_date and r.sold)
        ), active_page as (
          select a.id as listing_id, a.court, a.case_no, a.item_no, a.address, a.property_type,
                 a.appraisal_value, a.min_bid_price, a.fail_count, a.sale_date::text as sale_date,
                 round(a.d)::int as distance_m
            from active_all a
           order by a.d, a.id
           limit 20
        ), upcoming_all as materialized (
          select u.court, u.case_no, u.address, u.list_kind, u.object_count, u.decided_on, u.claim_deadline, g.d
            from gm_upcoming_cases u
            cross join o
            cross join lateral (
              select 6371000 * 2 * asin(sqrt(least(1.0,
                       power(sin(radians(u.lat - o.lat) / 2), 2)
                       + cos(radians(o.lat)) * cos(radians(u.lat)) * power(sin(radians(u.lng - o.lng) / 2), 2)))) as d
            ) g
           where u.lat between o.lat - :radius / 111000.0 and o.lat + :radius / 111000.0
             and u.lng between o.lng - :radius / (111000.0 * greatest(cos(radians(o.lat)), 0.01))
                           and o.lng + :radius / (111000.0 * greatest(cos(radians(o.lat)), 0.01))
             and g.d <= :radius
             and (u.claim_deadline >= current_date - 365
                  or (u.claim_deadline is null and u.first_seen_at >= now() - interval '365 days'))
             and not exists (select 1 from gm_listings x where x.court = u.court and x.case_no = u.case_no)
        ), upcoming_page as (
          select u.court, u.case_no, u.address, u.list_kind, u.object_count,
                 u.decided_on::text as decided_on, u.claim_deadline::text as claim_deadline, round(u.d)::int as distance_m
            from upcoming_all u
           order by u.d, u.court, u.case_no
           limit 20
        )
        select jsonb_build_object(
                 'radius', :radius, 'months', :months, 'sameType', :sameType,
                 'propertyType', o.property_type,
                 'geocoded', o.lat is not null and o.lng is not null,
                 'coverageFrom', (select min(started_at)::date from gm_crawl_runs
                                   where source = 'courtauction' and n_found >= 1000),
                 'sold', coalesce((select jsonb_agg(to_jsonb(p) order by p.sold_on desc, p.distance_m, p.listing_id)
                                     from sold_page p), '[]'::jsonb),
                 'soldTotal', (select count(*)::int from sold_all where not quarantined),
                 'soldExcluded', (select count(*)::int from sold_all where quarantined),
                 'active', coalesce((select jsonb_agg(to_jsonb(p) order by p.distance_m, p.listing_id)
                                       from active_page p), '[]'::jsonb),
                 'activeTotal', (select count(*)::int from active_all),
                 'upcoming', coalesce((select jsonb_agg(to_jsonb(p) order by p.distance_m, p.court, p.case_no)
                                         from upcoming_page p), '[]'::jsonb),
                 'upcomingTotal', (select count(*)::int from upcoming_all),
                 'upcomingSweptAt', (select w.swept_at from gm_upcoming_sweeps w where w.court = o.court)
               )::text
          from o
        """;
    var params = new MapSqlParameterSource()
        .addValue("id", id).addValue("radius", radius).addValue("months", months).addValue("sameType", sameType);
    List<String> rows = jdbc.queryForList(sql, params, String.class);
    return rows.isEmpty() ? null : rows.get(0);
  }

  /**
   * 사건 문건·송달 내역과 재매각 이력(JSON 객체 문자열). 없는 매물이면 null.
   * <ul>
   * <li>docs·deliveries: 사건 단위(법원 + 사건번호)라 같은 사건의 모든 물건이 같은 목록을 본다. 최근 것부터.</li>
   * <li>fetchedAt: 마지막으로 수집에 성공한 시각. null 이면 아직 수집하지 않은 사건이다(문건이 없다는 뜻이 아니다).</li>
   * <li>voidedSales: 이 물건이 매각(kind_cd 01 · result_cd 001)된 뒤 다시 매각기일이 잡힌 경우의 앞선 매각.</li>
   * <li>paymentDefaults: 대금지급기한(kind_cd 03) 결과가 미납(result_cd 010)인 날짜.</li>
   * </ul>
   */
  public String caseDocsJson(long id) {
    String sql = """
        with o as materialized (
          select court, case_no, coalesce(nullif(item_no, ''), '1') as item_no from gm_listings where id = :id
        ), ev as (
          select e.id, e.kind, e.event_date, e.body, e.result, e.signal
            from gm_case_events e join o on e.court = o.court and e.case_no = o.case_no
        ), rs as (
          select r.dxdy_date, r.kind_cd, r.result_cd, r.sold_amount
            from gm_auction_results r join o
              on r.court = o.court and r.case_no = o.case_no and coalesce(nullif(r.item_no, ''), '1') = o.item_no
        )
        select jsonb_build_object(
                 'fetchedAt', (select f.fetched_at from gm_case_doc_fetches f
                                where f.court = o.court and f.case_no = o.case_no),
                 'docs', coalesce((select jsonb_agg(jsonb_build_object(
                                            'date', e.event_date, 'text', e.body, 'result', e.result, 'signal', e.signal)
                                          order by e.event_date desc, e.id desc)
                                     from ev e where e.kind = 'doc'), '[]'::jsonb),
                 'deliveries', coalesce((select jsonb_agg(jsonb_build_object(
                                            'date', e.event_date, 'text', e.body, 'result', e.result, 'signal', e.signal)
                                          order by e.event_date desc, e.id desc)
                                     from ev e where e.kind = 'delivery'), '[]'::jsonb),
                 'voidedSales', coalesce((select jsonb_agg(jsonb_build_object('date', v.dxdy_date, 'amount', v.amount)
                                          order by v.dxdy_date desc)
                                     from (select s.dxdy_date, max(s.sold_amount) as amount
                                             from rs s
                                            where s.kind_cd = '01' and s.result_cd = '001'
                                              and exists (select 1 from rs n where n.kind_cd = '01' and n.dxdy_date > s.dxdy_date)
                                            group by s.dxdy_date) v),
                                   '[]'::jsonb),
                 'paymentDefaults', coalesce((select jsonb_agg(d.dxdy_date order by d.dxdy_date desc)
                                     from (select distinct dxdy_date from rs where kind_cd = '03' and result_cd = '010') d),
                                   '[]'::jsonb)
               )::text
          from o
        """;
    List<String> rows = jdbc.queryForList(sql, new MapSqlParameterSource("id", id), String.class);
    return rows.isEmpty() ? null : rows.get(0);
  }

  /** 정비사업장 후보를 고르는 거리(m). 대표지번 한 점에서 잰 거리라 큰 구역을 놓치지 않을 만큼 넉넉히 잡는다. */
  private static final int ZONE_PROJECT_RADIUS_M = 1000;

  /**
   * 정비구역 표시(JSON 문자열). 매물이 없으면 null. 표시 전용이며 추천·정밀 평가에 쓰지 않는다.
   * <ul>
   * <li>status·zones·pnu·jibun·checkedAt: 필지의 토지이용계획에서 고른 정비사업 관련 지정(gm_listing_zones).
   *     아직 조회하지 않은 매물은 status 가 null 이다. status 가 ok 일 때만 zones 가 빈 것이 "해당 없음"이다.</li>
   * <li>projects: 서울 정비사업장 가운데 매물과 같은 자치구이고 대표지번이 1km 안인 곳(가까운 순 5곳)과 진행단계.
   *     대표지번은 구역 안의 한 필지일 뿐이라 매물이 그 구역 안이라는 뜻이 아니다. 서울 밖 매물은 projectsCovered 가 false.</li>
   * </ul>
   */
  public String zonesJson(long id) {
    String sql = """
        with o as materialized (
          select id, address, lat, lng, left(coalesce(address, ''), 2) = '서울' as in_seoul from gm_listings where id = :id
        ), near as (
          select p.name, p.kind, p.stage, p.gu, p.lot, p.map_id, g.d
            from gm_redevelopment_projects p
            cross join o
            cross join lateral (
              select 6371000 * 2 * asin(sqrt(least(1.0,
                       power(sin(radians(p.lat - o.lat) / 2), 2)
                       + cos(radians(o.lat)) * cos(radians(p.lat)) * power(sin(radians(p.lng - o.lng) / 2), 2)))) as d
            ) g
           where o.in_seoul and p.source = 'seoul'
             and position(' ' || p.gu || ' ' in o.address) > 0
             and p.lat between o.lat - :radius / 111000.0 and o.lat + :radius / 111000.0
             and p.lng between o.lng - :radius / (111000.0 * greatest(cos(radians(o.lat)), 0.01))
                           and o.lng + :radius / (111000.0 * greatest(cos(radians(o.lat)), 0.01))
             and g.d <= :radius
           order by g.d, p.name
           limit 5
        )
        select jsonb_build_object(
                 'status', z.status,
                 'checkedAt', z.checked_at,
                 'jibun', z.jibun,
                 'pnu', z.pnu,
                 'zones', coalesce(z.zones, '[]'::jsonb),
                 'geocoded', o.lat is not null and o.lng is not null,
                 'projectsCovered', o.in_seoul,
                 'projectsFetchedAt', (select max(p.fetched_at) from gm_redevelopment_projects p where p.source = 'seoul'),
                 'projectRadius', :radius,
                 'projects', coalesce((select jsonb_agg(jsonb_build_object(
                                                'name', n.name, 'kind', n.kind, 'stage', n.stage, 'gu', n.gu, 'lot', n.lot,
                                                'map_id', n.map_id, 'distance_m', round(n.d)::int)
                                              order by n.d, n.name)
                                         from near n), '[]'::jsonb)
               )::text
          from o
          left join gm_listing_zones z on z.listing_id = o.id
        """;
    MapSqlParameterSource params = new MapSqlParameterSource("id", id).addValue("radius", ZONE_PROJECT_RADIUS_M);
    List<String> rows = jdbc.queryForList(sql, params, String.class);
    return rows.isEmpty() ? null : rows.get(0);
  }


  /** 다음 회차 유찰 대기 레이더(JSON 배열 문자열) — 이번 회차 상한 초과이나 다음 저감가에서 수익성 충족하는 물건 */
  public String nextRoundWatchlistJson(int requestedLimit) {
    int limit = Math.max(1, Math.min(50, requestedLimit));
    String sql = """
        select coalesce(json_agg(t order by t.projected_net_margin_pct desc nulls last, t.sale_date asc nulls last), '[]'::json)::text
          from (
            select l.id as listing_id,
                   l.court,
                   l.case_no,
                   coalesce(nullif(l.item_no, ''), '1') as item_no,
                   l.property_type,
                   l.address,
                   l.sale_date::text as sale_date,
                   l.appraisal_value,
                   l.min_bid_price,
                   (loc.report->'profitAnalysis'->'nextRound'->>'nextMinBid')::bigint as next_min_bid,
                   (loc.report->'profitAnalysis'->'nextRound'->>'discountRatePct')::int as discount_rate_pct,
                   (loc.report->'profitAnalysis'->'nextRound'->>'hardCapBid')::bigint as hard_cap_bid,
                   (loc.report->'profitAnalysis'->'nextRound'->>'projectedNetMarginPct')::float8 as projected_net_margin_pct,
                   (loc.report->'profitAnalysis'->'nextRound'->>'projectedAfterTaxProfit')::bigint as projected_after_tax_profit,
                   loc.report->'profitAnalysis'->'nextRound'->>'reason' as reason,
                   r.risk_grade,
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
                      l.sale_date asc nulls last
             limit :limit
          ) t
        """;
    return jdbc.queryForObject(sql, new MapSqlParameterSource("limit", limit), String.class);
  }

  /** 최근 크롤 실행 로그 */
  public List<Map<String, Object>> crawlRuns() {
    return jdbc.getJdbcTemplate().queryForList(
        "select id, source, region, n_found, n_new, status, error, started_at, finished_at"
            + " from gm_crawl_runs order by started_at desc limit 20");
  }
}
