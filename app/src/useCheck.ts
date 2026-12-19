import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { CheckError, verifyImage, verifyText } from "./api";
import { accepted, type Draft, maxText } from "./components/Composer";
import { receiveSharedDraft } from "./incoming";
import type { CheckOptions, VerificationReport } from "./types";

export type Screen = "draft" | "checking" | "report";
export interface Result {
  report: VerificationReport;
  submitted: Draft;
  example: boolean;
  earlier?: VerificationReport;
}

export const blank: Draft = { text: "", image: null };
export const defaultOptions: CheckOptions = { mode: "standard", reference_date: null };
const maxImageBytes = 10 * 1024 * 1024;

export const settingsOf = (report: VerificationReport): CheckOptions => ({
  mode: report.mode,
  reference_date: report.reference_date,
});

// The whole draft -> checking -> report lifecycle. Only one check runs at a time.
export function useCheck(focus: RefObject<string>, acceptsPaste: boolean) {
  const [screen, setScreen] = useState<Screen>("draft");
  const [draft, setDraft] = useState<Draft>(blank);
  const [options, setOptions] = useState<CheckOptions>(defaultOptions);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [started, setStarted] = useState(0);
  const active = useRef<AbortController | null>(null);

  const setImage = useCallback(
    (image: File | null) => {
      if (active.current) return;
      const invalid =
        image && (!accepted.includes(image.type.toLowerCase()) || image.size === 0 || image.size > maxImageBytes);
      const selected = invalid ? null : image;
      setError(invalid ? "Choose a non-empty PNG, JPEG or WebP image up to 10 MB. No image is attached." : "");
      focus.current = selected ? "#remove" : "#claim";
      setDraft(old => ({ ...old, image: selected }));
      setScreen("draft");
    },
    [focus],
  );

  const edit = useCallback(
    (next: Draft, clear = false) => {
      focus.current = next.image ? "#remove" : "#claim";
      setError("");
      setDraft(next);
      if (clear) setResult(null);
      setScreen("draft");
    },
    [focus],
  );

  useEffect(() => {
    let live = true;
    receiveSharedDraft()
      .then(shared => {
        if (!live || !shared || active.current) return;
        if (shared.image) setImage(shared.image);
        else edit({ text: shared.text, image: null });
      })
      .catch(() => {
        if (live)
          setError("This shared item expired or couldn’t be opened. Paste the text or attach the image directly.");
      });
    return () => {
      live = false;
    };
  }, [setImage, edit]);

  useEffect(() => () => active.current?.abort(), []);

  useEffect(() => {
    if (!acceptsPaste || screen === "checking") return;
    const paste = (e: ClipboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      const image = Array.from(e.clipboardData?.files ?? []).find(file => file.type.startsWith("image/"));
      if (image) {
        e.preventDefault();
        setImage(image);
      }
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, [acceptsPaste, screen, setImage]);

  async function check(input: Draft, settings = options, earlier?: VerificationReport) {
    if (active.current) return;
    const text = input.text.trim();
    if (!input.image && (!text || text.length > maxText)) {
      setError(!text ? "Enter a claim or add a screenshot first." : "Shorten your text to 15,000 characters or fewer.");
      document.querySelector<HTMLElement>("#claim")?.focus();
      return;
    }
    const request = new AbortController();
    active.current = request;
    setDraft(input);
    setOptions(settings);
    setScreen("checking");
    setError("");
    const kind = input.image ? "image" : "text";
    const start = performance.now();
    setStarted(start);
    performance.mark(`check:start:${kind}`);
    try {
      const report = input.image
        ? await verifyImage(input.image, request.signal, settings)
        : await verifyText(text, request.signal, settings);
      if (request.signal.aborted) return;
      if (!Array.isArray(report.claims) || !report.pipeline_metadata) throw new Error();
      if (report.reference_date !== settings.reference_date || report.mode !== settings.mode) {
        throw new CheckError("This server didn’t apply your research settings. The result has been withheld.");
      }
      setResult({ report, submitted: input, example: false, earlier });
      setScreen("report");
      performance.measure(`check:ready:${kind}`, { start });
    } catch (err) {
      if (request.signal.aborted) return;
      setError(
        err instanceof CheckError
          ? err.message
          : "We couldn’t complete this check. Check your connection and try again.",
      );
      setScreen("draft");
      performance.mark(`check:failed:${kind}`);
    } finally {
      if (active.current === request) active.current = null;
    }
  }

  function stop() {
    active.current?.abort();
    active.current = null;
    performance.mark("check:stopped");
    edit(draft);
  }

  function showExample(report: VerificationReport) {
    setResult({ report, submitted: blank, example: true });
    setScreen("report");
  }

  return {
    screen,
    setScreen,
    draft,
    setDraft,
    options,
    setOptions,
    error,
    setError,
    result,
    started,
    setImage,
    edit,
    check,
    stop,
    showExample,
  };
}
