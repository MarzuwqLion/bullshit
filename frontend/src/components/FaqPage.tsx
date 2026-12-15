import React from "react";

interface FaqPageProps {
  onBack: () => void;
}

export const FaqPage: React.FC<FaqPageProps> = ({ onBack }) => {
  return (
    <section className="faq-section">
      <div className="faq-card">
        <div className="faq-header">
          <div>
            <span className="eyebrow">Frequently Asked Questions</span>
            <h2>About Bullshit</h2>
          </div>
          <button type="button" className="secondary-btn" onClick={onBack}>
            &larr; Back to Checker
          </button>
        </div>

        <div className="faq-list">
          <div className="faq-item">
            <h3>What is Bullshit?</h3>
            <p>
              Bullshit is a fast, evidence-grounded fact-checking tool for social posts, headlines,
              and screenshots. Instead of letting a chatbot guess from memory, it breaks submissions
              into individual factual claims, searches live web sources, scores each claim
              probabilistically, and backs every verdict with verifiable links.
            </p>
          </div>

          <div className="faq-item">
            <h3>How does the verification pipeline work?</h3>
            <p>Every submission runs through the same deterministic four-stage pipeline:</p>
            <ol className="faq-steps">
              <li>
                <strong>Decoupled Ingestion:</strong> Raw text is cleaned directly, while pasted or
                uploaded screenshots are transcribed by a vision model (GPT-4o) that strips out UI
                clutter like likes, timestamps, and menus before any fact-checking begins.
              </li>
              <li>
                <strong>Claim Atomization &amp; Filtering:</strong> Long or compound posts are split
                into standalone factual assertions. A fast decision model (TypeSafe Jev) filters out
                pure opinions and filler so only checkable claims are searched.
              </li>
              <li>
                <strong>Live Evidence Retrieval:</strong> Each atomic claim is checked against live
                web search results (via Tavily), capturing exact source URLs and excerpts.
              </li>
              <li>
                <strong>Probabilistic Scoring &amp; Grounded Synthesis:</strong> TypeSafe Jev scores
                how well the retrieved evidence supports or refutes each claim, checks whether
                evidence is actually sufficient, and classifies each source&apos;s stance. A
                concise rationale is then generated strictly from the surviving verified sources.
              </li>
            </ol>
          </div>

          <div className="faq-item">
            <h3>What do the verdict tiers and scores mean?</h3>
            <ul className="faq-tiers">
              <li><strong>VERIFIED (80&ndash;100):</strong> Strongly supported by retrieved evidence.</li>
              <li><strong>MOSTLY TRUE (60&ndash;79):</strong> Largely accurate with minor nuance or caveats.</li>
              <li><strong>MIXED (40&ndash;59):</strong> Conflicting evidence or partially accurate claims.</li>
              <li><strong>MISLEADING (20&ndash;39):</strong> Missing critical context or substantially distorted.</li>
              <li><strong>FALSE (0&ndash;19):</strong> Directly contradicted by retrieved evidence.</li>
              <li>
                <strong>UNVERIFIED:</strong> Not enough direct evidence was found to verify or
                refute the claim.
              </li>
            </ul>
          </div>

          <div className="faq-item">
            <h3>Why do some claims come back as UNVERIFIED instead of a guess?</h3>
            <p>
              By design, Bullshit refuses to speculate. Even if an AI model feels confident, a hard
              programmatic guardrail forces a claim to <strong>UNVERIFIED</strong> (and caps its
              truth score low) whenever search returns no relevant sources or evidence sufficiency
              falls below threshold.
            </p>
          </div>

          <div className="faq-item">
            <h3>Can the AI make up fake source links?</h3>
            <p>
              No. Every URL attached to a verdict is programmatically checked against the exact URLs
              returned by live search for that claim, and unsafe or invented links are automatically
              stripped. Click <strong>Verified sources</strong> on any claim card to inspect the
              links and expand source context on demand.
            </p>
          </div>

          <div className="faq-item">
            <h3>What happens to screenshots and text I submit?</h3>
            <p>
              Screenshots are transcribed in memory to extract claim text and are never persisted by
              telemetry logs. Optional diagnostic telemetry records only anonymized scoring metrics,
              source domains, and latency to improve probability calibration over time.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
};
