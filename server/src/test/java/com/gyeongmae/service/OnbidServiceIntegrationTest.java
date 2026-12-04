package com.gyeongmae.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;

/** 운영 DB 의 테이블 모양을 본뜬 임시 테이블로 공매 조회를 확인한다(운영 행은 건드리지 않는다). */
class OnbidServiceIntegrationTest {

  private static final ObjectMapper JSON = new ObjectMapper();
  private static Connection connection;
  private static OnbidService service;

  @BeforeAll
  static void setUpDatabase() throws Exception {
    assumeTrue("1".equals(System.getenv("RUN_PRECISION_DB_TESTS")));
    String jdbcUrl = System.getenv().getOrDefault(
        "DB_JDBC_URL", "jdbc:postgresql://127.0.0.1:5432/gyeongmae");
    String user = System.getenv().getOrDefault("DB_USER", "gm_app");
    String password = System.getenv("DB_PASSWORD");
    assumeTrue(password != null && !password.isBlank());

    connection = DriverManager.getConnection(jdbcUrl, user, password);
    try (Statement statement = connection.createStatement()) {
      for (String table : new String[] {"gm_onbid_items", "gm_onbid_details", "gm_trust_notices"}) {
        statement.execute("create temporary table " + table
            + " as select * from public." + table + " with no data");
      }
      // T-1: 압류재산 아파트(상세 받음), 회차가 둘이라 이른 회차만 보인다. T-2: 신탁(의뢰기관 이름에 신탁, 상세 안 받음).
      // T-3: 국유(받았지만 온비드가 자료를 주지 않음). T-4: 의뢰기관은 비었고 원문 orgNm 에만 신탁, 입찰정보만 받음.
      // T-5: 마감 지남(목록에서 빠짐).
      statement.execute("""
          insert into gm_onbid_items (
            cltr_mng_no, pbct_cdtn_no, onbid_cltr_no, pbanc_no, pbct_no, prpt_div_cd, prpt_div, name, sido, sgg,
            property_type, appraisal_value, min_bid_price, fail_count, bid_begin_at, bid_end_at, status,
            private_contract, share_sale, bundle_sale, org_name, raw_json, last_seen_at
          ) values
            ('T-1', 11, 1, 1, 1, '0007', '압류재산', '서울 구로구 고척동 1', '서울특별시', '구로구', 'apartment', 500000000, 400000000, 1,
             now() + interval '1 day', now() + interval '3 days', '입찰준비중', false, false, false, '구로세무서', '{}', now()),
            ('T-1', 12, 1, 1, 1, '0007', '압류재산', '서울 구로구 고척동 1', '서울특별시', '구로구', 'apartment', 500000000, 360000000, 1,
             now() + interval '8 days', now() + interval '10 days', '입찰준비중', false, false, false, '구로세무서', '{}', now()),
            ('T-2', 21, 2, 2, 2, '0005', '기타일반재산', '경기 파주시 야당동 1', '경기도', '파주시', 'villa', 300000000, 300000000, 0,
             now() + interval '1 day', now() + interval '2 days', '입찰준비중', false, false, false, '가나자산신탁(주)', '{}', now()),
            ('T-3', 31, 3, 3, 3, '0010', '국유재산', '인천 서구 검암동 1', '인천광역시', '서구', 'land', 100000000, 100000000, 0,
             now() + interval '1 day', now() + interval '4 days', '입찰준비중', false, false, false, '한국자산관리공사', '{}', now()),
            ('T-4', 41, 4, 4, 4, '0005', '기타일반재산', '서울 강서구 화곡동 1', '서울특별시', '강서구', 'villa', 200000000, 200000000, 0,
             now() + interval '1 day', now() + interval '5 days', '입찰준비중', false, false, false, null, '{"orgNm":"다라신탁"}', now()),
            ('T-5', 51, 5, 5, 5, '0007', '압류재산', '서울 구로구 고척동 2', '서울특별시', '구로구', 'apartment', 500000000, 400000000, 1,
             now() - interval '9 days', now() - interval '7 days', '입찰마감', false, false, false, '구로세무서', '{}', now())
          """);
      statement.execute("""
          insert into gm_onbid_details (cltr_mng_no, pbct_cdtn_no, detail, bid, list_mdfcn_dt, detail_fetched_at, bid_fetched_at) values
            ('T-1', 11, '{"jibunAddress":"서울특별시 구로구 고척동 1","leases":[{"name":"홍○○"}]}', '{"deposit":"최저입찰가의 10%"}',
             '20261202153012', timestamptz '2026-12-04 06:10:00+09', timestamptz '2026-12-04 06:10:01+09'),
            ('T-3', 31, null, null, null, timestamptz '2026-12-04 06:11:00+09', timestamptz '2026-12-04 06:11:01+09'),
            ('T-4', 41, null, '{"deposit":"10%"}', null, null, timestamptz '2026-12-04 06:12:00+09')
          """);
      statement.execute("""
          insert into gm_trust_notices (source, key, title, status, posted_on, url, region, first_seen_at, last_seen_at) values
            ('woori', '1', '서울특별시 강서구 화곡동 다세대', '진행', current_date - 1, 'https://www.wooriat.com/item/vendue/detail/1', '서울', now(), now()),
            ('woori', '2', '부산광역시 기장군 토지', '진행', current_date, 'https://www.wooriat.com/item/vendue/detail/2', 'other', now(), now()),
            ('hana', '3', '인천광역시 남동구 논현동 지식산업센터', '진행', current_date - 2, 'https://www.hanatrust.com/x?seq=3', '인천', now(), now() - interval '5 days'),
            ('hana', '4', '경기도 파주시 야당동 상가', '종료', current_date - 120, 'https://www.hanatrust.com/x?seq=4', '경기', now() - interval '120 days', now() - interval '100 days'),
            ('koramco', '5', '경기도 광주시 오포읍 창고', '진행중', null, 'https://www.koramco.com/ko/pubsaleView?post_id=5', '경기', now() - interval '3 days', now()),
            ('koramco', '6', '경기도 용인시 상가', '진행중', null, 'https://www.koramco.com/ko/pubsaleView?post_id=6', '경기', now() - interval '200 days', now())
          """);
    }
    service = new OnbidService(new SingleConnectionDataSource(connection, true));
  }

