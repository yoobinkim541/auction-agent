package com.gyeongmae.web;

import com.gyeongmae.service.OnbidService;
import java.util.Map;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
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
      @RequestParam(defaultValue = "false") boolean noShare,
      @RequestParam(defaultValue = "deadline") String sort,
      @RequestParam(defaultValue = "100") int limit,
      @RequestParam(defaultValue = "0") int offset) {
    return service.items(sido, type, q, noShare, sort, limit, offset);
  }

  @GetMapping("/stats")
  public Map<String, Object> stats(@RequestParam(defaultValue = "6") int months) {
    return service.stats(months);
  }
}
