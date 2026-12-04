package com.gyeongmae.service;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import javax.sql.DataSource;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 온비드 공매(scripts/crawl-onbid.ts 가 채우는 gm_onbid_items·gm_onbid_results,
 * scripts/collect-onbid-details.ts 의 gm_onbid_details, scripts/collect-trust-notices.ts 의 gm_trust_notices) 조회.
 * 법원경매 목록·정밀 평가와 섞지 않는다 — 공매는 인도명령이 없고 명도책임이 공고마다 달라 같은 기준으로 비교할 수 없다.
 */
@Service
public class OnbidService {

  private static final Set<String> TYPES = Set.of("apartment", "villa", "officetel", "house", "land", "commercial", "other");
  private static final Set<String> SIDOS = Set.of("서울특별시", "경기도", "인천광역시");
  /** 매각 주체: 압류재산(권리 기초 목록이 오는 유형) → 신탁사(공고·의뢰 기관 이름에 "신탁") → 그 밖(국공유·기타). */
  private static final Set<String> SELLERS = Set.of("trust", "seizure", "public");
  private static final Set<String> NOTICE_REGIONS = Set.of("서울", "경기", "인천");
  /** 마지막 cltr_mng_no 는 페이지(offset)마다 순서가 흔들려 행이 겹치거나 빠지지 않게 하는 결정자. */
  private static final Map<String, String> SORTS = Map.of(
      "deadline", "bid_end_at asc nulls last, cltr_mng_no",
      "ratio", "min_ratio asc nulls last, bid_end_at asc nulls last, cltr_mng_no",
      "price", "min_bid_price asc nulls last, bid_end_at asc nulls last, cltr_mng_no",
      "fails", "fail_count desc, bid_end_at asc nulls last, cltr_mng_no");
  /** 개찰 결과 중 낙찰률 분모 — 취소·입찰마감(결과 대기)은 뺀다. 수의계약가능은 유찰 뒤 상태라 유찰로 센다. */
  private static final String DECIDED = "('낙찰', '유찰', '수의계약가능')";

  private final NamedParameterJdbcTemplate jdbc;

  public OnbidService(DataSource ds) {
    this.jdbc = new NamedParameterJdbcTemplate(ds);
  }

  /**
   * 입찰 예정·진행 물건. 같은 물건관리번호의 회차 중 가장 이른 회차 하나만 보인다.
   * 최근 3일 수집에서 빠진 물건(취소·종결)은 숨긴다.
   */
  public Map<String, Object> items(
      String sido, String type, String q, String seller, boolean noShare, String sort, int limit, int offset) {
    String sql = """
        with cur as (
          select distinct on (cltr_mng_no) *
            from gm_onbid_items
           where last_seen_at > now() - interval '3 days'
             and (bid_end_at is null or bid_end_at >= now())
           order by cltr_mng_no, bid_begin_at asc nulls last, pbct_cdtn_no
        ), f as (
          select cltr_mng_no, pbct_cdtn_no, onbid_cltr_no, pbanc_no, pbct_no, prpt_div_cd, prpt_div, name, sido, sgg,
                 usage_mid, usage_small, property_type, appraisal_value, min_bid_price,
                 case when appraisal_value > 0 and min_bid_price > 0 then min_bid_price::float8 / appraisal_value end as min_ratio,
                 fail_count, bid_round,
                 -- KST 'YYYY-MM-DD HH24:MI' 문자열: 화면에 그대로 쓰고, 사전순이 시간순이라 정렬에도 그대로 쓴다.
                 to_char(bid_begin_at at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI') as bid_begin_at,
                 to_char(bid_end_at at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI') as bid_end_at,
                 status, private_contract, share_sale, bundle_sale,
                 eviction_by, land_m2, building_m2, org_name,
                 case when prpt_div_cd = '0007' then 'seizure'
                      when strpos(coalesce(org_name, ''), '신탁') > 0
                        or strpos(coalesce(raw_json->>'orgNm', ''), '신탁') > 0 then 'trust'
                      else 'public' end as seller,
                 exists (select 1 from gm_onbid_details d
                          where d.cltr_mng_no = cur.cltr_mng_no and d.pbct_cdtn_no = cur.pbct_cdtn_no
                            and (d.detail is not null or d.bid is not null)) as has_detail,
                 exists (select 1 from gm_onbid_details d
                          where d.cltr_mng_no = cur.cltr_mng_no and d.pbct_cdtn_no = cur.pbct_cdtn_no
                            and d.detail is null and d.bid is null
                            and d.detail_fetched_at is not null and d.bid_fetched_at is not null) as detail_empty
            from cur
           where (cast(:sido as text) is null or sido = cast(:sido as text))
             and (cast(:type as text) is null or property_type = cast(:type as text))
             and (cast(:q as text) is null or strpos(name, cast(:q as text)) > 0 or cltr_mng_no = cast(:q as text))
             and (not :noShare or not share_sale)
        )
        select f.*, count(*) over () as total from f
         where (cast(:seller as text) is null or seller = cast(:seller as text))
         order by %s limit :limit offset :offset
        """.formatted(SORTS.getOrDefault(sort, SORTS.get("deadline")));
    var params = new MapSqlParameterSource()
        // Set.of 는 contains(null) 에서 NPE 를 던진다 — 필터를 안 건 요청은 null 로 온다.
        .addValue("sido", sido != null && SIDOS.contains(sido) ? sido : null)
        .addValue("type", type != null && TYPES.contains(type) ? type : null)
        .addValue("q", q == null || q.isBlank() ? null : q.trim())
        .addValue("seller", seller != null && SELLERS.contains(seller) ? seller : null)
        .addValue("noShare", noShare)
        .addValue("limit", Math.max(1, Math.min(200, limit)))
        .addValue("offset", Math.max(0, offset));
    List<Map<String, Object>> rows = jdbc.queryForList(sql, params);
    long total = rows.isEmpty() ? 0L : ((Number) rows.get(0).get("total")).longValue();
    rows.forEach(r -> r.remove("total"));
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("total", total);
    out.put("items", rows);
    out.put("syncedAt", jdbc.queryForObject(
        "select to_char(max(last_seen_at) at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI') from gm_onbid_items",
        new MapSqlParameterSource(), String.class));
    return out;
  }