  @AfterAll
  static void closeDatabase() throws Exception {
    if (connection != null) connection.close();
  }

  @SuppressWarnings("unchecked")
  private static List<Map<String, Object>> rows(Map<String, Object> response, String key) {
    return (List<Map<String, Object>>) response.get(key);
  }

  private static List<Map<String, Object>> items(String seller) {
    return rows(service.items(null, null, null, seller, false, "deadline", 100, 0), "items");
  }

  private static List<String> column(List<Map<String, Object>> rows, String key) {
    return rows.stream().map(r -> (String) r.get(key)).toList();
  }

  @Test
  void itemsCarrySellerAndDetailFlagForTheCurrentRound() {
    List<Map<String, Object>> all = items(null);
    assertEquals(List.of("T-2", "T-1", "T-3", "T-4"), column(all, "cltr_mng_no"));
    Map<String, Object> seized = all.get(1);
    assertEquals(11L, ((Number) seized.get("pbct_cdtn_no")).longValue());
    assertEquals("seizure", seized.get("seller"));
    assertEquals(true, seized.get("has_detail"));
    assertEquals("trust", all.get(0).get("seller"));
    assertEquals(false, all.get(0).get("has_detail"));
    assertEquals(false, all.get(0).get("detail_empty"));
    assertEquals(false, seized.get("detail_empty"));
    // 받았지만 온비드가 자료를 주지 않은 물건은 상세가 없는 것으로 표시한다.
    assertEquals("public", all.get(2).get("seller"));
    assertEquals(false, all.get(2).get("has_detail"));
    assertEquals(true, all.get(2).get("detail_empty"));
    // 의뢰기관이 비어도 공고기관(orgNm)에 신탁이 있으면 신탁. 한쪽만 받았어도 볼 것이 있다.
    assertEquals("trust", all.get(3).get("seller"));
    assertEquals(true, all.get(3).get("has_detail"));
    assertEquals(false, all.get(3).get("detail_empty"));
  }

