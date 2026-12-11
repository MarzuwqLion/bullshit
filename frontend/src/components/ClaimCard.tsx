import React from "react";
import type { ClaimVerdict } from "../types";
import { TierBadge } from "./TierBadge";

interface ClaimCardProps {
  claim: ClaimVerdict;
}

export const ClaimCard: React.FC<ClaimCardProps> = ({ claim }) => {
  const sufficiencyPct = Math.round(claim.evidence_sufficiency * 100);

  return (
    <article className="claim-card">
      <div className="claim-header">
        <span className="claim-id">{claim.claim_id}</span>
        <TierBadge tier={claim.tier} />
      </div>

      <p className="claim-text">{claim.text}</p>

      <div className="metrics-row">
        <div className="metric-block">
          <div className="metric-label">
            <span>Truth Score (Jev P = {claim.truth_probability.toFixed(2)})</span>
            <strong>{claim.truth_score}/100</strong>
          </div>
          <div className="score-bar">
            <div
              className={`score-fill tier-${claim.tier.toLowerCase()}`}
              style={{ width: `${claim.truth_score}%` }}
            />
          </div>
        </div>

        <div className="metric-block">
          <div className="metric-label">
            <span>Evidence Sufficiency</span>
            <strong>{sufficiencyPct}%</strong>
          </div>
          <div className="score-bar">
            <div
              className="score-fill sufficiency-fill"
              style={{ width: `${sufficiencyPct}%` }}
            />
          </div>
        </div>
      </div>

      <p className="claim-reasoning">{claim.reasoning}</p>

      <div className="sources-section">
        <h4>Verified Sources ({claim.sources.length})</h4>
        {claim.sources.length === 0 ? (
          <p className="empty-sources">No verified sources cited.</p>
        ) : (
          <ul className="sources-list">
            {claim.sources.map((src) => (
              <li key={src.url} className="source-item">
                <div className="source-top">
                  <span className={`stance-tag stance-${src.stance}`}>
                    {src.stance}
                  </span>
                  <a href={src.url} target="_blank" rel="noreferrer">
                    {src.title || src.domain || src.url}
                  </a>
                  {src.domain && <span className="source-domain">{src.domain}</span>}
                </div>
                {src.snippet && <p className="source-snippet">{src.snippet}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </article>
  );
};
