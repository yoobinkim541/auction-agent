package com.gyeongmae.web;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.gyeongmae.service.ListingService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class ListingControllerTest {

  private ListingService service;
  private MockMvc mvc;

  @BeforeEach
  void setUp() {
    service = mock(ListingService.class);
    mvc = MockMvcBuilders.standaloneSetup(new ListingController(service)).build();
  }

  @Test
  void precisionRecommendationsClampLimitToConfiguredRange() throws Exception {
    when(service.precisionRecommendationsJson(3))
        .thenReturn("[{\"id\":11,\"precision\":{\"status\":\"recommended\"},\"current_decision\":null}]");
    when(service.precisionRecommendationsJson(7)).thenReturn("[]");

    mvc.perform(get("/api/recommendations/precision").param("limit", "1"))
        .andExpect(status().isOk())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
        .andExpect(jsonPath("$[0].precision.status").value("recommended"));
    mvc.perform(get("/api/recommendations/precision").param("limit", "99"))
        .andExpect(status().isOk())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON));

    verify(service).precisionRecommendationsJson(3);
    verify(service).precisionRecommendationsJson(7);
  }

  @Test
  void detailByListingIdUsesAnUnambiguousRoute() throws Exception {
    when(service.detailByIdJson(42L)).thenReturn("{\"id\":42,\"item_no\":\"2\"}");

    mvc.perform(get("/api/listings/by-id/42"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.id").value(42))
        .andExpect(jsonPath("$.item_no").value("2"));

    verify(service).detailByIdJson(42L);
  }

  @Test
  void nearbyUsesDefaultsAndReturns404ForMissingListing() throws Exception {
    when(service.nearbyJson(42L, 1000, 24, true)).thenReturn("{\"radius\":1000,\"soldTotal\":3}");
    when(service.nearbyJson(42L, 300, 12, false)).thenReturn("{\"radius\":300,\"soldTotal\":1}");
    when(service.nearbyJson(7L, 1000, 24, true)).thenReturn(null);

    mvc.perform(get("/api/listings/42/nearby"))
        .andExpect(status().isOk())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
        .andExpect(jsonPath("$.soldTotal").value(3));
    mvc.perform(get("/api/listings/42/nearby").param("radius", "300").param("months", "12").param("sameType", "false"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.radius").value(300));
    mvc.perform(get("/api/listings/7/nearby")).andExpect(status().isNotFound());
  }

  @Test
  void zonesReturnsJsonAnd404ForMissingListing() throws Exception {
    when(service.zonesJson(42L)).thenReturn("{\"status\":\"ok\",\"zones\":[]}");
    when(service.zonesJson(7L)).thenReturn(null);

    mvc.perform(get("/api/listings/42/zones"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("ok"));
    mvc.perform(get("/api/listings/7/zones")).andExpect(status().isNotFound());
  }

  @Test
  void caseDocsReturnsJsonAnd404ForMissingListing() throws Exception {
    when(service.caseDocsJson(42L)).thenReturn("{\"fetchedAt\":null,\"docs\":[]}");
    when(service.caseDocsJson(7L)).thenReturn(null);

    mvc.perform(get("/api/listings/42/case-docs"))
        .andExpect(status().isOk())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
        .andExpect(jsonPath("$.docs").isArray());
    mvc.perform(get("/api/listings/7/case-docs")).andExpect(status().isNotFound());
  }

  @Test
  void detailByCasePassesTheSelectedItemNumber() throws Exception {
    when(service.detailJson("2026타경1", "2", null)).thenReturn("{\"id\":42,\"item_no\":\"2\"}");

    mvc.perform(get("/api/listings/2026타경1").param("itemNo", "2"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.id").value(42))
        .andExpect(jsonPath("$.item_no").value("2"));

    verify(service).detailJson("2026타경1", "2", null);
  }

  @Test
  void detailByCasePassesCourtAndReturnsAmbiguousCourts() throws Exception {
    when(service.detailJson("2026타경1", "2", "인천지방법원")).thenReturn("{\"id\":42,\"court\":\"인천지방법원\"}");
    when(service.detailJson("2026타경1", null, null))
        .thenThrow(new ListingService.AmbiguousCourtException(List.of("인천지방법원", "수원지방법원")));

    mvc.perform(get("/api/listings/2026타경1").param("itemNo", "2").param("court", "인천지방법원"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.court").value("인천지방법원"));
    mvc.perform(get("/api/listings/2026타경1"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.error").value("ambiguous_court"))
        .andExpect(jsonPath("$.courts[0]").value("인천지방법원"))
        .andExpect(jsonPath("$.courts[1]").value("수원지방법원"));

    verify(service).detailJson("2026타경1", "2", "인천지방법원");
    verify(service).detailJson("2026타경1", null, null);
  }

  @Test
  void postDecisionAcceptsCanonicalCamelCaseFields() throws Exception {
    when(service.recordDecision(42L, "rejected", "price", "상한 초과", 230000000L))
        .thenReturn("{\"id\":9,\"listing_id\":42,\"decision\":\"rejected\",\"reason_code\":\"price\"}");

    mvc.perform(post("/api/listings/42/decisions")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"decision\":\"rejected\",\"reasonCode\":\"price\",\"note\":\"상한 초과\",\"targetBid\":230000000}"))
        .andExpect(status().isCreated())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
        .andExpect(jsonPath("$.listing_id").value(42))
        .andExpect(jsonPath("$.reason_code").value("price"));

    verify(service).recordDecision(42L, "rejected", "price", "상한 초과", 230000000L);
  }

  @Test
  void postDecisionAcceptsSnakeCaseCompatibilityAliases() throws Exception {
    when(service.recordDecision(42L, "rejected", "price", "", 230000000L))
        .thenReturn("{\"id\":9,\"listing_id\":42,\"reason_code\":\"price\",\"target_bid\":230000000}");

    mvc.perform(post("/api/listings/42/decisions")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"decision\":\"rejected\",\"reason_code\":\"price\",\"target_bid\":230000000}"))
        .andExpect(status().isCreated())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
        .andExpect(jsonPath("$.reason_code").value("price"))
        .andExpect(jsonPath("$.target_bid").value(230000000));

    verify(service).recordDecision(42L, "rejected", "price", "", 230000000L);
  }

  @Test
  void postDecisionRejectsConflictingFieldAliases() throws Exception {
    mvc.perform(post("/api/listings/42/decisions")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"decision\":\"rejected\",\"reasonCode\":\"price\",\"reason_code\":\"rights\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON));

    verifyNoInteractions(service);
  }

  @Test
  void postDecisionRejectsDecimalTargetBid() throws Exception {
    mvc.perform(post("/api/listings/42/decisions")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"decision\":\"reviewing\",\"targetBid\":230000000.5}"))
        .andExpect(status().isBadRequest())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON));

    verifyNoInteractions(service);
  }

  @Test
  void postDecisionRejectsOverflowTargetBid() throws Exception {
    mvc.perform(post("/api/listings/42/decisions")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"decision\":\"reviewing\",\"targetBid\":9223372036854775808}"))
        .andExpect(status().isBadRequest())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON));

    verifyNoInteractions(service);
  }

  @Test
  void postDecisionRejectsNonPositiveTargetBid() throws Exception {
    mvc.perform(post("/api/listings/42/decisions")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"decision\":\"reviewing\",\"targetBid\":0}"))
        .andExpect(status().isBadRequest())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON));

    mvc.perform(post("/api/listings/42/decisions")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"decision\":\"reviewing\",\"targetBid\":-1}"))
        .andExpect(status().isBadRequest())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON));

    verifyNoInteractions(service);
  }

  @Test
  void postDecisionRejectsMissingDecision() throws Exception {
    mvc.perform(post("/api/listings/42/decisions")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"reasonCode\":\"price\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON));

    verifyNoInteractions(service);
  }

  @Test
  void postDecisionRejectsUnknownDecision() throws Exception {
    mvc.perform(post("/api/listings/42/decisions")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"decision\":\"archive\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON));

    verifyNoInteractions(service);
  }

  @Test
  void postDecisionRejectsUnknownReasonCode() throws Exception {
    mvc.perform(post("/api/listings/42/decisions")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"decision\":\"rejected\",\"reasonCode\":\"unknown\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON));
  }

  @Test
  void postDecisionRequiresReasonForHoldAndRejected() throws Exception {
    mvc.perform(post("/api/listings/42/decisions")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"decision\":\"hold\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON));
  }

  @Test
  void postDecisionReturnsNotFoundWhenListingDoesNotExist() throws Exception {
    when(service.recordDecision(404L, "reviewing", null, "", null)).thenReturn(null);

    mvc.perform(post("/api/listings/404/decisions")
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"decision\":\"reviewing\"}"))
        .andExpect(status().isNotFound());
  }

  @Test
  void decisionHistoryReturnsNotFoundForMissingListing() throws Exception {
    when(service.decisionHistoryJson(404L)).thenReturn(null);

    mvc.perform(get("/api/listings/404/decisions"))
        .andExpect(status().isNotFound());
  }

  @Test
  void decisionReviewReturnsReportOnlySummary() throws Exception {
    when(service.decisionReviewJson()).thenReturn("{\"decision_counts\":{\"favorite\":2},\"reason_distribution\":{\"price\":1},\"funnel_conversion\":{\"reviewing_to_favorite\":0.5},\"sample_size\":2,\"eligible_for_personalization\":false}");

    mvc.perform(get("/api/review/decisions"))
        .andExpect(status().isOk())
        .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
        .andExpect(jsonPath("$.sample_size").value(2))
        .andExpect(jsonPath("$.eligible_for_personalization").value(false));
  }
}
