import React, { useState } from "react";
import type { VerificationReport } from "../types";
import { ClaimCard } from "./ClaimCard";
import { TierBadge } from "./TierBadge";

interface ReportViewProps {
  report: VerificationReport;
}

export const ReportView: React.FC<ReportViewProps> = ({ report }) => {
  const [showExtracted, setShowExtracted] = useState(report.input_type === "screenshot");

  return (
    <section className="report-section">
      <div className="overall-card">
        <div className="overall-top">
          <div>
            <span className="eyebrow">Overall Verdict</span>
            <h2>{report.overall_score}/100</h2>
          </div>
          <TierBadge tier={report.overall_tier} size="lg" />
        </div>

        <div className="score-bar score-bar-lg">
          <div
            className={`score-fill tier-${report.overall_tier.toLowerCase()}`}
            style={{ width: `${report.overall_score}%` }}
          />
        </div>

        <p className="overall-summary">{report.summary}</p>

        <p className="provenance-meta">
          As of {report.as_of_date} &middot; Pipeline {report.pipeline_metadata.pipeline_version}
          {" "}&middot; Prompt {report.pipeline_metadata.prompt_version} &middot;{" "}
          {report.pipeline_metadata.llm_model} + {report.pipeline_metadata.jev_model}
        </p>

        {report.input_type === "screenshot" && (
          <div className="extracted-box">
            <button
              type="button"
              className="link-button"
              onClick={() => setShowExtracted((prev) => !prev)}
            >
              {showExtracted ? "Hide extracted screenshot text" : "Show extracted screenshot text"}
            </button>
            {showExtracted && <pre className="extracted-text">{report.extracted_text}</pre>}
          </div>
        )}
      </div>

      <div className="claims-section">
        <h3>Atomic Claims ({report.claims.length})</h3>
        {report.claims.length === 0 ? (
          <p className="empty-state">No verifiable factual claims were detected in this input.</p>
        ) : (
          <div className="claims-grid">
            {report.claims.map((claim) => (
              <ClaimCard key={claim.claim_id} claim={claim} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
