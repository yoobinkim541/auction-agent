package com.gyeongmae.web;

import com.gyeongmae.service.ListingService;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api")
public class ListingController {

  private static final Set<String> DECISIONS = Set.of(
      "reviewing", "favorite", "hold", "fieldwork", "bid_review", "rejected");
  private static final Set<String> REASON_CODES = Set.of(
      "price", "rights", "location", "field", "capital", "schedule", "preference", "data_missing");

  private final ListingService service;

  public ListingController(ListingService service) {
    this.service = service;
  }

  @GetMapping("/health")
  public Map<String, Object> health() {
    return Map.of("ok", true, "service", "gyeongmae-server");
  }

  /** 매물 목록. ?passedOnly=true&type=apartment&q=서울 */
  @GetMapping(value = "/listings", produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<String> listings(
      @RequestParam(defaultValue = "false") boolean passedOnly,
      @RequestParam(defaultValue = "all") String type,
      @RequestParam(defaultValue = "") String q) {
    return ResponseEntity.ok(service.listSlimJson(passedOnly, type, q));
  }

  @GetMapping(value = "/recommendations/precision", produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<String> precisionRecommendations(@RequestParam(defaultValue = "5") int limit) {
    return ResponseEntity.ok(service.precisionRecommendationsJson(clampPrecisionLimit(limit)));
  }

  /** 매물 상세 (listing id) */
  @GetMapping(value = "/listings/by-id/{id}", produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<String> detailById(@PathVariable long id) {
    String json = service.detailByIdJson(id);
    return json == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(json);
  }

  /** 매물 상세 (사건번호 + 선택 물건번호 + 선택 법원). item/court 없는 기존 링크는 그 범위가 하나일 때만 조회한다. */
  @GetMapping(value = "/listings/{caseNo}", produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<?> detail(
      @PathVariable String caseNo,
      @RequestParam(required = false) String itemNo,
      @RequestParam(required = false) String court) {
    try {
      String json = service.detailJson(caseNo, itemNo, court);
      return json == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(json);
    } catch (ListingService.AmbiguousCourtException e) {
      return ResponseEntity.status(HttpStatus.CONFLICT)
          .body(Map.of("error", "ambiguous_court", "courts", e.courts()));
    }
  }

  @GetMapping(value = "/listings/{id}/decisions", produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<String> decisionHistory(@PathVariable long id) {
    String json = service.decisionHistoryJson(id);
    return json == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(json);
  }

  @PostMapping(value = "/listings/{id}/decisions", consumes = MediaType.APPLICATION_JSON_VALUE,
      produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<?> recordDecision(@PathVariable long id, @RequestBody Map<String, Object> body) {
    String decision = stringValue(body.get("decision"));
    String reasonCode;
    Long targetBid;
    try {
      reasonCode = aliasedStringValue(body, "reasonCode", "reason_code");
      targetBid = aliasedTargetBidValue(body, "targetBid", "target_bid");
    } catch (IllegalArgumentException e) {
      return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
    }
    if (decision == null || !DECISIONS.contains(decision)) {
      return ResponseEntity.badRequest().body(Map.of("error", "valid decision required"));
    }
    if (reasonCode != null && !REASON_CODES.contains(reasonCode)) {
      return ResponseEntity.badRequest().body(Map.of("error", "valid reasonCode required"));
    }
    if ((decision.equals("hold") || decision.equals("rejected")) && reasonCode == null) {
      return ResponseEntity.badRequest().body(Map.of("error", "reasonCode required for hold or rejected"));
    }

    String note = stringValue(body.get("note"));
    String json = service.recordDecision(id, decision, reasonCode, note == null ? "" : note, targetBid);
    return json == null ? ResponseEntity.notFound().build() : ResponseEntity.status(201).body(json);
  }

  @GetMapping(value = "/review/decisions", produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<String> decisionReview() {
    return ResponseEntity.ok(service.decisionReviewJson());
  }


  /** 캐시된 매물 사진. active 메타 + 실제 파일이 모두 있어야 노출한다. */
  @GetMapping("/listings/{id}/photos/{filename:.+}")
  public ResponseEntity<Resource> photo(@PathVariable long id, @PathVariable String filename) throws IOException {
    Path path = service.photoPath(id, filename);
    if (path == null) return ResponseEntity.notFound().build();
    String contentType = Files.probeContentType(path);
    MediaType mediaType = contentType == null ? MediaType.APPLICATION_OCTET_STREAM : MediaType.parseMediaType(contentType);
    return ResponseEntity.ok()
        .cacheControl(CacheControl.noStore())
        .contentType(mediaType)
        .body(new FileSystemResource(path));
  }

  /** 관심 토글: POST /api/listings/{id}/favorite?value=true */
  @PostMapping("/listings/{id}/favorite")
  public ResponseEntity<Map<String, Object>> favorite(
      @PathVariable long id, @RequestParam(defaultValue = "true") boolean value) {
    int n = service.setFavorite(id, value);
    return n > 0 ? ResponseEntity.ok(Map.of("id", id, "favorite", value))
                 : ResponseEntity.notFound().build();
  }

  /** 현장 임장 체크리스트 메모 조회: GET /api/listings/{id}/fieldwork */
  @GetMapping(value = "/listings/{id}/fieldwork", produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<String> fieldwork(@PathVariable long id) {
    return ResponseEntity.ok(service.fieldworkNotesJson(id));
  }

  /** 체크리스트 항목 저장(upsert): PUT /api/listings/{id}/fieldwork  body {itemKey, checked, note} */
  @PutMapping("/listings/{id}/fieldwork")
  public ResponseEntity<Map<String, Object>> saveFieldwork(
      @PathVariable long id, @RequestBody Map<String, Object> body) {
    Object key = body.get("itemKey");
    if (key == null || key.toString().isBlank()) {
      return ResponseEntity.badRequest().body(Map.of("error", "itemKey required"));
    }
    boolean checked = Boolean.TRUE.equals(body.get("checked"));
    Object noteObj = body.get("note");
    String note = noteObj == null ? "" : noteObj.toString();
    service.saveFieldworkNote(id, key.toString(), checked, note);
    return ResponseEntity.ok(Map.of("ok", true));
  }

  /** 낙찰 후 관리 조회: GET /api/listings/{id}/post-win → 객체 또는 null */
  @GetMapping(value = "/listings/{id}/post-win", produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<String> postWin(@PathVariable long id) {
    return ResponseEntity.ok(service.postWinJson(id));
  }

  /** 낙찰 후 관리 저장: PUT body {wonOn, winningBid, balanceDueOn?, paidOn?, checklist?: {key: true}, note?} */
  @PutMapping(value = "/listings/{id}/post-win", consumes = MediaType.APPLICATION_JSON_VALUE,
      produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<?> savePostWin(@PathVariable long id, @RequestBody Map<String, Object> body) {
    LocalDate wonOn;
    LocalDate balanceDueOn;
    LocalDate paidOn;
    Long winningBid;
    List<String> checked = new ArrayList<>();
    try {
      wonOn = dateValue(body.get("wonOn"), "wonOn");
      balanceDueOn = dateValue(body.get("balanceDueOn"), "balanceDueOn");
      paidOn = dateValue(body.get("paidOn"), "paidOn");
      winningBid = targetBidValue(body.get("winningBid"));
      if (body.get("checklist") instanceof Map<?, ?> list) {
        if (list.size() > 40) throw new IllegalArgumentException("checklist too large");
        for (Map.Entry<?, ?> e : list.entrySet()) {
          String key = String.valueOf(e.getKey());
          if (!key.matches("[a-z_]{1,40}")) throw new IllegalArgumentException("invalid checklist key");
          if (Boolean.TRUE.equals(e.getValue())) checked.add(key);
        }
      } else if (body.get("checklist") != null) {
        throw new IllegalArgumentException("checklist must be an object");
      }
    } catch (IllegalArgumentException e) {
      return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
    }
    if (wonOn == null || winningBid == null) {
      return ResponseEntity.badRequest().body(Map.of("error", "wonOn and winningBid required"));
    }
    if (paidOn != null && paidOn.isBefore(wonOn)) {
      return ResponseEntity.badRequest().body(Map.of("error", "paidOn before wonOn"));
    }
    String note = stringValue(body.get("note"));
    if (!service.savePostWin(id, wonOn, winningBid, balanceDueOn, paidOn, checked, note)) {
      return ResponseEntity.notFound().build();
    }
    return ResponseEntity.ok(service.postWinJson(id));
  }

  @DeleteMapping("/listings/{id}/post-win")
  public ResponseEntity<Map<String, Object>> deletePostWin(@PathVariable long id) {
    service.deletePostWin(id);
    return ResponseEntity.ok(Map.of("ok", true));
  }

  @GetMapping("/crawl-runs")
  public List<Map<String, Object>> crawlRuns() {
    return service.crawlRuns();
  }

  /** 오늘 할 일 큐: 재수집·권리보강·입찰임박·현장확인·복기 액션 */
  @GetMapping(value = "/actions/today", produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<String> todayActions(@RequestParam(defaultValue = "20") int limit) {
    return ResponseEntity.ok(service.todayActionsJson(limit));
  }

  /** 다음 회차 유찰 대기 레이더 */
  @GetMapping(value = "/watchlist/next-round", produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<String> nextRoundWatchlist(@RequestParam(defaultValue = "20") int limit) {
    return ResponseEntity.ok(service.nextRoundWatchlistJson(limit));
  }

  /** Phase2 복기/ML 대시보드 데이터 */
  @GetMapping("/review/ml")
  public Map<String, Object> mlReview() {
    return service.mlReview();
  }

  /** 낙찰 통계 — 월별·종류별·지역별 낙찰률·낙찰가율 */
  @GetMapping(value = "/stats/auction", produces = MediaType.APPLICATION_JSON_VALUE)
  public Map<String, Object> auctionStats(
      @RequestParam(defaultValue = "12") int months,
      @RequestParam(defaultValue = "all") String type) {
    return service.auctionStats(months, type);
  }

  /** 주변 낙찰 사례·진행 물건: GET /api/listings/{id}/nearby?radius=1000&months=24&sameType=true */
  @GetMapping(value = "/listings/{id}/nearby", produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<String> nearby(
      @PathVariable long id,
      @RequestParam(defaultValue = "1000") int radius,
      @RequestParam(defaultValue = "24") int months,
      @RequestParam(defaultValue = "true") boolean sameType) {
    String json = service.nearbyJson(id, radius, months, sameType);
    return json == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(json);
  }

  /** 사건 문건·송달 내역과 재매각 이력: GET /api/listings/{id}/case-docs */
  @GetMapping(value = "/listings/{id}/case-docs", produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<String> caseDocs(@PathVariable long id) {
    String json = service.caseDocsJson(id);
    return json == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(json);
  }

  /** 정비구역 표시(토지이용계획상 지정 + 서울 정비사업장 진행단계): GET /api/listings/{id}/zones */
  @GetMapping(value = "/listings/{id}/zones", produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<String> zones(@PathVariable long id) {
    String json = service.zonesJson(id);
    return json == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(json);
  }

  private static int clampPrecisionLimit(int limit) {
    return Math.max(3, Math.min(7, limit));
  }

  private static LocalDate dateValue(Object value, String field) {
    String text = stringValue(value);
    if (text == null) return null;
    try {
      return LocalDate.parse(text);
    } catch (DateTimeParseException e) {
      throw new IllegalArgumentException(field + " must be YYYY-MM-DD");
    }
  }

  private static String stringValue(Object value) {
    if (value == null) return null;
    String result = value.toString().trim();
    return result.isEmpty() ? null : result;
  }

  private static String aliasedStringValue(Map<String, Object> body, String canonicalKey, String aliasKey) {
    boolean canonicalPresent = body.containsKey(canonicalKey);
    boolean aliasPresent = body.containsKey(aliasKey);
    String canonical = canonicalPresent ? stringValue(body.get(canonicalKey)) : null;
    String alias = aliasPresent ? stringValue(body.get(aliasKey)) : null;
    if (canonicalPresent && aliasPresent && !Objects.equals(canonical, alias)) {
      throw new IllegalArgumentException(canonicalKey + " and " + aliasKey + " conflict");
    }
    return canonicalPresent ? canonical : alias;
  }

  private static Long aliasedTargetBidValue(Map<String, Object> body, String canonicalKey, String aliasKey) {
    boolean canonicalPresent = body.containsKey(canonicalKey);
    boolean aliasPresent = body.containsKey(aliasKey);
    Long canonical = canonicalPresent ? targetBidValue(body.get(canonicalKey)) : null;
    Long alias = aliasPresent ? targetBidValue(body.get(aliasKey)) : null;
    if (canonicalPresent && aliasPresent && !Objects.equals(canonical, alias)) {
      throw new IllegalArgumentException(canonicalKey + " and " + aliasKey + " conflict");
    }
    return canonicalPresent ? canonical : alias;
  }

  private static Long targetBidValue(Object value) {
    if (value == null) return null;
    String text = value.toString().trim();
    if (!text.matches("[0-9]+")) {
      throw new IllegalArgumentException("targetBid must be a positive integer");
    }
    try {
      long targetBid = Long.parseLong(text);
      if (targetBid <= 0) throw new IllegalArgumentException("targetBid must be a positive integer");
      return targetBid;
    } catch (NumberFormatException e) {
      throw new IllegalArgumentException("targetBid must be a positive integer");
    }
  }
}
