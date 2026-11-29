package com.gyeongmae.web;

import com.gyeongmae.service.JobRunner;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/**
 * 대화형 경매 애널리스트 · What-If 세후 시뮬레이터 · 문서(등기부/명세서) 즉시 재판정 REST API.
 * 모든 수치·권리 계산은 TS 결정형 엔진(scripts/analyst-cli.ts, scripts/reanalyze-pdf.ts)으로 위임한다.
 */
@RestController
@RequestMapping("/api")
public class AnalystController {

  private static final Set<String> DOC_TYPES = Set.of("registry_pdf", "sale_statement", "survey_report");

  private final JobRunner runner;

  public AnalystController(JobRunner runner) {
    this.runner = runner;
  }

  /** 세무·금융 프로파일 & 입찰가 What-If 즉시 시뮬레이션 (결정형) */
  @PostMapping(value = "/listings/{id}/what-if", consumes = MediaType.APPLICATION_JSON_VALUE,
      produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<?> whatIf(@PathVariable long id, @RequestBody Map<String, Object> body) {
    if (id <= 0) return ResponseEntity.badRequest().body(Map.of("error", "valid listing id required"));
    List<String> args = new ArrayList<>();
    args.add("--listing-id=" + id);
    args.add("--no-llm");
    args.add("--json");
    addLongArg(args, "--bid=", body.get("bidPrice"));
    addLongArg(args, "--asking=", body.get("askingPriceCap"));
    addLongArg(args, "--capex=", body.get("capExOverride"));
    addLongArg(args, "--mgmt=", body.get("unpaidMgmtFeeOverride"));
    addLongArg(args, "--assumed=", body.get("assumedOverride"));
    addIntArg(args, "--homes=", body.get("homeCountAfter"));
    addIntArg(args, "--hold-years=", body.get("targetHoldYears"));
    addDoubleArg(args, "--ltv=", body.get("loanLtvPct"));
    addDoubleArg(args, "--rate=", body.get("loanRatePct"));
    if (Boolean.TRUE.equals(body.get("isRegulatedArea"))) args.add("--regulated");
    if (Boolean.TRUE.equals(body.get("isCorporation"))) args.add("--corp");

    return execJson("scripts/analyst-cli.ts", args, null, 30);
  }

  /** 등기부등본·매각물건명세서·현황조사서 원문 구조화 추출 → 결정형 엔진 즉시 재판정 */
  @PostMapping(value = "/listings/{id}/analyze-doc", consumes = MediaType.APPLICATION_JSON_VALUE,
      produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<?> analyzeDoc(@PathVariable long id, @RequestBody Map<String, Object> body) {
    if (id <= 0) return ResponseEntity.badRequest().body(Map.of("error", "valid listing id required"));
    String rawText = body.get("rawText") == null ? "" : body.get("rawText").toString().trim();
    if (rawText.isEmpty() || rawText.length() > 100_000) {
      return ResponseEntity.badRequest().body(Map.of("error", "rawText (1..100000 chars) required"));
    }
    String docType = body.get("docType") == null ? "registry_pdf" : body.get("docType").toString().trim();
    if (!DOC_TYPES.contains(docType)) {
      return ResponseEntity.badRequest().body(Map.of("error", "valid docType required"));
    }
    List<String> args = new ArrayList<>();
    args.add("--listing-id=" + id);
    args.add("--stdin");
    args.add("--doc-type=" + docType);
    args.add("--json");
    if (Boolean.TRUE.equals(body.get("apply"))) args.add("--apply");
    if (Boolean.FALSE.equals(body.get("useLlm"))) args.add("--no-llm");

    return execJson("scripts/reanalyze-pdf.ts", args, rawText, 120);
  }

  /** 대화형 Tool-Use 경매 애널리스트 질의 */
  @PostMapping(value = "/analyst/ask", consumes = MediaType.APPLICATION_JSON_VALUE,
      produces = MediaType.APPLICATION_JSON_VALUE)
  public ResponseEntity<?> ask(@RequestBody Map<String, Object> body) {
    String question = body.get("question") == null ? "" : body.get("question").toString().trim();
    if (question.isEmpty() || question.length() > 2000) {
      return ResponseEntity.badRequest().body(Map.of("error", "question (1..2000 chars) required"));
    }
    List<String> args = new ArrayList<>();
    args.add("--question=" + question);
    args.add("--json");
    addLongArg(args, "--listing-id=", body.get("listingId"));
    if (body.get("caseNo") != null && !body.get("caseNo").toString().isBlank()) {
      args.add("--case=" + body.get("caseNo").toString().trim());
    }
    if (Boolean.FALSE.equals(body.get("useLlm"))) args.add("--no-llm");

    return execJson("scripts/analyst-cli.ts", args, null, 90);
  }

  private ResponseEntity<?> execJson(String scriptPath, List<String> args, String stdin, long timeoutSec) {
    try {
      JobRunner.CommandOutput out = runner.runTsScript(scriptPath, args, stdin, timeoutSec);
      String json = extractJsonLine(out.stdout());
      if (out.exitCode() != 0 || json == null) {
        String err = out.stderr().isBlank() ? out.stdout() : out.stderr();
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
            .body(Map.of("error", err.isBlank() ? "pipeline execution failed" : err.trim()));
      }
      return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).body(json);
    } catch (Exception e) {
      return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
          .body(Map.of("error", String.valueOf(e.getMessage())));
    }
  }

  private static String extractJsonLine(String stdout) {
    if (stdout == null) return null;
    String trimmed = stdout.trim();
    int idx = trimmed.indexOf('{');
    int last = trimmed.lastIndexOf('}');
    if (idx >= 0 && last > idx) return trimmed.substring(idx, last + 1);
    return null;
  }

  private static void addLongArg(List<String> args, String flag, Object raw) {
    if (raw == null) return;
    try {
      long v = Math.round(Double.parseDouble(raw.toString().trim()));
      if (v >= 0) args.add(flag + v);
    } catch (NumberFormatException ignored) { }
  }

  private static void addIntArg(List<String> args, String flag, Object raw) {
    if (raw == null) return;
    try {
      int v = Integer.parseInt(raw.toString().trim());
      if (v >= 0) args.add(flag + v);
    } catch (NumberFormatException ignored) { }
  }

  private static void addDoubleArg(List<String> args, String flag, Object raw) {
    if (raw == null) return;
    try {
      double v = Double.parseDouble(raw.toString().trim());
      if (Double.isFinite(v) && v >= 0) args.add(flag + v);
    } catch (NumberFormatException ignored) { }
  }
}
