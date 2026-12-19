import { ArrowUpRight, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { displayDate } from "../findings";
import type { ClaimSummary, ClaimVerdict } from "../types";
import "./Library.css";

export function Library() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ClaimSummary[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "offline">("loading");
  const [searched, setSearched] = useState("");
  const pending = useRef<AbortController | null>(null);

  async function load(q: string) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setStatus("loading");
    setSearched(q);
    try {
      const res = await fetch(`/api/claims${q ? `?q=${encodeURIComponent(q)}` : ""}`, {
        signal: controller.signal,
        referrerPolicy: "no-referrer",
      });
      if (!res.ok) throw new Error();
      const { claims } = await res.json();
      if (!Array.isArray(claims)) throw new Error();
      if (!controller.signal.aborted) {
        setResults(claims);
        setStatus("ready");
      }
    } catch {
      if (!controller.signal.aborted) setStatus("offline");
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: browse the default list once on mount.
  useEffect(() => {
    void load("");
    return () => pending.current?.abort();
  }, []);

  return (
    <section className="archive">
      <p className="kicker">Public record</p>
      <h1>Claim library</h1>
      <p>
        Browse reviewed claims, the sources behind them and how each finding has changed. A similar claim isn’t
        necessarily the same one.
      </p>
      <search>
        <form
          onSubmit={e => {
            e.preventDefault();
            void load(query.trim());
          }}
        >
          <label htmlFor="public-search">Search public topics</label>
          <div>
            <input
              id="public-search"
              className="field"
              type="search"
              maxLength={120}
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Topic or keyword"
            />
            <button type="submit" className="primary">
              <Search size={16} />
              Search
            </button>
          </div>
          <small>
            Use public keywords only. Search terms are sent to the library, not taken from your private checks.
          </small>
        </form>
      </search>
      <p role="status">
        {status === "loading"
          ? "Looking up reviewed claims…"
          : status === "offline"
            ? "The public library isn’t available on this deployment. Private checks still work."
            : !results.length
              ? searched
                ? "No matching reviewed claims."
                : "No claims have been published yet."
              : searched
                ? `Results for “${searched}”`
                : "Recently reviewed"}
      </p>
      {status === "ready" &&
        results.map(item => (
          <a
            className="record"
            key={item.id}
            href={`/claims/${encodeURIComponent(item.id)}`}
            target="_blank"
            rel="noreferrer"
          >
            <span>
              {item.text}
              <small>
                {item.tier.replace("_", " ")} · {displayDate(item.as_of_date)}
              </small>
            </span>
            <ArrowUpRight size={19} />
          </a>
        ))}
    </section>
  );
}

export function Contribution({ claim }: { claim: ClaimVerdict }) {
  const [text, setText] = useState(claim.text);
  const [consent, setConsent] = useState(false);
  const [status, setStatus] = useState<"ready" | "sending" | "received" | "failed" | "invalid">("ready");
  const locked = status === "sending" || status === "received";
  async function submit() {
    if (!consent || locked || !text.trim()) return;
    setStatus("sending");
    try {
      const res = await fetch("/api/contributions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        referrerPolicy: "no-referrer",
        body: JSON.stringify({ text: text.trim(), consent: true }),
      });
      if (res.status === 400 || res.status === 422) return setStatus("invalid");
      if (!res.ok || (await res.json()).received !== true) throw new Error();
      setStatus("received");
    } catch {
      setStatus("failed");
    }
  }
  return (
    <details className="contribute">
      <summary>Contribute a public claim</summary>
      {status !== "received" && (
        <form
          onSubmit={event => {
            event.preventDefault();
            void submit();
          }}
        >
          <p>
            Only submit a publicly verifiable statement. Remove personal details, private quotes and links. This is
            separate from feedback.
          </p>
          <label>
            Exact text sent for review
            <textarea
              className="field"
              rows={3}
              value={text}
              required
              maxLength={360}
              disabled={locked}
              onChange={event => {
                setText(event.target.value);
                setConsent(false);
                setStatus("ready");
              }}
            />
          </label>
          <label className="permission">
            <input
              type="checkbox"
              checked={consent}
              disabled={locked}
              onChange={event => setConsent(event.target.checked)}
            />
            I confirm this text is public and consent to its storage, human review, possible publication and use in
            evaluation.
          </label>
          <button
            type="submit"
            className="secondary"
            disabled={locked || !consent || text.trim().length < 8 || text.length > 360}
          >
            {status === "sending" ? "Submitting…" : "Submit for review"}
          </button>
          <small>8–360 characters. No attached image or report is sent.</small>
        </form>
      )}
      <p role="status">
        {status === "received"
          ? "Submitted for human review. Nothing has been published."
          : status === "failed"
            ? "We couldn’t confirm receipt. The contribution service may not be configured."
            : status === "invalid"
              ? "Check the length and remove links or personal information."
              : ""}
      </p>
    </details>
  );
}
