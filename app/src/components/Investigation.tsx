import { SlidersHorizontal } from "lucide-react";
import { displayDate } from "../findings";
import type {
  CheckOptions,
  CitedSource,
  ClaimVerdict,
  InvestigationMode,
  SourceTier,
  VerificationReport,
} from "../types";
import "./Investigation.css";

export const modes = {
  standard: {
    label: "Standard",
    hint: "One search per claim, and a second pass if the first finds too little or comes back mixed. Best for a quick check.",
  },
  deep: { label: "Deep", hint: "Up to three searches per claim, including counterevidence and original records." },
  investigative: {
    label: "Investigative",
    hint: "Up to five searches per claim, including historical context and corrections.",
  },
} satisfies Record<InvestigationMode, { label: string; hint: string }>;

// Say what Investigative does on this deployment, not what it could do elsewhere.
function reviewHint(reviewer: boolean | undefined) {
  if (reviewer === undefined) return " An additional AI provider may review the claim and sources if configured.";
  return reviewer
    ? " A second AI model also reviews the claim and sources."
    : " No second-model review is set up on this deployment.";
}

export function InvestigationOptions({
  value,
  onChange,
  reviewer,
}: {
  value: CheckOptions;
  onChange: (value: CheckOptions) => void;
  // From /api/health; undefined until it answers.
  reviewer?: boolean;
}) {
  return (
    <details className="options">
      <summary>
        <SlidersHorizontal size={16} />
        {modes[value.mode].label} check
        {value.reference_date && ` · ${displayDate(value.reference_date)}`}
      </summary>
      <fieldset>
        <legend className="sr-only">Research depth</legend>
        {(Object.keys(modes) as InvestigationMode[]).map(mode => (
          <label key={mode}>
            <input
              type="radio"
              name="depth"
              value={mode}
              checked={mode === value.mode}
              onChange={() => onChange({ ...value, mode })}
            />
            {modes[mode].label}
          </label>
        ))}
      </fieldset>
      <small>
        {modes[value.mode].hint}
        {value.mode === "investigative" && reviewHint(reviewer)}{" "}
        {value.mode !== "standard" && "Uses more provider credits and may take longer."}
      </small>
      <label className="cutoff">
        Evidence cutoff
        <input
          className="field"
          type="date"
          value={value.reference_date ?? ""}
          max={new Date().toISOString().slice(0, 10)}
          onChange={event => onChange({ ...value, reference_date: event.target.value || null })}
        />
      </label>
      <small>
        Leave blank for the latest evidence. With a date, a source counts only if its text can be dated to that day or
        earlier. Live search can’t show that yet, so a dated check currently ends as “Historical evidence gap”.
      </small>
      {value.reference_date && (
        <button type="button" className="link" onClick={() => onChange({ ...value, reference_date: null })}>
          Use latest evidence
        </button>
      )}
    </details>
  );
}

// Assigned by publisher policy on the server, not by a model. Unknown publishers get no label.
const tiers: Record<SourceTier, string> = {
  reference: "Reference source",
  established: "Established publisher",
  unknown: "",
  low: "Self-published",
};

const reviews = {
  not_requested: "",
  not_configured: "No additional reviewer is configured on this deployment.",
  agreed: "A second model agreed using the same evidence. This is not an independent source.",
  disagreed: "The models disagree. We have withheld a verdict.",
  unavailable: "The second assessment did not complete.",
};

// Date mentions are not necessarily event dates. Do not infer dates from URLs,
// local numeric formats or the order in which search results were returned.
export function dateMentions(text: string) {
  const dates =
    text.match(
      /\b(?:\d{4}-\d{2}-\d{2}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+(?:\d{1,2},?\s+)?\d{4})\b/gi,
    ) ?? [];
  return [
    ...new Set(
      dates.filter(value => {
        if (!/^\d/.test(value)) return true;
        const date = new Date(value);
        return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
      }),
    ),
  ].slice(0, 4);
}

