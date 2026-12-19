import { Copy, MessageSquare, Share, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import "./ActionDialog.css";

const icons = { share: Share, copy: Copy, feedback: MessageSquare };

export function ActionDialog({
  label,
  icon,
  children,
}: {
  label: string;
  icon: keyof typeof icons;
  children: ReactNode;
}) {
  const titleId = useId();
  const Icon = icons[icon];
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);

  return (
    <>
      <button
        type="button"
        className={`share-trigger share-trigger-${icon}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Icon size={16} aria-hidden="true" />
        {label}
      </button>
      <dialog ref={dialog} className="share-dialog" aria-labelledby={titleId} onClose={() => setOpen(false)}>
        <div className="share-heading">
          <h2 id={titleId}>{label}</h2>
          <button type="button" className="share-close" aria-label="Close" onClick={() => dialog.current?.close()}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {open && children}
      </dialog>
    </>
  );
}

function downloadText(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

// Shows the exact text that leaves the device, then copies, shares or downloads it.
export function Preview({ text, kind }: { text: string; kind: "report" | "finding" | "feedback" }) {
  const preview = useRef<HTMLTextAreaElement>(null);
  const [status, setStatus] = useState("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Copied to clipboard.");
    } catch {
      preview.current?.focus();
      preview.current?.select();
      setStatus("Use Ctrl+C, ⌘C or your device’s Copy command to copy the selected text.");
    }
  }

  async function share() {
    setStatus("");
    try {
      await navigator.share({ text });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setStatus("Sharing is unavailable. Copy the text or download the report instead.");
      }
    }
  }

  return (
    <>
      <label className="share-field">
        Exact text to {kind === "report" ? "share" : "copy"}
        <textarea ref={preview} readOnly spellCheck={false} rows={kind === "feedback" ? 4 : 10} value={text} />
      </label>
      <div className="share-buttons">
        <button type="button" className="share-button share-primary" onClick={copy}>
          Copy {kind}
        </button>
        {kind === "report" && typeof navigator.share === "function" && (
          <button type="button" className="share-button" onClick={share}>
            Share…
          </button>
        )}
        {kind !== "finding" && (
          <button type="button" className="share-button" onClick={() => downloadText(text, `fact-check-${kind}.txt`)}>
            Download .txt
          </button>
        )}
      </div>
      <p className="share-status" role="status">
        {status}
      </p>
    </>
  );
}
