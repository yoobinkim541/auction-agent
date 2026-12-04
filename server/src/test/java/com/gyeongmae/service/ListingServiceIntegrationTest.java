package com.gyeongmae.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;

class ListingServiceIntegrationTest {

  private static final long ITEM_ONE_ID = 9_100_001L;
  private static final long ITEM_TWO_ID = 9_100_002L;
  private static final String CASE_NO = "2099타경9100";
  private static final ObjectMapper JSON = new ObjectMapper();
  private static Connection connection;
  private static ListingService service;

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
      for (String table : new String[] {
          "gm_listings", "gm_rights_analysis", "gm_location_analysis", "gm_scores",
          "gm_precision_evaluations", "gm_ml_price_calibration", "gm_listing_docs",
          "gm_decision_events", "gm_listing_photos", "gm_fieldwork_notes"
      }) {
        statement.execute("create temporary table " + table
            + " as select * from public." + table + " with no data");
      }
      statement.execute("""
          insert into gm_listings (
            id, case_no, item_no, court, address, property_type, appraisal_value,
            min_bid_price, fail_count, sale_date, area_m2, source, source_url,
            is_favorite, inq_cnt, interest_cnt, crawled_at
          ) values
            (9100001, '2099타경9100', '1', '테스트법원', '물건 1', 'apartment', 300000000,
             180000000, 1, '2099-09-01', 59.0, 'courtauction', null, false, 0, 0, now()),
            (9100002, '2099타경9100', '2', '테스트법원', '물건 2', 'apartment', 500000000,
             250000000, 2, '2099-09-02', 84.0, 'courtauction', null, false, 0, 0, now())
          """);
      statement.execute("""
          insert into gm_precision_evaluations (
            listing_id, status, confidence, conservative_value, recommended_bid, hard_cap_bid,
            reason_codes, strengths, risks, required_checks, evaluator_version, input_hash, evaluated_at
          ) values (
            9100002, 'hold', 'low', 450000000, null, 300000000,
            '["STALE_RIGHTS_ANALYSIS"]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
            'precision-v1', 'fixture', now()
          )
          """);
      statement.execute("""
          insert into gm_decision_events (
            id, listing_id, decision, reason_code, note, target_bid, precision_snapshot, created_at
          ) values
            (1, 9100001, 'reviewing', null, 'item one', null, '{}'::jsonb, now()),
            (2, 9100002, 'hold', 'data_missing', 'item two', null, '{}'::jsonb, now())
          """);
      // 주변 낙찰 사례 — 기준 9200000 (37.0, 127.0). 위도 0.001도 = 111.19m.
      for (String table : new String[] {"gm_auction_results", "gm_outcome_trust"}) {
        statement.execute("create temporary table " + table
            + " as select * from public." + table + " with no data");
      }
      statement.execute("""
          insert into gm_listings (
            id, case_no, item_no, court, address, property_type, appraisal_value,
            min_bid_price, fail_count, sale_date, source, is_favorite, crawled_at, lat, lng
          ) values
            (9200000, '2099타경9200', '1', '테스트법원', '기준', 'villa', 100000000, 80000000, 0, current_date + 30, 'courtauction', false, now(), 37.0, 127.0),
            (9200001, '2099타경9201', '1', '테스트법원', '같은 유형 낙찰', 'villa', 100000000, 64000000, 1, current_date - 60, 'courtauction', false, now(), 37.0018, 127.0),
            (9200002, '2099타경9202', '1', '테스트법원', '다른 유형 낙찰', 'officetel', 100000000, 70000000, 0, current_date - 30, 'courtauction', false, now(), 37.0045, 127.0),
            (9200003, '2099타경9203', '1', '테스트법원', '신뢰 판정이 격리한 낙찰', 'villa', 100000000, 80000000, 0, current_date - 30, 'courtauction', false, now(), 37.0027, 127.0),
            (9200011, '2099타경9211', '1', '테스트법원', '신뢰 판정이 없는 이상 낙찰가율', 'villa', 100000000, 80000000, 0, current_date - 30, 'courtauction', false, now(), 37.0020, 127.0),
            (9200012, '2099타경9212', '1', '테스트법원', '신뢰 판정이 없는 낮은 낙찰가율', 'villa', 100000000, 80000000, 0, current_date - 30, 'courtauction', false, now(), 37.0022, 127.0),
            (9200004, '2099타경9204', '1', '테스트법원', '매각기일 아닌 결과', 'villa', 100000000, 80000000, 0, current_date - 30, 'courtauction', false, now(), 37.0036, 127.0),
            (9200005, '2099타경9205', '1', '테스트법원', '반경 끝 진행', 'villa', 100000000, 80000000, 0, current_date + 10, 'courtauction', false, now(), 37.04492, 127.0),
            (9200006, '2099타경9206', '1', '테스트법원', '수집이 끊긴 진행', 'villa', 100000000, 80000000, 0, current_date + 10, 'courtauction', false, now() - interval '30 days', 37.0009, 127.0),
            (9200007, '2099타경9207', '1', '테스트법원', '오늘 이미 매각', 'villa', 100000000, 80000000, 0, current_date, 'courtauction', false, now(), 37.0013, 127.0),
            (9200008, '2099타경9200', '1', '테스트법원', '기준과 같은 사건의 다른 수집원(더 최근 수집)', 'villa', 100000000, 80000000, 0, current_date + 30, 'deonakchal', false, now() + interval '1 hour', 37.0004, 127.0),
            (9200009, '2099타경9209', '1', '테스트법원', '30개월 전 낙찰', 'villa', 100000000, 80000000, 0, current_date - 900, 'courtauction', false, now(), 37.0011, 127.0),
            (9200010, '2099타경9210', '1', '테스트법원', '가까운 진행', 'villa', 100000000, 80000000, 2, current_date + 5, 'courtauction', false, now(), 37.0005, 127.0)
          """);
      statement.execute("""
          insert into gm_auction_results (id, case_no, item_no, court, dxdy_date, kind_cd, result_cd, min_price, sold_amount, sold, captured_at) values
            (9201, '2099타경9201', '',  '테스트법원', current_date - 90, '01', '002', 80000000, null, false, now()),
            (9202, '2099타경9201', '',  '테스트법원', current_date - 75, '02', '003', null, null, false, now()),
            (9203, '2099타경9201', '',  '테스트법원', current_date - 60, '01', '001', 64000000, 80000000, true, now()),
            (9204, '2099타경9202', '1', '테스트법원', current_date - 30, '01', '001', 70000000, 70000000, true, now()),
            (9205, '2099타경9203', '1', '테스트법원', current_date - 30, '01', '001', 80000000, 85000000, true, now()),
            (9209, '2099타경9211', '1', '테스트법원', current_date - 30, '01', '001', 80000000, 160000000, true, now()),
            (9210, '2099타경9212', '1', '테스트법원', current_date - 30, '01', '001', 80000000, 15000000, true, now()),
            (9206, '2099타경9204', '1', '테스트법원', current_date - 30, '02', '003', null, 90000000, true, now()),
            (9207, '2099타경9207', '1', '테스트법원', current_date, '01', '001', 80000000, 85000000, true, now()),
            (9208, '2099타경9209', '1', '테스트법원', current_date - 900, '01', '001', 80000000, 90000000, true, now())
          """);
      statement.execute("""
          insert into gm_outcome_trust (court, case_no, item_no, sale_date, status, sale_ratio, evaluator_version, sold, appraisal_value, sold_amount) values
            ('테스트법원', '2099타경9203', '1', current_date - 30, 'quarantined', 0.85, 'fixture', true, 100000000, 85000000),
            ('테스트법원', '2099타경9201', '',  current_date - 60, 'trusted', 0.8, 'fixture', true, 100000000, 80000000)
          """);
      // 경매 예정 사건 — 기준 9200000 (37.0, 127.0) 주변. 위도 0.001도 = 111.19m.
      for (String table : new String[] {"gm_upcoming_cases", "gm_upcoming_sweeps"}) {
        statement.execute("create temporary table " + table
            + " as select * from public." + table + " with no data");
      }
      statement.execute("""
          insert into gm_upcoming_cases (court, case_no, dept, list_kind, object_count, sido, sigungu, dong, address,
                                         decided_on, claim_deadline, lat, lng) values
            ('테스트법원', '2099타경9301', '경매1계', '03', 1, '시', '구', '동', '가까운 예정', current_date - 40, current_date + 30, 37.0010, 127.0),
            ('테스트법원', '2099타경9302', '경매1계', '03', 1, '시', '구', '동', '종기가 1년 넘게 지난 예정', current_date - 500, current_date - 400, 37.0020, 127.0),
            ('테스트법원', '2099타경9210', '경매1계', '03', 1, '시', '구', '동', '이미 매각공고가 난 사건', current_date - 200, current_date - 100, 37.0005, 127.0),
            ('테스트법원', '2099타경9303', '경매1계', '01', 2, '시', '구', '동', '좌표 없는 예정', current_date - 40, current_date + 30, null, null),
            ('다른법원',   '2099타경9304', '경매2계', '01', 3, '시', '구', '동', '종기는 지났지만 매각공고 전', current_date - 120, current_date - 10, 37.0030, 127.0),
            ('테스트법원', '2099타경9305', '경매1계', '02', 1, '시', '구', '동', '반경 밖 예정', current_date - 40, current_date + 30, 37.0200, 127.0),
            ('테스트법원', '2099타경9306', '경매1계', '02', 1, '시', '구', '동', '종기를 모르는 예정', current_date - 40, null, 37.0040, 127.0),
            ('테스트법원', '2099타경9307', '경매1계', '02', 1, '시', '구', '동', '종기를 모르고 본 지 1년 넘은 예정', current_date - 500, null, 37.0041, 127.0)
          """);
      // 임시 테이블은 기본값을 물려받지 않아 처음 본 시각을 직접 넣는다.
      statement.execute("update gm_upcoming_cases set first_seen_at = now()");
      statement.execute("update gm_upcoming_cases set first_seen_at = now() - interval '400 days' where case_no = '2099타경9307'");
      // 공고를 훑은 적 없는 법원의 매물(다른 픽스처와 겹치지 않게 멀리 둔다).
      statement.execute("""
          insert into gm_listings (
            id, case_no, item_no, court, address, property_type, appraisal_value,
            min_bid_price, fail_count, sale_date, source, is_favorite, crawled_at, lat, lng
          ) values
            (9200900, '2099타경9900', '1', '미수집법원', '훑지 않은 법원의 매물', 'villa', 100000000, 80000000, 0, current_date + 30, 'courtauction', false, now(), 38.0, 128.0)
          """);
      statement.execute("""
          insert into gm_upcoming_cases (court, case_no, dept, list_kind, object_count, sido, sigungu, dong, address,
                                         decided_on, claim_deadline, lat, lng, first_seen_at) values
            ('미수집법원', '2099타경9901', '경매1계', '03', 1, '시', '구', '동', '훑지 않은 법원 매물 근처의 다른 법원 사건', current_date - 40, current_date + 30, 38.0010, 128.0, now())
          """);
      statement.execute("""
          insert into gm_upcoming_sweeps (court, swept_at, tried_at, n_depts, n_cases) values
            ('테스트법원', '2099-03-02T00:00:00Z', '2099-03-02T00:00:00Z', 9, 5)
          """);
      // 정비구역 — 기준 9400000 (37.6, 126.9, 서울 은평구). 위도 0.001도 = 111.19m.
      for (String table : new String[] {"gm_listing_zones", "gm_redevelopment_projects"}) {
        statement.execute("create temporary table " + table
            + " as select * from public." + table + " with no data");
      }
      statement.execute("""
          insert into gm_listings (
            id, case_no, item_no, court, address, property_type, appraisal_value,
            min_bid_price, fail_count, sale_date, source, is_favorite, crawled_at, lat, lng
          ) values
            (9400000, '2099타경9400', '1', '테스트법원', '서울특별시 은평구 갈현동 300-1 가동 101호', 'villa', 100000000, 80000000, 0, current_date + 30, 'courtauction', false, now(), 37.6, 126.9),
            (9400001, '2099타경9401', '1', '테스트법원', '서울특별시 은평구 갈현동 5', 'villa', 100000000, 80000000, 0, current_date + 30, 'courtauction', false, now(), null, null),
            (9400002, '2099타경9402', '1', '테스트법원', '경기도 고양시 덕양구 은평구 길 1', 'villa', 100000000, 80000000, 0, current_date + 30, 'courtauction', false, now(), 37.6, 126.9)
          """);
      statement.execute("""
          insert into gm_listing_zones (listing_id, status, jibun, pnu, zones, checked_at) values
            (9400000, 'ok', '서울특별시 은평구 갈현동 300-1', '1138010400103000001',
             '[{"code":"UDT100","name":"정비구역","kind":"redevelopment","relation":"inside"}]'::jsonb, '2099-04-01T00:00:00Z'),
            (9400002, 'not_found', '경기도 고양시 덕양구 길 1', null, '[]'::jsonb, '2099-04-02T00:00:00Z')
          """);
      statement.execute("""
          insert into gm_redevelopment_projects (source, key, gu, kind, name, lot, stage, map_id, lat, lng, fetched_at) values
            ('seoul', 'site:a', '은평구', '재개발(주택정비형)', '갈현1구역', '갈현동 300', '관리처분인가', 'MAP1', 37.6010, 126.9, '2099-04-03T00:00:00Z'),
            ('seoul', 'site:b', '은평구', '재건축', '먼 사업장', '불광동 1', '착공', null, 37.6200, 126.9, '2099-04-03T00:00:00Z'),
            ('seoul', 'site:c', '서대문구', '재건축', '다른 구 사업장', '홍제동 1', '착공', null, 37.6005, 126.9, '2099-04-03T00:00:00Z'),
            ('seoul', 'site:d', '은평구', '재건축', '좌표 없는 사업장', '갈현동 1', '착공', null, null, null, '2099-04-03T00:00:00Z'),
            ('other', 'x',      '은평구', '재건축', '다른 출처', '갈현동 2', '착공', null, 37.6002, 126.9, '2099-05-01T00:00:00Z'),
            ('seoul', 'site:e', '은평구', '가로주택정비', '가로1', '갈현동 11', '조합설립인가', null, 37.6020, 126.9, '2099-04-03T00:00:00Z'),
            ('seoul', 'site:f', '은평구', '가로주택정비', '가로2', '갈현동 12', '', null, 37.6030, 126.9, '2099-04-03T00:00:00Z'),
            ('seoul', 'site:g', '은평구', '가로주택정비', '가로3', '갈현동 13', '조합해산', null, 37.6040, 126.9, '2099-04-03T00:00:00Z'),
            ('seoul', 'site:h', '은평구', '가로주택정비', '가로4', '갈현동 14', '착공', null, 37.6050, 126.9, '2099-04-03T00:00:00Z'),
            ('seoul', 'site:i', '은평구', '가로주택정비', '가로5', '갈현동 15', '착공', null, 37.6060, 126.9, '2099-04-03T00:00:00Z')
          """);
      // 사건 문건·송달 — 사건 2099타경9100(물건 1·2). 물건 2 는 매각 뒤 대금 미납으로 다시 매각기일이 잡혔다.
      for (String table : new String[] {"gm_case_events", "gm_case_doc_fetches"}) {
        statement.execute("create temporary table " + table
            + " as select * from public." + table + " with no data");
      }
      statement.execute("""
          insert into gm_case_events (id, court, case_no, kind, event_date, body, seq, result, signal, notified) values
            (1, '테스트법원', '2099타경9100', 'doc', '2099-01-05', '감정인 김OO 감정평가서 제출', 1, '', null, true),
            (2, '테스트법원', '2099타경9100', 'doc', '2099-02-10', '유치권자 박OO 유치권신고서 제출', 1, '', 'lien_claim', true),
            (3, '테스트법원', '2099타경9100', 'delivery', '2099-01-20', '임차인 이OO 임차인통지서 발송', 1, '2099.01.22 도달', 'tenant_notice', true),
            (4, '다른법원', '2099타경9100', 'doc', '2099-03-01', '다른 법원의 같은 사건번호', 1, '', 'lien_claim', true)
          """);
      statement.execute("""
          insert into gm_case_doc_fetches (court, case_no, fetched_at, tried_at, n_docs, n_deliveries) values
            ('테스트법원', '2099타경9100', '2099-03-02T00:00:00Z', '2099-03-02T00:00:00Z', 2, 1)
          """);
      statement.execute("""
          insert into gm_auction_results (id, case_no, item_no, court, dxdy_date, kind_cd, result_cd, min_price, sold_amount, sold, captured_at) values
            (9301, '2099타경9100', '2', '테스트법원', current_date - 100, '01', '001', 250000000, 260000000, true, now()),
            (9302, '2099타경9100', '2', '테스트법원', current_date - 93, '02', '003', null, null, false, now()),
            (9303, '2099타경9100', '2', '테스트법원', current_date - 50, '03', '010', null, null, false, now()),
            (9304, '2099타경9100', '2', '테스트법원', current_date - 10, '01', '002', 250000000, null, false, now()),
            (9305, '2099타경9100', '1', '테스트법원', current_date - 10, '01', '001', 180000000, 190000000, true, now()),
            (9306, '2099타경9100', '1', '테스트법원', current_date - 200, '01', '001', 180000000, 185000000, true, now()),
            (9307, '2099타경9100', '',  '테스트법원', current_date - 200, '01', '001', 180000000, 185000000, true, now())
          """);
    }
    service = new ListingService(new SingleConnectionDataSource(connection, true));
  }

  @AfterAll
  static void closeDatabase() throws Exception {
    if (connection != null) connection.close();
  }

  @Test
  void multiItemDetailRequiresItemIdentityAndReturnsThatItemsPrecision() throws Exception {
    assertNull(service.detailJson(CASE_NO));

    JsonNode byItem = JSON.readTree(service.detailJson(CASE_NO, "2", null));
    assertEquals(ITEM_TWO_ID, byItem.path("id").asLong());
    assertEquals("2", byItem.path("item_no").asText());
    assertEquals("hold", byItem.path("precision").path("status").asText());

    JsonNode byId = JSON.readTree(service.detailByIdJson(ITEM_TWO_ID));
    assertEquals(ITEM_TWO_ID, byId.path("id").asLong());
    assertEquals("2", byId.path("item_no").asText());
  }

  @Test
  void detailCarriesCoordinatesForMapAndMarketLinks() throws Exception {
    JsonNode detail = JSON.readTree(service.detailByIdJson(9_200_000L));
    assertEquals(37.0, detail.path("lat").asDouble(), 1e-9);
    assertEquals(127.0, detail.path("lng").asDouble(), 1e-9);
    assertTrue(detail.hasNonNull("crawled_at"));
  }

  @Test
  void nearbyKeepsOnlyTrustedSaleDayResultsOfTheSameType() throws Exception {
    JsonNode near = JSON.readTree(service.nearbyJson(9_200_000L, 1000, 24, true));

    assertTrue(near.path("geocoded").asBoolean());
    assertEquals("villa", near.path("propertyType").asText());
    // 9201·9207 만 남는다: 9202 다른 유형, 9204 매각기일 결과 아님,
    // 9203 은 신뢰 판정이 격리(낙찰가율은 정상), 9211·9212 는 신뢰 판정 행이 없지만 낙찰가율 160%·15%.
    assertEquals(2, near.path("soldTotal").asInt());
    assertEquals(3, near.path("soldExcluded").asInt());
    JsonNode first = near.path("sold").get(0);
    assertEquals(9_200_007L, first.path("listing_id").asLong()); // 최근 기일 먼저
    JsonNode second = near.path("sold").get(1);
    assertEquals(9_200_001L, second.path("listing_id").asLong());
    assertEquals(80_000_000L, second.path("sold_amount").asLong());
    assertEquals(1, second.path("fail_count").asInt()); // 유찰 1회 — 매각기일 아닌 기일(kind 02)은 세지 않는다
    assertEquals(200, second.path("distance_m").asInt());

    JsonNode allTypes = JSON.readTree(service.nearbyJson(9_200_000L, 1000, 24, false));
    assertEquals(3, allTypes.path("soldTotal").asInt());
    JsonNode longer = JSON.readTree(service.nearbyJson(9_200_000L, 1000, 36, true));
    assertEquals(3, longer.path("soldTotal").asInt()); // 30개월 전 낙찰 포함
  }

  @Test
  void nearbyActiveExcludesSelfStaleAndAlreadySoldRows() throws Exception {
    JsonNode near = JSON.readTree(service.nearbyJson(9_200_000L, 1000, 24, true));
    // 9210 만: 9208 은 기준과 같은 사건, 9206 은 수집이 끊김, 9207 은 오늘 매각됨, 9205 는 반경 밖.
    assertEquals(1, near.path("activeTotal").asInt());
    assertEquals(9_200_010L, near.path("active").get(0).path("listing_id").asLong());
    assertEquals(2, near.path("active").get(0).path("fail_count").asInt());

    // 반경 5km 의 끝(약 4,995m)에 있는 매물이 위·경도 상자에서 잘리지 않는다. 요청 반경은 5km 로 제한된다.
    JsonNode wide = JSON.readTree(service.nearbyJson(9_200_000L, 999_999, 24, true));
    assertEquals(5000, wide.path("radius").asInt());
    assertEquals(2, wide.path("activeTotal").asInt());
    int edge = wide.path("active").get(1).path("distance_m").asInt();
    assertTrue(edge > 4990 && edge <= 5000, "distance " + edge);
  }

  @Test
  void nearbyUpcomingKeepsOnlyUnlistedRecentCasesWithCoordinates() throws Exception {
    JsonNode near = JSON.readTree(service.nearbyJson(9_200_000L, 1000, 24, true));
    // 9301·9304·9306 만: 9302 는 종기가 1년 넘게 지남, 9210 은 이미 매물 목록에 있음, 9303 은 좌표 없음, 9305 는 반경 밖,
    // 9307 은 종기를 모르는데 처음 본 지 1년이 넘음.
    assertEquals(3, near.path("upcomingTotal").asInt());
    JsonNode first = near.path("upcoming").get(0);
    assertEquals("2099타경9301", first.path("case_no").asText());
    assertEquals("테스트법원", first.path("court").asText());
    assertEquals("가까운 예정", first.path("address").asText());
    assertEquals("03", first.path("list_kind").asText());
    assertEquals(111, first.path("distance_m").asInt());
    assertEquals(java.time.LocalDate.now().plusDays(30).toString(), first.path("claim_deadline").asText());
    JsonNode second = near.path("upcoming").get(1);
    assertEquals("2099타경9304", second.path("case_no").asText());
    assertEquals(3, second.path("object_count").asInt());
    JsonNode third = near.path("upcoming").get(2);
    assertEquals("2099타경9306", third.path("case_no").asText());
    assertTrue(third.path("claim_deadline").isNull());
    // 수집 시각은 기준 매물 법원의 것.
    assertTrue(near.path("upcomingSweptAt").asText().startsWith("2099-03-02"), near.path("upcomingSweptAt").asText());

    // 예정 사건에는 물건 종류가 없어 "같은 유형만"과 무관하게 같은 목록이다.
    assertEquals(3, JSON.readTree(service.nearbyJson(9_200_000L, 1000, 24, false)).path("upcomingTotal").asInt());
    assertEquals(4, JSON.readTree(service.nearbyJson(9_200_000L, 5000, 24, true)).path("upcomingTotal").asInt());

    // 좌표 없는 기준 매물: 예정 사건을 고르지 못한다. 수집 시각은 법원 기준이라 그대로 나온다.
    JsonNode noGeo = JSON.readTree(service.nearbyJson(ITEM_ONE_ID, 1000, 24, true));
    assertEquals(0, noGeo.path("upcomingTotal").asInt());
    assertEquals(0, noGeo.path("upcoming").size());
    assertTrue(noGeo.path("upcomingSweptAt").asText().startsWith("2099-03-02"), noGeo.path("upcomingSweptAt").asText());

    // 공고를 훑은 적 없는 법원의 매물: 수집 시각이 null 이다(화면은 "아직 수집하지 않았습니다"). 이미 들어와 있는 사건은 그대로 보인다.
    JsonNode unswept = JSON.readTree(service.nearbyJson(9_200_900L, 1000, 24, true));
    assertTrue(unswept.path("upcomingSweptAt").isNull());
    assertEquals(1, unswept.path("upcomingTotal").asInt());
    assertEquals("2099타경9901", unswept.path("upcoming").get(0).path("case_no").asText());
  }

  @Test
  void nearbyHandlesMissingListingAndMissingCoordinates() throws Exception {
    assertNull(service.nearbyJson(1L, 1000, 24, true));

    JsonNode noGeo = JSON.readTree(service.nearbyJson(ITEM_ONE_ID, 1000, 24, true));
    assertTrue(!noGeo.path("geocoded").asBoolean());
    assertEquals(0, noGeo.path("soldTotal").asInt());
    assertEquals(0, noGeo.path("sold").size());
    assertEquals(0, noGeo.path("activeTotal").asInt());
    JsonNode clamped = JSON.readTree(service.nearbyJson(ITEM_ONE_ID, 1, 99, true));
    assertEquals(36, clamped.path("months").asInt());
    assertEquals(100, clamped.path("radius").asInt());
  }

  @Test
  void zonesReturnParcelDesignationsAndNearbySeoulProjects() throws Exception {
    JsonNode in = JSON.readTree(service.zonesJson(9_400_000L));
    assertEquals("ok", in.path("status").asText());
    assertEquals("1138010400103000001", in.path("pnu").asText());
    assertEquals("서울특별시 은평구 갈현동 300-1", in.path("jibun").asText());
    assertTrue(in.path("checkedAt").asText().startsWith("2099-04-01"), in.path("checkedAt").asText());
    assertEquals(1, in.path("zones").size());
    assertEquals("redevelopment", in.path("zones").get(0).path("kind").asText());
    assertEquals("inside", in.path("zones").get(0).path("relation").asText());
    assertTrue(in.path("geocoded").asBoolean());
    assertTrue(in.path("projectsCovered").asBoolean());
    assertEquals(1000, in.path("projectRadius").asInt());
    // 출처가 seoul 인 것의 수집 시각만 본다.
    assertTrue(in.path("projectsFetchedAt").asText().startsWith("2099-04-03"), in.path("projectsFetchedAt").asText());
    // 같은 자치구, 좌표 있음, 1km 안, 가까운 순 5곳: 먼 사업장·다른 구·좌표 없음·다른 출처·여섯 번째는 빠진다.
    JsonNode projects = in.path("projects");
    assertEquals(5, projects.size());
    assertEquals("갈현1구역", projects.get(0).path("name").asText());
    assertEquals("관리처분인가", projects.get(0).path("stage").asText());
    assertEquals("갈현동 300", projects.get(0).path("lot").asText());
    assertEquals("MAP1", projects.get(0).path("map_id").asText());
    assertEquals(111, projects.get(0).path("distance_m").asInt());
    assertEquals("가로4", projects.get(4).path("name").asText());
    assertEquals(556, projects.get(4).path("distance_m").asInt());

    // 아직 조회하지 않은 서울 매물(좌표도 없음): status null, 사업장은 고르지 못한다.
    JsonNode pending = JSON.readTree(service.zonesJson(9_400_001L));
    assertTrue(pending.path("status").isNull());
    assertTrue(pending.path("checkedAt").isNull());
    assertEquals(0, pending.path("zones").size());
    assertFalse(pending.path("geocoded").asBoolean());
    assertTrue(pending.path("projectsCovered").asBoolean());
    assertEquals(0, pending.path("projects").size());

    // 서울 밖 매물: 주소에 자치구 이름이 들어 있어도 사업장을 붙이지 않는다. 확인 못 한 까닭은 그대로 전한다.
    JsonNode outside = JSON.readTree(service.zonesJson(9_400_002L));
    assertEquals("not_found", outside.path("status").asText());
    assertFalse(outside.path("projectsCovered").asBoolean());
    assertEquals(0, outside.path("projects").size());

    assertNull(service.zonesJson(1L));
  }

  @Test
  void caseDocsAreSharedByTheCaseButSaleHistoryIsPerItem() throws Exception {
    JsonNode two = JSON.readTree(service.caseDocsJson(ITEM_TWO_ID));
    assertTrue(two.path("fetchedAt").asText().startsWith("2099-03-02"));
    assertEquals(2, two.path("docs").size()); // 다른 법원의 같은 사건번호는 섞이지 않는다
    assertEquals("유치권자 박OO 유치권신고서 제출", two.path("docs").get(0).path("text").asText()); // 최근 것 먼저
    assertEquals("lien_claim", two.path("docs").get(0).path("signal").asText());
    assertTrue(two.path("docs").get(1).path("signal").isNull());
    assertEquals("2099.01.22 도달", two.path("deliveries").get(0).path("result").asText());
    assertEquals(1, two.path("voidedSales").size());
    assertEquals(260_000_000L, two.path("voidedSales").get(0).path("amount").asLong());
    assertEquals(1, two.path("paymentDefaults").size());

    // 물건 1: 같은 사건이라 문건은 같다. 앞선 매각이 item_no '1'과 ''로 두 번 저장돼 있어도 한 번만 낸다.
    // 가장 최근 매각(뒤에 기일 없음)은 무산된 매각이 아니다. 대금 미납 기록은 물건 2 것이라 섞이지 않는다.
    JsonNode one = JSON.readTree(service.caseDocsJson(ITEM_ONE_ID));
    assertEquals(2, one.path("docs").size());
    assertEquals(1, one.path("voidedSales").size());
    assertEquals(185_000_000L, one.path("voidedSales").get(0).path("amount").asLong());
    assertEquals(0, one.path("paymentDefaults").size());

    // 아직 수집하지 않은 사건: 빈 목록과 fetchedAt null. 없는 매물은 null.
    JsonNode never = JSON.readTree(service.caseDocsJson(9_200_000L));
    assertTrue(never.path("fetchedAt").isNull());
    assertEquals(0, never.path("docs").size());
    assertNull(service.caseDocsJson(1L));
  }

  @Test
  void listSearchNormalizesCaseNumberSeparators() throws Exception {
    JsonNode spaced = JSON.readTree(service.listSlimJson(false, "all", "2099 타경 9100"));
    JsonNode dashed = JSON.readTree(service.listSlimJson(false, "all", "2099-9100"));

    assertEquals(2, spaced.size());
    assertEquals(2, dashed.size());
  }

  @Test
  void listIncludesOnlyTheSelectedListingCoverPhoto() throws Exception {
    String photoName = "a".repeat(64) + ".webp";
    try (Statement statement = connection.createStatement()) {
      statement.execute("""
          insert into gm_listing_photos (
            id, listing_id, case_no, item_no, source, source_url, cache_path,
            public_url, content_hash, status, captured_at
          ) values (
            3, 9100001, '2099타경9100', '1', 'courtauction', 'fixture-cover', '/tmp/cover.webp',
            '/api/listings/9100001/photos/%s', '%s', 'active', now())
          """.formatted(photoName, "a".repeat(64)));
    }

    JsonNode rows = JSON.readTree(service.listSlimJson(false, "all", ""));
    JsonNode itemOne = null;
    JsonNode itemTwo = null;
    for (JsonNode row : rows) {
      if (row.path("id").asLong() == ITEM_ONE_ID) itemOne = row;
      if (row.path("id").asLong() == ITEM_TWO_ID) itemTwo = row;
    }

    assertEquals("/api/listings/9100001/photos/" + photoName, itemOne.path("cover_photo_url").asText());
    assertTrue(itemTwo.path("cover_photo_url").isMissingNode() || itemTwo.path("cover_photo_url").isNull());
  }

  @Test
  void decisionsAndPhotosRemainScopedToTheSelectedListingId(@TempDir Path tempDir) throws Exception {
    JsonNode decisions = JSON.readTree(service.decisionHistoryJson(ITEM_TWO_ID));
    assertEquals(1, decisions.size());
    assertEquals(ITEM_TWO_ID, decisions.get(0).path("listing_id").asLong());
    assertEquals("item two", decisions.get(0).path("note").asText());

    String itemOneName = "1".repeat(64) + ".jpg";
    String itemTwoName = "2".repeat(64) + ".jpg";
    Path itemOnePhoto = Files.writeString(tempDir.resolve(itemOneName), "one");
    Path itemTwoPhoto = Files.writeString(tempDir.resolve(itemTwoName), "two");
    try (Statement statement = connection.createStatement()) {
      statement.execute("""
          insert into gm_listing_photos (
            id, listing_id, case_no, item_no, source, source_url, cache_path,
            public_url, content_hash, status, captured_at
          ) values
            (1, 9100001, '2099타경9100', '1', 'courtauction', 'fixture-one', '%s',
             '/api/listings/9100001/photos/%s', '%s', 'active', now()),
            (2, 9100002, '2099타경9100', '2', 'courtauction', 'fixture-two', '%s',
             '/api/listings/9100002/photos/%s', '%s', 'active', now())
          """.formatted(
              itemOnePhoto.toString().replace("'", "''"), itemOneName, "1".repeat(64),
              itemTwoPhoto.toString().replace("'", "''"), itemTwoName, "2".repeat(64)));
    }

    assertNull(service.photoPath(ITEM_TWO_ID, itemOneName));
    assertEquals(itemTwoPhoto, service.photoPath(ITEM_TWO_ID, itemTwoName));
    assertTrue(Files.isRegularFile(service.photoPath(ITEM_TWO_ID, itemTwoName)));
  }
}
