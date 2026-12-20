import { ArrowLeft } from "lucide-react";
import "./FaqPage.css";

// Only explicitly reviewed public artifacts are bundled. Private runs live outside src.
interface Comparison {
  dataset_version: string;
  methodology: string;
  as_of_date: string;
  mode: string;
  runs: Array<{
    provider: string;
    model: string;
    pass: { n: number; total: number };
    catastrophic: { n: number };
    outage: { n: number };
  }>;
}
const comparisons = import.meta.glob<Comparison>("../published/*.json", { eager: true, import: "default" });

export function FaqPage({ privacy, limit, onBack }: { privacy: boolean; limit: number; onBack: () => void }) {
  return (
    <article className="faq">
      <h1>How it works</h1>
      <p>
        We compare the words in your submission with web sources. We don’t authenticate photos, accounts, or the person
        who wrote a post.
      </p>
      <section id="privacy" tabIndex={-1} className={privacy ? "selected" : ""}>
        <h2>What happens to my data?</h2>
        <p>
          Remove private details before submitting. Selecting or pasting a screenshot creates a local preview. Checking
          sends the image to OpenAI for transcription. OpenAI also processes text to identify claims and explain
          findings.
        </p>
        <p>
          Tavily receives search queries based on the claims. TypeSafe evaluates the claims and retrieved excerpts.
          These services have their own data policies. We can’t promise they retain nothing.
        </p>
        <p>
          Investigative checks can also send claims and excerpts to a second model provider configured by the operator.
          Use Standard or Deep to skip this review.
        </p>
        <p>
          Reports stay in this tab unless you copy, download or share them. Optional server diagnostics can include
          scores, domains and timings, not raw screenshots. The checker records performance timings in your tab without
          your input. Sample reports run locally.
        </p>
        <p>
          If you choose Send feedback, we log the issue category, verdict, check status and relevant source stance. The
          feedback form sends no claim text, image, report ID or links.
        </p>
        <p>
          Contributing is a separate opt-in. Only the public statement you approve is submitted for storage and human
          review. It can be published or used for evaluation. Don’t include personal information. Ordinary checks never
          populate the public library.
        </p>
      </section>
      <h2>What can I check?</h2>
      <p>
        Paste up to 15,000 characters, or choose a PNG, JPEG or WebP screenshot up to 10 MB. A link alone won’t import
        the article. On a keyboard, use Ctrl or ⌘ + V to paste and Ctrl or ⌘ + Enter to check.
      </p>
      <p>
        No extension or installation is needed. On supported mobile browsers, adding this site to your home screen can
        also make Bullshit a share destination. Shared content opens as an editable draft, not an automatic check.
      </p>
      <p>
        We select up to {limit} checkable statements, skipping opinions and filler. For a long article, check smaller
        sections separately. Check dates carefully: “yesterday” may be interpreted relative to the check date, not the
        original post.
      </p>
      <h2>Which check should I use?</h2>
      <p>
        Standard runs one search per claim. If that finds too little or the result is mixed, it runs one more pass with
        two extra searches. Deep also looks for counterevidence and original records. Investigative adds searches for
        historical reporting and corrections, plus a second assessment when configured. A search budget limits how much
        work a long post can trigger, so on a long post only some claims get the second pass.
      </p>
      <p>
        A cutoff asks what could be shown by that day, so a source counts only if its text can be dated to the cutoff or
        earlier. Search returns pages as they read today, and the date a page first appeared doesn’t prove when its text
        was written. Until archived copies are checked, a check with a cutoff ends as “Historical evidence gap”.
        Comparing two checks shows differences in findings, not proof of a change in the world.
      </p>
      <h2>How do you decide?</h2>
      <ol>
        <li>Identify individual claims in the text or transcription.</li>
        <li>
          Search the web for relevant evidence about each claim. We skip social posts, homework-answer sites and AI
          answer pages, and put wire services, fact-checkers, official bodies and large newsrooms first.
        </li>
        <li>
          Assess whether the evidence is sufficient and whether each source supports, contradicts or just gives
          background.
        </li>
        <li>Explain the findings using the available sources. Open a source to check our interpretation.</li>
      </ol>
      <h2>What do the labels mean?</h2>
      <dl>
        <dt>Verified</dt>
        <dd>
          Strong support from a reference source, such as a wire service, fact-checker or official body, or from two
          established publishers with distinct apparent origins. Similar excerpts, credit lines and shared publishers
          can indicate repeated reporting. They can’t prove independence.
        </dd>
        <dt>Mostly true</dt>
        <dd>Generally supported, but there may be caveats or limited independent confirmation.</dd>
        <dt>Mixed</dt>
        <dd>The assessment falls between supported and contradicted. Read the explanation for the distinction.</dd>
        <dt>Misleading</dt>
        <dd>The statement gives a distorted impression or leaves out important context.</dd>
        <dt>False</dt>
        <dd>The evidence contradicts the claim.</dd>
        <dt>Not enough evidence</dt>
        <dd>We can’t establish whether the claim is true or false. A failed check is labeled separately.</dd>
      </dl>
      <details>
        <summary>Can the checker get it wrong?</summary>
        <p>
          Yes. Search can miss sources, publishers may repeat the same account, and AI can misread a screenshot or an
          article. A link means the page appeared in search, not that its contents are correct. Excerpts are search
          snippets, not full articles.
        </p>
        <p>
          Check the wording in the report. Use Edit to correct the text and run a new check, or use the feedback option
          on a finding.
        </p>
      </details>
      <details>
        <summary>What do the technical scores mean?</summary>
        <p>
          Scores are model estimates adjusted by evidence rules, not measured probabilities. With sufficient evidence,
          the ranges are Verified 80–100, Mostly true 60–79, Mixed 40–59, Misleading 20–39 and False 0–19. Limited
          corroboration can cap a score at 79.
        </p>
        <p>
          Missing or insufficient evidence overrides the score. We report each finding separately so a correction can’t
          disappear in an average. The check date, model names and versions are under How we checked.
        </p>
      </details>
      <h2 id="benchmark">How accurate is Bullshit?</h2>
      <p>
        We test claim extraction, verdicts, whether citations support them, and when the checker should withhold
        judgment. An outage isn’t a successful abstention. We test opposing wordings against known answers and check
        screenshot transcription separately.
      </p>
      <p>
        We measure calibration only for eligible single-claim model predictions, before score limits. Offline
        simulations test the software, not real-world accuracy.
      </p>
      {!Object.keys(comparisons).length && (
        <p>
          No independently reviewed comparison has been published yet. We don’t know whether Bullshit outperforms a
          general-purpose AI.
        </p>
      )}
      {Object.entries(comparisons).map(([path, result]) => (
        <details key={path}>
          <summary>
            {result.as_of_date} · {result.mode} · {result.dataset_version}
          </summary>
          {result.runs.map(run => (
            <p key={`${run.provider}/${run.model}`}>
              <strong>
                {run.provider} · {run.model}
              </strong>
              <br />
              {run.pass.n} of {run.pass.total} cases passed · {run.catastrophic.n} severe reversals · {run.outage.n}{" "}
              outages
            </p>
          ))}
          <a
            download="benchmark.json"
            href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(result))}`}
          >
            Download all reported metrics · {result.methodology}
          </a>
        </details>
      ))}
      <button type="button" className="secondary" onClick={onBack}>
        <ArrowLeft size={17} />
        Back to checker
      </button>
    </article>
  );
}
