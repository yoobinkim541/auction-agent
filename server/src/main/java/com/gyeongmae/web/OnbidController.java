package com.gyeongmae.web;

import com.gyeongmae.service.OnbidService;
import java.util.Map;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** 온비드 공매 — 법원경매 API(/api/listings 등)와 분리된 읽기 전용 조회. */
@RestController
@RequestMapping(value = "/api/onbid", produces = MediaType.APPLICATION_JSON_VALUE)
public class OnbidController {

  private final OnbidService service;

  public OnbidController(OnbidService service) {
    this.service = service;
  }

  @GetMapping("/items")
  public Map<String, Object> items(
      @RequestParam(required = false) String sido,
      @RequestParam(required = false) String type,
      @RequestParam(required = false) String q,
      @RequestParam(required = false) String seller,
      @RequestParam(defaultValue = "false") boolean noShare,
      @RequestParam(defaultValue = "deadline") String sort,
      @RequestParam(defaultValue = "100") int limit,
      @RequestParam(defaultValue = "0") int offset) {
    return service.items(sido, type, q, seller, noShare, sort, limit, offset);
  }

  /** 물건 상세·입찰정보(하루 한 번 차례로 받아 둔 것). 목록에 없는 공매조건이면 404. */
  @GetMapping("/items/{cltrMngNo}/{pbctCdtnNo}/detail")
  public ResponseEntity<String> detail(@PathVariable String cltrMngNo, @PathVariable long pbctCdtnNo) {
    String json = service.detailJson(cltrMngNo, pbctCdtnNo);
    return json == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(json);
  }

  /** 신탁사 자체 공매 공고(누리집 게시판의 제목·상태·게시일·원문 주소). */
  @GetMapping("/trust-notices")
  public Map<String, Object> trustNotices(@RequestParam(required = false) String region) {
    return service.trustNotices(region);
  }

  @GetMapping("/stats")
  public Map<String, Object> stats(@RequestParam(defaultValue = "6") int months) {
    return service.stats(months);
  }
}
