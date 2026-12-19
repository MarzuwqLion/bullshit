import { useState } from "react";
import { summary } from "../findings";
import {
  canIncludeSubmission,
  type ReportExport,
  reportDate,
  reportText,
  shareableExplanation,
  sourceHost,
} from "../reportText";
import { ActionDialog, Preview } from "./ActionDialog";
import { CorrectionCard } from "./CorrectionCard";

function ReportPreview(props: ReportExport) {
  const [include, setInclude] = useState(false);
  const { report } = props;
  const item = props.claim ?? (report.claims.length === 1 ? report.claims[0] : undefined);
  return (
    <>
      <p className="share-note">Check claims and links for personal details. Only the text below is included.</p>
      {canIncludeSubmission(props) && (
        <label className="share-option">
          <input type="checkbox" checked={include} onChange={event => setInclude(event.target.checked)} />
          Include my original submitted text
        </label>
      )}
      <Preview key={String(include)} text={reportText(props, include)} kind={props.claim ? "finding" : "report"} />
      {item && (
        <CorrectionCard
          date={report.reference_date ? reportDate(report) : report.as_of_date}
          claim={item.text}
          verdict={summary(item)}
          evidence={shareableExplanation(item)}
          example={!!props.example}
          publishers={[...new Set(item.sources.flatMap(s => sourceHost(s.url) ?? []))]}
        />
      )}
    </>
  );
}

export function ReportActions(props: ReportExport) {
  return (
    <ActionDialog
      key={`${props.report.report_id}-${props.claim?.claim_id}`}
      label={props.claim ? "Copy finding" : "Share report"}
      icon={props.claim ? "copy" : "share"}
    >
      <ReportPreview {...props} />
    </ActionDialog>
  );
}
