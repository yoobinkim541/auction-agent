/**
 * 대화형 Tool-Use 경매 애널리스트 & What-If 시뮬레이터 CLI (Spring API / 텔레그램 / 터미널 공용).
 *
 * 사용:
 *   npm run analyst -- --question="2025타경101607 조정 2주택자로 3.5억에 들어가면 세후 얼마 남아?" [--listing-id=123] [--json]
 *   npm run whatif -- --listing-id=123 --bid=350000000 --homes=2 --regulated --hold-years=2 [--json]
 */
import 'dotenv/config';
import { pool } from '../shared/db.ts';
import { askAuctionAnalyst } from '../pipeline/agent/analyst.ts';
import type { WhatIfOverrides } from '../pipeline/agent/tools.ts';

function argVal(prefix: string): string | undefined {
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

async function main(): Promise<void> {
  const question = argVal('--question=') ?? argVal('-q=') ?? '이 매물의 수익성과 보류 사유를 분석해줘';
  const listingIdRaw = argVal('--listing-id=');
  const listingId = listingIdRaw ? Number(listingIdRaw) : undefined;
  const caseNo = argVal('--case=');
  const asJson = process.argv.includes('--json');
  const noLlm = process.argv.includes('--no-llm');

  const overrides: WhatIfOverrides = {};
  const bid = argVal('--bid=');
  if (bid && Number.isFinite(Number(bid))) overrides.bidPrice = Number(bid);
  const ask = argVal('--asking=');
  if (ask && Number.isFinite(Number(ask))) overrides.askingPriceCap = Number(ask);
  const capex = argVal('--capex=');
  if (capex && Number.isFinite(Number(capex))) overrides.capExOverride = Number(capex);
  const mgmt = argVal('--mgmt=');
  if (mgmt && Number.isFinite(Number(mgmt))) overrides.unpaidMgmtFeeOverride = Number(mgmt);
  const assumed = argVal('--assumed=');
  if (assumed && Number.isFinite(Number(assumed))) overrides.assumedOverride = Number(assumed);

  const profile: NonNullable<WhatIfOverrides['profile']> = {};
  const homes = argVal('--homes=');
  if (homes && Number.isFinite(Number(homes))) profile.homeCountAfter = Number(homes);
  if (process.argv.includes('--regulated')) profile.isRegulatedArea = true;
  if (process.argv.includes('--corp')) profile.isCorporation = true;
  const hold = argVal('--hold-years=');
  if (hold && Number.isFinite(Number(hold))) profile.targetHoldYears = Number(hold);
  const ltv = argVal('--ltv=');
  if (ltv && Number.isFinite(Number(ltv))) profile.loanLtvPct = Number(ltv);
  const rate = argVal('--rate=');
  if (rate && Number.isFinite(Number(rate))) profile.loanRatePct = Number(rate);
  if (Object.keys(profile).length > 0) overrides.profile = profile;

  const hasOverrides = Object.keys(overrides).length > 0;
  const res = await askAuctionAnalyst({
    question,
    listingId: listingId && Number.isSafeInteger(listingId) ? listingId : undefined,
    caseNo,
    overrides: hasOverrides ? overrides : undefined,
    useLlm: !noLlm,
  });

  if (asJson) {
    console.log(JSON.stringify(res));
  } else {
    console.log(res.answer);
    if (res.toolsUsed.length) console.log(`\n[도구: ${res.toolsUsed.join(', ')} · 모델: ${res.model}]`);
  }
  await pool().end();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
