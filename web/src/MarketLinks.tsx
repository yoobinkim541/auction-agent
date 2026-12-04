import { useState } from 'react';
import { buildMarketLinks, copyStatusText, copyToClipboard, lotAddress, type MarketLinkInput } from './market-links.ts';

type CopyState = { site: string; ok: boolean } | null;

/** 외부 시세·실거래 사이트 바로가기. 위치를 URL 로 못 넘기는 사이트는 주소를 복사하고 연다. */
export function MarketLinks({ address, propertyType, lat, lng }: MarketLinkInput) {
  const [copy, setCopy] = useState<CopyState>(null);
  const links = buildMarketLinks({ address, propertyType, lat, lng });
  const query = lotAddress(address);

  // 링크는 기본 동작으로 새 탭에서 열리고, 여기서는 주소만 복사한다. http(비보안) 접속에서는 클립보드가 없다.
  const copyAddress = (site: string) => {
    void copyToClipboard(query, navigator.clipboard).then((ok) => setCopy({ site, ok }));
  };

  // 주소도 좌표도 못 쓰는 매물은 낼 링크가 없다 — 라벨만 남기지 않는다.
  if (links.length === 0) return null;

  return (
    <div className="market-links">
      <span className="market-links-label">외부 시세</span>
      {links.map((l) => (
        <a
          key={l.id}
          href={l.url}
          target="_blank"
          rel="noopener noreferrer"
          title={l.mode === 'copy' ? `${l.hint} — 주소를 복사하고 첫 화면을 엽니다` : l.hint}
          onClick={l.mode === 'copy' ? () => copyAddress(l.label) : undefined}
        >
          {l.label}{l.mode === 'copy' && <span className="market-links-copy">주소 복사</span>}
        </a>
      ))}
      {copy && (
        <p className="muted market-links-status" role="status">
          {copyStatusText(copy.site, copy.ok, query)}
        </p>
      )}
    </div>
  );
}