  @Test
  void sellerFilterNarrowsRowsAndTotal() {
    assertEquals(List.of("T-2", "T-4"), column(items("trust"), "cltr_mng_no"));
    assertEquals(List.of("T-1"), column(items("seizure"), "cltr_mng_no"));
    assertEquals(List.of("T-3"), column(items("public"), "cltr_mng_no"));
    assertEquals(2L, service.items(null, null, null, "trust", false, "deadline", 1, 0).get("total"));
    // 모르는 값은 필터 없음으로 읽는다.
    assertEquals(4, items("unknown").size());
    assertEquals(
        List.of("T-4"),
        column(rows(service.items("서울특별시", "villa", null, "trust", false, "deadline", 100, 0), "items"), "cltr_mng_no"));
  }

  @Test
  void detailDistinguishesFetchedNotFetchedEmptyAndUnknown() throws Exception {
    JsonNode fetched = JSON.readTree(service.detailJson("T-1", 11));
    assertEquals("서울특별시 구로구 고척동 1", fetched.path("detail").path("jibunAddress").asText());
    assertEquals("홍○○", fetched.path("detail").path("leases").get(0).path("name").asText());
    assertEquals("최저입찰가의 10%", fetched.path("bid").path("deposit").asText());
    assertEquals("2026-12-04 06:10", fetched.path("detailFetchedAt").asText());
    assertEquals("2026-12-04 06:10", fetched.path("bidFetchedAt").asText());

    JsonNode pending = JSON.readTree(service.detailJson("T-2", 21));
    assertTrue(pending.path("detail").isNull());
    assertTrue(pending.path("bid").isNull());
    assertTrue(pending.path("detailFetchedAt").isNull());
    assertTrue(pending.path("bidFetchedAt").isNull());

    JsonNode empty = JSON.readTree(service.detailJson("T-3", 31));
    assertTrue(empty.path("detail").isNull());
    assertEquals("2026-12-04 06:11", empty.path("detailFetchedAt").asText());

    JsonNode half = JSON.readTree(service.detailJson("T-4", 41));
    assertTrue(half.path("detail").isNull());
    assertTrue(half.path("detailFetchedAt").isNull());
    assertEquals("10%", half.path("bid").path("deposit").asText());

    // 다른 회차(받지 않음)·없는 물건·없는 회차
    assertTrue(JSON.readTree(service.detailJson("T-1", 12)).path("detail").isNull());
    assertNull(service.detailJson("T-9", 11));
    assertNull(service.detailJson("T-1", 99));
  }

  @Test
  void trustNoticesShowRecentCapitalRegionRowsAndPerSourceFreshness() {
    Map<String, Object> all = service.trustNotices(null);
    List<Map<String, Object>> notices = rows(all, "notices");
    // 수도권만, 게시 90일 안(게시일이 없으면 처음 본 날 기준), 게시일 내림차순·게시일 없는 것은 끝.
    assertEquals(
        List.of("서울특별시 강서구 화곡동 다세대", "인천광역시 남동구 논현동 지식산업센터", "경기도 광주시 오포읍 창고"),
        column(notices, "title"));
    assertEquals("woori", notices.get(0).get("source"));
    assertEquals("https://www.wooriat.com/item/vendue/detail/1", notices.get(0).get("url"));
    assertNull(notices.get(2).get("posted_on"));
    assertFalse(notices.stream().anyMatch(n -> "other".equals(n.get("region"))));

    List<Map<String, Object>> sources = rows(all, "sources");
    assertEquals(List.of("hana", "koramco", "woori"), column(sources, "source"));
    assertEquals(2, sources.get(0).get("count"));
    assertTrue(((String) sources.get(0).get("last_seen_at")).matches("\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}"));

    assertEquals(List.of("인천광역시 남동구 논현동 지식산업센터"), column(rows(service.trustNotices("인천"), "notices"), "title"));
    // 수도권이 아닌 값은 필터 없음(수도권 전체)으로 읽는다.
    assertEquals(3, rows(service.trustNotices("부산"), "notices").size());
  }
}
