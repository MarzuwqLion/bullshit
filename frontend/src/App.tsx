import React, { useCallback, useEffect, useRef, useState } from "react";
import { verifyImage, verifyText } from "./api";
import { BackgroundVideo, type BackgroundClip } from "./components/BackgroundVideo";
import { FaqPage } from "./components/FaqPage";
import { ReportView } from "./components/ReportView";
import type { VerificationReport } from "./types";

type InputMode = "text" | "screenshot";
type PageView = "home" | "faq";

const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

function extensionForMime(mime: string): string {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  return "png";
}

function readPageFromLocation(): PageView {
  if (typeof window === "undefined") return "home";
  const path = window.location.pathname.toLowerCase();
  const hash = window.location.hash.toLowerCase();
  return path === "/faq" || hash === "#faq" ? "faq" : "home";
}

export default function App() {
  const [page, setPage] = useState<PageView>(readPageFromLocation);
  const [mode, setMode] = useState<InputMode>("text");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<VerificationReport | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 1 = idle before query, 2 = search/verification underway, 3 = results ready
  const activeClip: BackgroundClip =
    page === "faq" ? 1 : loading ? 2 : report ? 3 : 1;

  const navigate = useCallback((next: PageView) => {
    setPage(next);
    const targetPath = next === "faq" ? "/faq" : "/";
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, "", targetPath);
    }
  }, []);

  useEffect(() => {
    const onPopState = () => setPage(readPageFromLocation());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const selectImageFile = useCallback((selected: File | null) => {
    setError(null);
    if (!selected) {
      setFile(null);
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      return;
    }

    const mime = selected.type.toLowerCase();
    if (!ALLOWED_IMAGE_TYPES.has(mime)) {
      setError(`Unsupported image type '${mime || "unknown"}'. Allowed: PNG, JPEG, WebP.`);
      return;
    }

    const namedFile =
      selected.name && selected.name.trim()
        ? selected
        : new File([selected], `pasted-screenshot.${extensionForMime(mime)}`, {
            type: mime,
          });

    setMode("screenshot");
    setFile(namedFile);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(namedFile);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      if (page !== "home" || loading || !e.clipboardData) return;

      const items = Array.from(e.clipboardData.items ?? []);
      const imageItem = items.find((item) => item.kind === "file" && item.type.startsWith("image/"));
      if (imageItem) {
        const blob = imageItem.getAsFile();
        if (blob) {
          e.preventDefault();
          selectImageFile(blob);
          return;
        }
      }

      const files = Array.from(e.clipboardData.files ?? []);
      const imageFile = files.find((f) => f.type.startsWith("image/"));
      if (imageFile) {
        e.preventDefault();
        selectImageFile(imageFile);
      }
    };

    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [page, loading, selectImageFile]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    selectImageFile(e.target.files?.[0] ?? null);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (loading) return;
    const dropped = e.dataTransfer.files?.[0] ?? null;
    if (dropped) {
      selectImageFile(dropped);
    }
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
      setError("Upload or paste (Ctrl+V) a PNG, JPEG, or WebP screenshot to verify.");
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
        <div className="brand-block">
          <h1>
            <a
              href="/"
              className="brand-link"
              onClick={(e) => {
                e.preventDefault();
                navigate("home");
              }}
            >
              Bullshit
            </a>
          </h1>
          <p className="subtitle">Evidence-grounded claim verification</p>
        </div>

        <nav className="header-nav" aria-label="Primary">
          {page === "home" ? (
            <a
              href="/faq"
              className="nav-link"
              onClick={(e) => {
                e.preventDefault();
                navigate("faq");
              }}
            >
              FAQ
            </a>
          ) : (
            <a
              href="/"
              className="nav-link"
              onClick={(e) => {
                e.preventDefault();
                navigate("home");
              }}
            >
              Checker
            </a>
          )}
        </nav>
      </header>

      <div className="stage-layout">
        <aside className="character-stage">
          <BackgroundVideo clip={activeClip} />
        </aside>

        <main className="workspace-panel">
          {page === "faq" ? (
            <FaqPage onBack={() => navigate("home")} />
          ) : (
            <>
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
                    rows={4}
                    placeholder="Paste a claim, post, or headline (or press Ctrl+V to paste a screenshot)..."
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    disabled={loading}
                  />
                ) : (
                  <div
                    className={`upload-area ${isDragging ? "is-dragging" : ""}`}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (!loading) setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={handleDrop}
                  >
                    <div className="upload-controls">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        onChange={handleFileChange}
                        disabled={loading}
                      />
                      {file && (
                        <button
                          type="button"
                          className="secondary-btn"
                          onClick={() => selectImageFile(null)}
                          disabled={loading}
                        >
                          Clear image
                        </button>
                      )}
                    </div>
                    <p className="upload-hint">
                      Choose a file, drag &amp; drop, or press <strong>Ctrl+V</strong> anywhere to
                      paste from clipboard (PNG, JPEG, WebP).
                    </p>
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
                    {loading ? "Investigating..." : "Verify Claims"}
                  </button>
                </div>

                {loading && (
                  <p className="pipeline-status">
                    Extracting claims, searching live sources, and scoring evidence...
                  </p>
                )}
              </form>

              {report && <ReportView report={report} />}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
