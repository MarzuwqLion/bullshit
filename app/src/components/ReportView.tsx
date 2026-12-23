import { Pencil, Plus, RotateCcw } from "lucide-react";
import { Fragment } from "react";
import { breakdown, displayDate, headline, interrupted, labels, passages, unchecked } from "../findings";
import type { VerificationReport } from "../types";
import { ClaimCard } from "./ClaimCard";
import { HistoricalComparison, modes } from "./Investigation";
import { ReportActions } from "./ReportActions";
import { TierBadge } from "./TierBadge";
import "./ReportView.css";

interface Props {
  report: VerificationReport;
  example: boolean;
  onEdit: () => void;
  onNew: () => void;
  onHelp: () => void;
  onRetry: () => void;
  earlier?: VerificationReport;
  onCompare: () => void;
}

function jump(index: number) {
  const card = document.getElementById(`claim-${index + 1}`);
  card?.focus({ preventScroll: true });
  card?.scrollIntoView({ block: "start" });
}

function Submission({ report, onEdit }: Pick<Props, "report" | "onEdit">) {
  const { extracted_text: text, claims } = report;
  const ranges = passages(text, claims);
  const image = report.input_type === "screenshot";
  return (
    <details className="submission">
      <summary>{image ? "Review screenshot transcription" : "Review checked text"}</summary>
      <p className="note">
        {image && "Check names, dates and numbers for reading errors. "}
        {ranges.length > 0 && "Select a highlighted passage to see its finding. "}
        {ranges.length < claims.length && "Some claims couldn’t be matched to a unique passage."}
      </p>
      <div className="original">
        {ranges.map(({ start, end, index }, i) => (
          <Fragment key={start}>
            {text.slice(i ? ranges[i - 1].end : 0, start)}
            <button type="button" className={`mark ${claims[index].tier}`} onClick={() => jump(index)}>
              <span className="sr-only">Claim {index + 1}: </span>
              {text.slice(start, end)}
              <sup>{index + 1}</sup>
            </button>
          </Fragment>
        ))}
        {text.slice(ranges.length ? ranges[ranges.length - 1].end : 0)}
      </div>
      <button type="button" className="quiet" onClick={onEdit}>
        <Pencil size={16} />
        Edit and recheck text
      </button>
    </details>
  );
}

export function ReportView({ report, earlier, example, onEdit, onNew, onHelp, onRetry, onCompare }: Props) {
  const { claims, pipeline_metadata: meta } = report;
  const multiple = claims.length > 1;
  const failures = claims.filter(interrupted).length;
  const image = report.input_type === "screenshot";
  const limit = report.claim_limit;
  // Reports saved before this field existed have none.
  const skipped = report.unchecked_statements ?? [];
  const order = claims.map((claim, index) => ({ claim, index }));
  const important =
    order.find(({ claim }) => claim.tier === "FALSE") ?? order.find(({ claim }) => claim.tier === "MISLEADING");
  return (
    <section className="report">
      <div className="report-head">
        <p className="kicker">
          {example
            ? "Sample report · Not a live check"
            : `${modes[report.mode].label} · ${image ? "Screenshot" : "Text"}`}
        </p>
        <time dateTime={report.reference_date || report.as_of_date}>
          {report.reference_date && "Evidence through "}
          {displayDate(report.reference_date || report.as_of_date)}
        </time>
      </div>
      <div className="tools">
        <button type="button" className="quiet" onClick={onEdit}>
          <Pencil size={16} />
          {image ? "Edit transcription" : "Edit text"}
        </button>
        <button type="button" className="secondary" onClick={onNew}>
          <Plus size={17} />
          New check
        </button>
      </div>
      {report.reference_date && (
        <div className="notice">
          <p>
            Only sources whose text could be dated on or before the cutoff were eligible. Search returns pages as they
            read today.
          </p>
          <button type="button" className="secondary" onClick={onCompare}>
            Recheck text against today’s evidence
          </button>
          <small>Runs a new check using the same text and research depth.</small>
        </div>
      )}
      {report.mode === "investigative" && claims.some(c => c.investigation?.review === "not_configured") && (
        <p className="notice">Investigative search ran without a second model. No additional reviewer is configured.</p>
      )}
      {earlier && <HistoricalComparison earlier={earlier} latest={report} />}
      {claims.length !== 1 && <h1 tabIndex={-1}>{headline(claims, skipped.length)}</h1>}
      {multiple && <p>{breakdown(claims)}</p>}
      {multiple && important && (
        <button type="button" className="link" onClick={() => jump(important.index)}>
          See the evidence for claim {important.index + 1} ↓
        </button>
      )}
      {skipped.length > 0 && (
        <div className="notice">
          <p>{unchecked(skipped)}</p>
          <ul>
            {skipped.map(statement => (
              <li key={statement}>“{statement}”</li>
            ))}
          </ul>
        </div>
      )}
      {!claims.length && (
        <p>
          Try a specific statement about a person, event or date. For example: “The first Moon landing took place in
          1969.”
        </p>
      )}
      {failures > 0 && (
        <div className="notice">
          <p>
            {failures} {failures === 1 ? "check was" : "checks were"} interrupted. A service problem is not evidence
            against a claim. Retrying runs the entire submission again.
          </p>
          <button type="button" className="secondary" onClick={onRetry}>
            <RotateCcw size={16} />
            Retry submission
          </button>
        </div>
      )}
      {multiple && (
        <nav className="index" aria-label="Claims checked">
          <h2 className="kicker">Claims checked ({claims.length})</h2>
          {order.map(({ claim, index }) => (
            <button type="button" key={claim.claim_id} onClick={() => jump(index)}>
              <span>
                {index + 1}. {claim.text}
              </span>
              <TierBadge claim={claim} />
            </button>
          ))}
        </nav>
      )}
      {(multiple || image || !claims.length) && <Submission report={report} onEdit={onEdit} />}
      {!example && claims.length >= limit && (
        <p className="notice">This check reached the {limit}-claim limit. Check other passages separately.</p>
      )}
      {order.map(({ claim, index }) => (
        <ClaimCard key={claim.claim_id} report={report} claim={claim} index={index} example={example} />
      ))}
      {multiple && <ReportActions report={report} example={example} />}
      {!multiple && !image && claims.length === 1 && <Submission report={report} onEdit={onEdit} />}
      {!example && (
        <details className="method">
          <summary>How we checked</summary>
          <p>
            We select up to {limit} factual claims and search for evidence on each. Wording may be clarified and dates
            interpreted relative to the check date. Numbers in the explanation link to the sources it cites.
          </p>
          <p>
            Scores are adjusted model estimates, not measured probabilities. Insufficient evidence and incomplete checks
            are not scored here.
          </p>
          {claims.map(
            (c, i) =>
              c.tier !== "UNVERIFIED" && (
                <p key={c.claim_id}>
                  Claim {i + 1} · {labels[c.tier]} · Adjusted score {c.truth_score}/100 · Evidence strength{" "}
                  {Math.round(c.evidence_sufficiency * 100)}%
                </p>
              ),
          )}
          <p>
            Checked {displayDate(report.as_of_date)} · Pipeline {meta.pipeline_version} · Prompts {meta.prompt_version}{" "}
            · {meta.llm_model} + {meta.jev_model}
            {image && ` · Transcription: ${meta.vision_model}`}
            {meta.review_model && ` · Additional review: ${meta.review_model}`}
          </p>
        </details>
      )}
      <button type="button" className="link" onClick={onHelp}>
        How to read these findings
      </button>
    </section>
  );
}