  /**
   * 한 공매조건의 상세·입찰정보(정규화한 jsonb 그대로). 목록에 없는 물건이면 null(404).
   * 아직 받지 않았으면 detail·bid·*FetchedAt 이 모두 null, 받았는데 온비드가 자료를 주지 않았으면 *FetchedAt 만 있다.
   */
  public String detailJson(String cltrMngNo, long pbctCdtnNo) {
    List<String> rows = jdbc.queryForList("""
        select jsonb_build_object(
                 'detail', d.detail,
                 'bid', d.bid,
                 'detailFetchedAt', to_char(d.detail_fetched_at at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI'),
                 'bidFetchedAt', to_char(d.bid_fetched_at at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI')
               )::text
          from gm_onbid_items i
          left join gm_onbid_details d on d.cltr_mng_no = i.cltr_mng_no and d.pbct_cdtn_no = i.pbct_cdtn_no
         where i.cltr_mng_no = :cltrMngNo and i.pbct_cdtn_no = :pbctCdtnNo
        """,
        new MapSqlParameterSource().addValue("cltrMngNo", cltrMngNo).addValue("pbctCdtnNo", pbctCdtnNo),
        String.class);
    return rows.isEmpty() ? null : rows.get(0);
  }

  /**
   * 신탁사 자체 공매 공고 — 수도권(또는 region 하나)의 최근 90일 게시분 200건까지와 신탁사별 마지막 수집 시각.
   * 게시일을 읽지 못한 공고는 처음 본 날로 기간을 가린다.
   */
  public Map<String, Object> trustNotices(String region) {
    var params = new MapSqlParameterSource()
        .addValue("region", region != null && NOTICE_REGIONS.contains(region) ? region : null);
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("notices", jdbc.queryForList("""
        select source, title, status, posted_on::text as posted_on, url, region
          from gm_trust_notices
         where region <> 'other'
           and (cast(:region as text) is null or region = cast(:region as text))
           and coalesce(posted_on, (first_seen_at at time zone 'Asia/Seoul')::date) >= current_date - 90
         order by posted_on desc nulls last, source, key desc
         limit 200
        """, params));
    out.put("sources", jdbc.queryForList("""
        select source,
               to_char(max(last_seen_at) at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI') as last_seen_at,
               count(*)::int as count
          from gm_trust_notices
         group by source
         order by source
        """, new MapSqlParameterSource()));
    return out;
  }

  /** 개찰 결과 통계 — 월별·종류별·시도별 낙찰률과 낙찰가율(낙찰가 ÷ 감정가), 낙찰 건의 평균 유효 입찰자 수. */
  public Map<String, Object> stats(int requestedMonths) {
    int months = Math.max(1, Math.min(24, requestedMonths));
    String base = """
        with r as (
          select opened_at, property_type, sido, status = '낙찰' as sold, valid_bidders,
                 case when status = '낙찰' and appraisal_value > 0 and winning_bid > 0
                      then winning_bid::float8 / appraisal_value end as ratio
            from gm_onbid_results
           where status in %s
             and opened_at >= now() - make_interval(months => :months)
        )
        select %s as bucket,
               count(*)::int as rows,
               count(*) filter (where sold)::int as sold,
               avg(case when sold then 1.0 else 0.0 end) as sale_rate,
               percentile_cont(0.25) within group (order by ratio) as p25_ratio,
               percentile_cont(0.5) within group (order by ratio) as median_ratio,
               percentile_cont(0.75) within group (order by ratio) as p75_ratio,
               avg(valid_bidders) filter (where sold) as avg_bidders
          from r
         group by 1
         %s
        """;
    var params = new MapSqlParameterSource().addValue("months", months);
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("months", months);
    out.put("coverageFrom", jdbc.queryForObject(
        "select min(opened_at)::date::text from gm_onbid_results", new MapSqlParameterSource(), String.class));
    out.put("byMonth", jdbc.queryForList(
        base.formatted(DECIDED, "to_char(opened_at at time zone 'Asia/Seoul', 'YYYY-MM')", "order by 1"), params));
    out.put("byType", jdbc.queryForList(base.formatted(DECIDED, "property_type", "order by rows desc"), params));
    out.put("bySido", jdbc.queryForList(base.formatted(DECIDED, "sido", "order by rows desc"), params));
    return out;
  }
}
