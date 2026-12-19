import { ArrowUpRight, BookOpen } from "lucide-react";
import { Fragment } from "react";
import { description, displayDate, interrupted } from "../findings";
import { evidenceOrder } from "../reportText";
import type { CitedSource, ClaimVerdict, VerificationReport } from "../types";
import { Feedback } from "./Feedback";
import { EvidenceTrail } from "./Investigation";
import { Contribution } from "./Library";
import { ReportActions } from "./ReportActions";
import { TierBadge } from "./TierBadge";
import "./ClaimCard.css";

const stances = { supports: "Supports", refutes: "Contradicts", context: "Background" };

function Evidence({ source, number }: { source: CitedSource; number: number }) {
  return (
    <div className="evidence">
      <div className="byline">
        <span className={`stance ${source.stance}`}>{stances[source.stance]}</span>
        <span>{source.domain || new URL(source.url).hostname}</span>
        {source.published_date && <time>{displayDate(source.published_date)}</time>}
      </div>
      <a href={source.url} target="_blank" rel="noreferrer" onClick={() => performance.mark("check:source")}>
        <span>
          [{number}] {source.title || source.domain || source.url}
        </span>
        <ArrowUpRight size={17} />
      </a>
      {source.snippet && (
        <details className="excerpt">
          <summary>
            Read excerpt<span className="sr-only"> from {source.title || source.domain}</span>
          </summary>
          <blockquote>{source.snippet}</blockquote>
        </details>
      )}
    </div>
  );
}

function Explanation({ claim, sources }: { claim: ClaimVerdict; sources: CitedSource[] }) {
  const text = description(claim);
  const references = sources
    .flatMap((source, index) => {
      const ref = claim.citations?.indexOf(source.url) ?? -1;
      if (ref < 0) return [];
      const passage = claim.citation_passages?.[ref];
      const start = passage ? text.indexOf(passage) : -1;
      const end = passage && start >= 0 && start === text.lastIndexOf(passage) ? start + passage.length : text.length;
      return [{ end, source, number: index + 1 }];
    })
    .sort((a, b) => a.end - b.end);
  return (
    <p className="reason">
      {references.map(({ end, source, number }, i) => (
        <Fragment key={source.url}>
          {text.slice(i ? references[i - 1].end : 0, end)}{" "}
          <a
            className="citation"
            href={source.url}
            target="_blank"
            rel="noreferrer"
            onClick={() => performance.mark("check:source")}
            aria-label={`Source ${number}: ${source.title || source.domain}, ${stances[source.stance]}`}
          >
            [{number}]
          </a>
        </Fragment>
      ))}
      {text.slice(references.length ? references[references.length - 1].end : 0)}
    </p>
  );
}

export function ClaimCard({
  claim,
  report,
  index,
  example,
}: {
  claim: ClaimVerdict;
  report: VerificationReport;
  index: number;
  example: boolean;
}) {
  const multiple = report.claims.length > 1;
  const { primary, rest, ordered } = evidenceOrder(claim);
  const Heading = multiple ? "h2" : "h1";
  return (
    <article className="finding" id={`claim-${index + 1}`} tabIndex={-1}>
      <div className="verdict" id={`verdict-${index + 1}`}>
        <TierBadge claim={claim} />
        {multiple && (
          <span>
            Claim {index + 1} of {report.claims.length}
          </span>
        )}
      </div>
      <Heading tabIndex={-1} aria-describedby={`verdict-${index + 1}`}>
        {claim.text}
      </Heading>
      {(claim.tier === "FALSE" || claim.tier === "MISLEADING") && <p className="kicker">What the evidence says</p>}
      <Explanation claim={claim} sources={ordered} />
      {primary.map((source, i) => (
        <Evidence key={source.url} source={source} number={i + 1} />
      ))}
      {rest.length > 0 && (
        <details className="more">
          <summary>
            <BookOpen size={17} />
            {primary.length ? "More sources" : "Background sources"} ({rest.length})
          </summary>
          {rest.map((source, i) => (
            <Evidence key={source.url} source={source} number={i + 1 + primary.length} />
          ))}
        </details>
      )}
      {!ordered.length && !interrupted(claim) && <p className="note">No direct sources to show.</p>}
      <EvidenceTrail claim={claim} sources={ordered} />
      <div className="finding-actions">
        <ReportActions report={report} claim={multiple ? claim : undefined} example={example} />
        {!example && <Feedback report={report} claim={claim} />}
      </div>
      {!example && <Contribution claim={claim} />}
    </article>
  );
}
