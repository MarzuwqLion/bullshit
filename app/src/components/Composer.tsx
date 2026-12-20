import { ArrowRight, ArrowUpRight, Clock3, ImagePlus, LockKeyhole, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { examples } from "../examples";
import type { CheckOptions, VerificationReport } from "../types";
import { InvestigationOptions } from "./Investigation";
import "./Composer.css";

export const maxText = 15000;
export const accepted = ["image/png", "image/jpeg", "image/webp"];
export type Draft = { text: string; image: File | null };

interface Props {
  draft: Draft;
  options: CheckOptions;
  onOptions: (value: CheckOptions) => void;
  limit: number;
  reviewer?: boolean;
  error: string;
  onFile: (file: File | null) => void;
  onText: (text: string) => void;
  onSubmit: () => void;
  onExample: (example: VerificationReport) => void;
  onPrivacy: () => void;
  onPrevious?: () => void;
}

function Attachment({ file, remove }: { file: File; remove: () => void }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return (
    <div className="attachment">
      {url && <img src={url} alt="Screenshot preview" />}
      <div>
        <strong>{file.name || "Pasted screenshot"}</strong>
        <small>{Math.ceil(file.size / 1024).toLocaleString()} KB · Ready to check</small>
        <small>We check the words, not whether the image is authentic.</small>
      </div>
      <button id="remove" className="quiet" type="button" onClick={remove} aria-label="Remove screenshot">
        <X size={20} />
      </button>
    </div>
  );
}

export function Composer({
  draft: { text, image },
  options,
  onOptions,
  limit,
  reviewer,
  error,
  onFile,
  onText,
  onSubmit,
  onPrivacy,
  onExample,
  onPrevious,
}: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const count = text.trim().length;
  return (
    <div className="composer-area">
      <div className="pitch">
        <h1>
          Is it <em>bullshit?</em>
        </h1>
        <p>Paste a post, headline, or screenshot. We’ll check what the evidence actually says.</p>
      </div>
      <form
        className={`composer${dragging ? " dragging" : ""}`}
        onSubmit={e => {
          e.preventDefault();
          onSubmit();
        }}
        onKeyDown={e => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.currentTarget.requestSubmit();
          }
        }}
        onDragOver={e => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={e => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={e => {
          setDragging(false);
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          onFile(e.dataTransfer.files[0]);
        }}
      >
        <input
          type="file"
          ref={picker}
          hidden
          aria-label="Choose screenshot"
          accept={accepted.join(",")}
          onChange={e => {
            const selected = e.target.files?.[0];
            if (selected) onFile(selected);
            e.target.value = "";
          }}
        />
        {image ? (
          <Attachment file={image} remove={() => onFile(null)} />
        ) : (
          <>
            <label htmlFor="claim">What do you want to check?</label>
            <textarea
              id="claim"
              value={text}
              rows={3}
              placeholder="Type a claim or paste something here…"
              aria-invalid={count > maxText}
              aria-describedby={`limits${error ? " check-error" : ""}`}
              onChange={e => onText(e.target.value)}
            />
            {count > 12000 && (
              <small className={count > maxText ? "invalid" : ""}>{count.toLocaleString()} / 15,000 characters</small>
            )}
          </>
        )}
        <InvestigationOptions value={options} onChange={onOptions} reviewer={reviewer} />
        {error && (
          <p role="alert" id="check-error" className="error">
            {error}
          </p>
        )}
        <div className="form-row">
          <button className="attach" type="button" onClick={() => picker.current?.click()} aria-describedby="limits">
            <ImagePlus size={19} />
            {image ? "Replace" : "Add screenshot"}
          </button>
          <button
            className="primary"
            type="submit"
            title="Check facts (Ctrl or ⌘ + Enter)"
            aria-keyshortcuts="Control+Enter Meta+Enter"
          >
            Check facts <ArrowRight size={19} />
          </button>
        </div>
      </form>
      <div className="helper">
        <span id="limits">
          Up to {limit} claims · {image ? "PNG, JPEG, WebP · 10 MB" : "15,000 characters"}
        </span>
        <button type="button" className="link" onClick={onPrivacy}>
          <LockKeyhole size={14} />
          Privacy
        </button>
      </div>
      {image && (
        <p className="note">
          Crop out private details before sending.{" "}
          {text && "Only the screenshot will be checked. Remove it to restore your text."}
        </p>
      )}
      {!image && !text && (
        <p className="note">Drop or paste PNG, JPEG or WebP up to 10 MB. Remove private details first.</p>
      )}
      {onPrevious && (
        <button type="button" className="quiet" onClick={onPrevious}>
          <Clock3 size={17} /> View previous check
        </button>
      )}
      {!image && !text && !onPrevious && (
        <section className="examples" aria-label="Example reports">
          <h2 className="kicker">Explore a sample report</h2>
          {examples.map(example => (
            <button type="button" key={example.report_id} onClick={() => onExample(example)}>
              <span>{example.extracted_text}</span>
              <ArrowUpRight size={17} />
            </button>
          ))}
        </section>
      )}
    </div>
  );
}
