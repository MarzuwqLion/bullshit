import React, { useState } from "react";
import { verifyImage, verifyText } from "./api";
import { ReportView } from "./components/ReportView";
import type { VerificationReport } from "./types";

type InputMode = "text" | "screenshot";

export default function App() {
  const [mode, setMode] = useState<InputMode>("text");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<VerificationReport | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0] ?? null;
    setFile(selected);
    setError(null);
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
    }
    setPreviewUrl(selected ? URL.createObjectURL(selected) : null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setReport(null);

    if (mode === "text" && !text.trim()) {
      setError("Paste a claim, post, or paragraph to verify.");
      return;
    }
    if (mode === "screenshot" && !file) {
      setError("Upload a PNG, JPEG, or WebP screenshot to verify.");
      return;
    }

    setLoading(true);
    try {
      const result =
        mode === "text" ? await verifyText(text.trim()) : await verifyImage(file!);
      setReport(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification request failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <h1>Bullshit</h1>
        <p className="subtitle">
          Hybrid GPT-4o + TypeSafe Jev + Tavily claim verification pipeline
        </p>
      </header>

      <main>
        <form className="input-card" onSubmit={handleSubmit}>
          <div className="mode-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "text"}
              className={mode === "text" ? "tab active" : "tab"}
              onClick={() => setMode("text")}
            >
              Raw Text
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "screenshot"}
              className={mode === "screenshot" ? "tab active" : "tab"}
              onClick={() => setMode("screenshot")}
            >
              Screenshot
            </button>
          </div>

          {mode === "text" ? (
            <textarea
              className="text-input"
              rows={6}
              placeholder="Paste a post, headline, or claim to verify..."
              value={text}
              onChange={(e) => setText(e.target.value)}
              disabled={loading}
            />
          ) : (
            <div className="upload-area">
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={handleFileChange}
                disabled={loading}
              />
              {previewUrl && (
                <img
                  src={previewUrl}
                  alt="Screenshot preview"
                  className="screenshot-preview"
                />
              )}
            </div>
          )}

          {error && <div className="error-banner">{error}</div>}

          <div className="form-actions">
            <button type="submit" className="primary-btn" disabled={loading}>
              {loading ? "Verifying claims..." : "Verify Claims"}
            </button>
          </div>

          {loading && (
            <p className="pipeline-status">
              Running deterministic pipeline: Ingestion &rarr; Atomize &amp; Jev Filter &rarr;
              Tavily Search &rarr; Jev Probabilistic Scoring &rarr; Grounded Synthesis...
            </p>
          )}
        </form>

        {report && <ReportView report={report} />}
      </main>
    </div>
  );
}