function EvidenceDates({ claim, sources }: { claim: ClaimVerdict; sources: CitedSource[] }) {
  const mentions = dateMentions(claim.original_quote || claim.text);
  const dated = sources
    .flatMap((s, i) =>
      s.published_date
        ? [
            {
              date: s.published_date,
              index: i + 1,
              possibleRevision: /\b(?:correction|corrected|updated|superseded|retracted|retraction|revised)\b/i.test(
                `${s.title} ${s.snippet}`,
              ),
            },
          ]
        : [],
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!mentions.length && !dated.length) return null;
  return (
    <div className="source-dates">
      {mentions.length > 0 && <p>Dates mentioned in the claim: {mentions.join(" · ")}</p>}
      {dated.length > 0 && (
        <>
          <p>Reported publication dates, earliest first:</p>
          <ul>
            {dated.map(row => (
              <li key={row.index}>
                [{row.index}] {displayDate(row.date)}
                {row.possibleRevision && " · Check for a revision or correction"}
              </li>
            ))}
          </ul>
        </>
      )}
      <small>
        Publication dates may differ from event dates. The earliest result isn’t necessarily the original source.
      </small>
    </div>
  );
}

export function EvidenceTrail({ claim, sources }: { claim: ClaimVerdict; sources: CitedSource[] }) {
  const details = claim.investigation;
  if (!details) return null;
  const groups = new Map<string, number[]>();
  sources.forEach((source, index) => {
    if (!source.origin_group) return;
    const group = groups.get(source.origin_group) ?? [];
    group.push(index + 1);
    groups.set(source.origin_group, group);
  });
  const linked = [...groups.values()].filter(group => group.length > 1);
  return (
    <>
      {details.searches_failed > 0 && details.searches_failed < details.searches_attempted && (
        <p className="notice">
          Partial search: {details.searches_failed} of {details.searches_attempted} searches failed. Other sources are
          shown.
        </p>
      )}
      {details.signals.length > 0 && (
        <details className="signals">
          <summary>Context to check ({details.signals.length})</summary>
          <small>These are prompts for closer reading, not proof of deception.</small>
          <ul>
            {details.signals.map(signal => (
              <li key={signal}>{signal}</li>
            ))}
          </ul>
        </details>
      )}
      <details className="trail">
        <summary>
          Evidence trail · {details.source_groups} possible origin{details.source_groups === 1 ? "" : "s"}
        </summary>
        <p>
          {details.searches_attempted
            ? `${details.searches_attempted - details.searches_failed} of ${details.searches_attempted} searches completed.`
            : "No live searches performed."}
          {details.second_pass && " A second pass looked for more evidence."}
          {details.historical_excluded > 0 && ` ${details.historical_excluded} results excluded by the date filter.`}
        </p>
        {linked.map(group => (
          <p key={group[0]}>Sources {group.join(", ")} may repeat the same reporting.</p>
        ))}
        <EvidenceDates claim={claim} sources={sources} />
        {sources.length > 0 && (
          <>
            <ol>
              {sources.map(source => {
                const related = sources.flatMap((s, i) =>
                  source.related_urls?.includes(s.url) && s.url !== source.url ? [i + 1] : [],
                );
                return (
                  <li key={source.url}>
                    <a href={source.url} target="_blank" rel="noreferrer">
                      {source.domain || source.title}
                    </a>
                    {tiers[source.tier] && ` · ${tiers[source.tier]}`}
                    {source.primary_candidate && " · Possible primary record"}
                    {source.attribution && ` · ${source.attribution}`}
                    {related.length > 0 && ` · Related to ${related.map(n => `[${n}]`).join(", ")}`}
                  </li>
                );
              })}
            </ol>
            <small>
              Groups are estimates from publishers, excerpts and attribution. Distinct groups don’t prove independent
              reporting.
            </small>
          </>
        )}
        {reviews[details.review] && <p>{reviews[details.review]}</p>}
      </details>
    </>
  );
}

export function HistoricalComparison({ earlier, latest }: { earlier: VerificationReport; latest: VerificationReport }) {
  // Re-extraction can change qualifiers; never map paraphrases or infer that a fact changed.
  return (
    <details className="trail" open>
      <summary>Then and now · {displayDate(earlier.reference_date!)}</summary>
      <small>Two searches, not an archive. New evidence or model variation can change a finding.</small>
      {earlier.claims.map(claim => {
        const matches = latest.claims.filter(current => current.text === claim.text);
        const exact = matches.length === 1 && earlier.claims.filter(item => item.text === claim.text).length === 1;
        return (
          <p key={claim.claim_id}>
            <strong>{claim.text}</strong>
            <br />
            Then: {claim.tier.toLowerCase().replace("_", " ")} · Now:{" "}
            {exact ? matches[0].tier.toLowerCase().replace("_", " ") : "no unique wording match"}
          </p>
        );
      })}
    </details>
  );
}
