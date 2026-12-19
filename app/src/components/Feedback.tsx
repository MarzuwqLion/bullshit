import { useState } from "react";
import { sendFeedback } from "../api";
import { evidenceOrder, feedbackIssues, feedbackText, sourceHost } from "../reportText";
import type { ClaimVerdict, FeedbackIssue, VerificationReport } from "../types";
import { ActionDialog, Preview } from "./ActionDialog";

interface FeedbackProps {
  report: VerificationReport;
  claim: ClaimVerdict;
}

function FeedbackPreview(props: FeedbackProps) {
  const [issue, setIssue] = useState<FeedbackIssue | "">("");
  const [source, setSource] = useState("");
  const [status, setStatus] = useState<"ready" | "sending" | "sent" | "failed">("ready");
  const { ordered: sources } = evidenceOrder(props.claim);
  const chooseSource = issue === "irrelevant" && sources.length > 1;
  const locked = status === "sending" || status === "sent";
  async function send() {
    if (!issue || locked) return;
    setStatus("sending");
    try {
      await sendFeedback({
        issue,
        tier: props.claim.tier,
        outcome: props.claim.outcome,
        source_stance: issue === "irrelevant" ? (sources[Number(source)]?.stance ?? null) : null,
      });
      setStatus("sent");
    } catch {
      setStatus("failed");
    }
  }
  return (
    <>
      <p className="share-note">
        Send only the issue category, verdict, check status and, if relevant, the source’s stance. No claim text,
        images, links or report IDs are included.
      </p>
      <label className="share-field">
        What went wrong with this claim?
        <select disabled={locked} value={issue} onChange={event => setIssue(event.target.value as FeedbackIssue | "")}>
          <option value="">Choose an issue</option>
          {Object.entries(feedbackIssues).map(([value, label]) =>
            value === "irrelevant" && !sources.length ? null : (
              <option key={value} value={value}>
                {label}
              </option>
            ),
          )}
        </select>
      </label>
      {chooseSource && (
        <label className="share-field">
          Which source?
          <select disabled={locked} value={source} onChange={event => setSource(event.target.value)}>
            <option value="">Choose a source</option>
            {sources.map((item, index) => (
              <option key={item.url} value={index}>
                Source {index + 1} · {sourceHost(item.url) || "Unknown site"}
              </option>
            ))}
          </select>
        </label>
      )}
      {issue && (!chooseSource || source !== "") && (
        <>
          <div className="share-buttons">
            <button type="button" className="share-button share-primary" disabled={locked} onClick={send}>
              {status === "sending" ? "Sending…" : "Send feedback"}
            </button>
          </div>
          <p role="status" className="share-status">
            {status === "sent"
              ? "Feedback received. Thank you."
              : status === "failed"
                ? "Couldn’t send feedback. Try again or save a note."
                : ""}
          </p>
          <details>
            <summary>Save a local note</summary>
            <Preview key={`${issue}-${source}`} kind="feedback" text={feedbackText(props, issue, Number(source))} />
          </details>
        </>
      )}
    </>
  );
}

export function Feedback(props: FeedbackProps) {
  return (
    <ActionDialog key={`${props.report.report_id}-${props.claim.claim_id}`} label="Give feedback" icon="feedback">
      <FeedbackPreview {...props} />
    </ActionDialog>
  );
}
