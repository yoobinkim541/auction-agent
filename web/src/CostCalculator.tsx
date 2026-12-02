import { useState } from 'react';
import { acquisitionTaxRate } from './cost.ts';
import { estimateAuctionLoan, isRegulatedArea, type LoanBinding } from '../../shared/loan.ts';
import { eok, won, pct, type ListingItem, type LocationObj } from './api.ts';
import { Section } from './ui.tsx';

const BINDING_LABEL: Record<LoanBinding, string> = { ltv: 'LTV·방공제', bank: '은행 관행(낙찰가 80%·감정가 70%)', price_cap: '수도권·규제지역 총액 한도' };

/** 희망 낙찰가 입력 → 실시간 취득비용·진짜 안전마진·경락잔금대출·실투입 현금 계산기(상세 드로어). */
export function CostCalculator({ row, loc }: { row: ListingItem; loc: LocationObj }) {
  const ac = loc.acquisition_cost!;
  const [bid, setBid] = useState<number>(ac.bidPrice || row.min_bid_price || 0);
  const [homes, setHomes] = useState<number>(1);
  const [regulated, setRegulated] = useState<boolean>(() => isRegulatedArea(row.address));
  const [etc, setEtc] = useState<number>(ac.etcCost || 0);

  const tax = acquisitionTaxRate(row.property_type, bid, row.area_m2 ?? 0, { homeCountAfter: homes, isRegulatedArea: regulated });
  // 명도비·채권·인수금액은 낙찰가와 무관 → 서버 계산값을 상수로 사용
  const moveOut = ac.moveOutCost, bond = ac.bondCost, assumed = ac.assumedAmount;
  const total = bid + tax.totalKRW + moveOut + bond + assumed + etc;
  const market = loc.market_price ?? null;
  const margin = market && market > 0 ? (market - total) / market : null;
  const ratio = row.appraisal_value ? Math.round((bid / row.appraisal_value) * 100) : null;

  const presetBtn = (label: string, v: number | null) => v ? (
    <button className="mini-btn" onClick={() => setBid(v)}>{label} {eok(v)}</button>
  ) : null;

  return (
    <Section title="취득비용 계산기 · 진짜 안전마진 · 대출">
      <div className="calc-row">
        <label>희망 낙찰가</label>
        <input type="number" step={1000000} value={bid} onChange={(e) => setBid(Number(e.target.value))} />
        <span className="muted">{eok(bid)}{ratio != null ? ` · 감정가 ${ratio}%` : ''}</span>
      </div>
      <div className="calc-presets">
        {presetBtn('최저가', row.min_bid_price)}
        {presetBtn('예상낙찰', loc.expected_bid_price ?? null)}
        {presetBtn('시세', market)}
      </div>
      <div className="calc-row">
        <label>보유 주택수</label>
        <select value={homes} onChange={(e) => setHomes(Number(e.target.value))}>
          <option value={1}>1주택(기본)</option><option value={2}>2주택</option>
          <option value={3}>3주택</option><option value={4}>4주택+</option>
        </select>
        <label className="chk"><input type="checkbox" checked={regulated} onChange={(e) => setRegulated(e.target.checked)} />규제지역(조정·투기과열)</label>
      </div>
      <table className="mini">
        <tbody>
          <tr><td>낙찰가</td><td className="num">{won(bid)}</td></tr>
          <tr><td>취득세 ({tax.totalRatePct}%) <span className="muted">{tax.note}</span></td><td className="num">{won(tax.totalKRW)}</td></tr>
          <tr><td>명도비</td><td className="num">{won(moveOut)}</td></tr>
          <tr><td>국민주택채권(본인부담)</td><td className="num">{won(bond)}</td></tr>
          {assumed > 0 && <tr><td className="danger">권리 인수금액</td><td className="num danger">{won(assumed)}</td></tr>}
          <tr>
            <td>기타비용 <span className="muted">(미납관리비·법무사 등)</span></td>
            <td className="num"><input type="number" step={100000} value={etc} onChange={(e) => setEtc(Number(e.target.value))} className="etc-in" /></td>
          </tr>
          <tr className="total"><td><b>총 취득비용</b></td><td className="num"><b>{won(total)}</b></td></tr>
          <tr><td><b>진짜 안전마진</b> (시세 {eok(market)} 대비)</td><td className="num"><b className={(margin ?? 0) < 0 ? 'danger' : 'good'}>{pct(margin)}</b></td></tr>
        </tbody>
      </table>
      {ac.notes.length > 0 && <ul className="warns">{ac.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
      <p className="muted">※ 취득세·채권은 참고용 추정(취득세 과세표준=낙찰가, 채권=공시가격 기준). 명도비·채권은 낙찰가와 무관해 고정. 등기 시점 위택스·주택도시기금 재확인.</p>

      <h4>경락잔금대출 · 실투입 현금</h4>
      <LoanEstimate row={row} market={market} bid={bid} homes={homes} regulated={regulated}
        cashBase={total} cashLabel="실투입 현금" cashNote="총 취득비용 − 대출" />
    </Section>
  );
}

/**
 * 경락잔금대출 추정 표. homes/regulated 를 넘기면 그 값(상위 계산기와 공유), 안 넘기면 자체 입력칸을 띄운다.
 * cashBase − 대출 = 자기자금(라벨은 호출부가 정한다: 총 취득비용 기준 / 잔금 기준 등).
 */
export function LoanEstimate({ row, market, bid, homes, regulated, cashBase, cashLabel, cashNote }: {
  row: ListingItem; market: number | null; bid: number;
  homes?: number; regulated?: boolean;
  cashBase: number; cashLabel: string; cashNote: string;
}) {
  const [ownHomes, setOwnHomes] = useState<number>(1);
  const [ownRegulated, setOwnRegulated] = useState<boolean>(() => isRegulatedArea(row.address));
  const [firstTime, setFirstTime] = useState<boolean>(false);
  const [mci, setMci] = useState<boolean>(false);
  const [ratePct, setRatePct] = useState<number>(4.5);
  const ownControls = homes === undefined || regulated === undefined;
  const homesAfter = homes ?? ownHomes;
  const isRegulated = regulated ?? ownRegulated;
  const loan = estimateAuctionLoan({
    bid, appraisal: row.appraisal_value ?? bid, marketPrice: market, propertyType: row.property_type, address: row.address,
    homesAfter, regulated: isRegulated, firstTime, mci, rooms: 1,
  });
  const cash = Math.max(0, cashBase - loan.loan);
  const deposit = row.min_bid_price ? Math.round(row.min_bid_price * 0.1) : null;

  return (
    <>
      <div className="calc-row">
        {ownControls && <>
          <select value={ownHomes} onChange={(e) => setOwnHomes(Number(e.target.value))} aria-label="낙찰 후 보유 주택수">
            <option value={1}>1주택(기본)</option><option value={2}>2주택</option>
            <option value={3}>3주택</option><option value={4}>4주택+</option>
          </select>
          <label className="chk"><input type="checkbox" checked={ownRegulated} onChange={(e) => setOwnRegulated(e.target.checked)} />규제지역</label>
        </>}
        <label className="chk"><input type="checkbox" checked={firstTime} onChange={(e) => setFirstTime(e.target.checked)} />생애최초</label>
        <label className="chk"><input type="checkbox" checked={mci} onChange={(e) => setMci(e.target.checked)} />MCI·MCG 가입(방공제 생략)</label>
        <label>금리</label>
        <input type="number" step={0.1} min={0} value={ratePct} onChange={(e) => setRatePct(Number(e.target.value))} className="etc-in" />
        <span className="muted">%</span>
      </div>
      <table className="mini">
        <tbody>
          <tr><td>LTV {loan.ltvPct}% <span className="muted">(기준가 {eok(loan.ltvBase)} = 낙찰가·감정가 중 낮은 값)</span></td><td className="num">{won(Math.round(loan.ltvBase * loan.ltvPct / 100))}</td></tr>
          {loan.roomDeduction > 0 && <tr><td>방공제(최우선변제액)</td><td className="num">−{won(loan.roomDeduction)}</td></tr>}
          <tr><td>은행 관행 상한 <span className="muted">(낙찰가 80%·감정가 70% 중 낮은 값)</span></td><td className="num">{won(loan.bankCap)}</td></tr>
          {loan.priceCap !== null && <tr><td>수도권·규제지역 총액 한도</td><td className="num">{won(loan.priceCap)}</td></tr>}
          <tr className="total"><td><b>대출 가능 추정</b> <span className="muted">({BINDING_LABEL[loan.binding]} 기준)</span></td><td className="num"><b>{won(loan.loan)}</b></td></tr>
          <tr><td><b>{cashLabel}</b> <span className="muted">({cashNote})</span></td><td className="num"><b>{won(cash)}</b></td></tr>
          {deposit !== null && <tr><td>입찰보증금 <span className="muted">(최저가 10% · 재매각 20%, 입찰일에 현금 필요)</span></td><td className="num">{won(deposit)}</td></tr>}
          <tr><td>월 이자 <span className="muted">(만기일시 기준)</span></td><td className="num">{won(Math.round(loan.loan * ratePct / 100 / 12))}</td></tr>
        </tbody>
      </table>
      <ul className="warns">{loan.notes.map((n) => <li key={n}>{n}</li>)}</ul>
    </>
  );
}
