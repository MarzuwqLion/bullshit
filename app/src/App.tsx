import { ArrowLeft, BookOpen, CircleHelp, ScanLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { checkHealth } from "./api";
import { Composer } from "./components/Composer";
import { DetectiveStudio } from "./components/DetectiveStudio";
import { FaqPage } from "./components/FaqPage";
import { Library } from "./components/Library";
import { ReportView } from "./components/ReportView";
import { VerdictFlood } from "./components/VerdictFlood";
import { Waiting } from "./components/Waiting";
import { type Page, usePage } from "./navigation";
import { blank, defaultOptions, type Screen, settingsOf, useCheck } from "./useCheck";

function title(page: Page, screen: Screen) {
  if (page === "library") return "Claim library";
  if (page !== "home") return "Help & privacy";
  return screen === "report" ? "Fact check" : "Check a claim";
}

function mainLabel(page: Page, screen: Screen) {
  if (page === "library") return "Claim library";
  if (page !== "home") return "Help";
  return screen === "report" ? "Fact check results" : screen === "checking" ? "Checking claims" : "Fact checker";
}

export default function App() {
  const focus = useRef("");
  const { page, navigate } = usePage(focus);
  const checker = useCheck(focus, page === "home");
  const { screen, draft, result } = checker;
  const [limit, setLimit] = useState(8);
  const [reviewer, setReviewer] = useState<boolean>();

  useEffect(() => {
    const controller = new AbortController();
    checkHealth(controller.signal)
      .then(data => {
        if (data.claim_limit > 0) setLimit(data.claim_limit);
        setReviewer(data.configured_providers?.reviewer);
      })
      .catch(() => {
        // The checker still works if health is unavailable.
      });
    return () => controller.abort();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attaching or removing an image moves focus too.
  useEffect(() => {
    document.title = `${title(page, screen)} · Bullshit`;
    const target =
      page === "privacy"
        ? "#privacy"
        : page !== "home"
          ? "main"
          : focus.current || (screen === "report" ? ".report h1" : screen === "checking" ? "main" : "");
    if (target) {
      document.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
      if (page === "privacy") document.querySelector("#privacy")?.scrollIntoView();
      else window.scrollTo(0, 0);
    }
    if (page === "home") focus.current = "";
  }, [page, screen, draft.image]);

  const reading = page !== "home" || screen === "report";
  return (
    <div className="shell">
      <VerdictFlood report={page === "home" && screen === "report" ? result?.report : undefined} />
      <header className="topbar">
        <a
          className="brand"
          href="/"
          onClick={e => {
            e.preventDefault();
            if (page !== "home") navigate("home");
            else if (screen === "report") checker.edit(draft, result?.example);
            else window.scrollTo(0, 0);
          }}
        >
          <ScanLine size={33} strokeWidth={2.6} />
          Bullshit
        </a>
        <nav className="site-nav" aria-label="Primary">
          {page === "home" && (
            <a
              className="nav"
              href="/library"
              onClick={e => {
                e.preventDefault();
                navigate("library");
              }}
            >
              <BookOpen size={18} />
              Library
            </a>
          )}
          <a
            className="nav"
            href={page === "home" ? "/faq" : "/"}
            onClick={e => {
              e.preventDefault();
              navigate(page === "home" ? "faq" : "home");
            }}
          >
            {page === "home" ? (
              <>
                <CircleHelp size={18} />
                How it works
              </>
            ) : (
              <>
                <ArrowLeft size={17} />
                Back to checker
              </>
            )}
          </a>
        </nav>
      </header>
      <main className={reading ? "reading" : "stage"} tabIndex={-1} aria-label={mainLabel(page, screen)}>
        {page === "home" && <DetectiveStudio screen={screen} />}
        {page === "library" ? (
          <Library />
        ) : page !== "home" ? (
          <FaqPage privacy={page === "privacy"} limit={limit} onBack={() => navigate("home")} />
        ) : screen === "report" && result ? (
          <ReportView
            report={result.report}
            earlier={result.earlier}
            example={result.example}
            onCompare={() =>
              void checker.check(
                { text: result.report.extracted_text, image: null },
                { mode: result.report.mode, reference_date: null },
                result.report,
              )
            }
            onEdit={() => {
              checker.setOptions(settingsOf(result.report));
              checker.edit({ text: result.report.extracted_text, image: null }, result.example);
            }}
            onNew={() => {
              checker.setOptions(defaultOptions);
              checker.edit(blank, true);
            }}
            onRetry={() => {
              performance.mark("check:retry");
              void checker.check(result.submitted, settingsOf(result.report), result.earlier);
            }}
            onHelp={() => navigate("faq")}
          />
        ) : screen === "checking" ? (
          <Waiting image={!!draft.image} started={checker.started} stop={checker.stop} />
        ) : (
          <Composer
            draft={draft}
            error={checker.error}
            limit={limit}
            reviewer={reviewer}
            options={checker.options}
            onOptions={checker.setOptions}
            onFile={checker.setImage}
            onText={text => {
              checker.setDraft({ image: null, text });
              checker.setError("");
            }}
            onSubmit={() => void checker.check(draft)}
            onPrivacy={() => navigate("privacy")}
            onPrevious={result ? () => checker.setScreen("report") : undefined}
            onExample={checker.showExample}
          />
        )}
      </main>
    </div>
  );
}
