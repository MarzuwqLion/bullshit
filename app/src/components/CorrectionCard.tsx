import { ImageDown } from "lucide-react";
import { useState } from "react";
import "./CorrectionCard.css";

interface CardContent {
  date: string;
  claim: string;
  verdict: string;
  evidence: string;
  publishers: string[];
  example: boolean;
}

// Never truncate the claim, verdict, or correction to make an image fit.
function renderCard(data: CardContent) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const width = 1080;
  const rows: Array<{ value: string; y: number; font: string; color: string }> = [];
  let y = 36;
  function paragraph(value: string, size: number, weight: number, color: string) {
    const font = `${weight} ${size}px "Plus Jakarta Sans Variable", sans-serif`;
    ctx!.font = font;
    let line = "";
    const next = () => {
      if (line) {
        y += Math.ceil(size * 1.4);
        rows.push({ value: line, font, color, y });
      }
      line = "";
    };
    for (const word of value.split(/\s+/)) {
      if (ctx!.measureText(`${line} ${word}`).width > width - 128) next();
      if (ctx!.measureText(word).width > width - 128) {
        for (const point of word) {
          if (ctx!.measureText(line + point).width > width - 128) next();
          line += point;
        }
      } else line = line ? `${line} ${word}` : word;
    }
    next();
    y += 28;
  }
  paragraph(`Bullshit  /  ${data.example ? "SAMPLE" : "FACT CHECK"}  /  ${data.date}`, 29, 750, "#214fe4");
  paragraph(`Claim: ${data.claim}`, 43, 760, "#151927");
  paragraph(data.verdict, 40, 800, "#214fe4");
  if (data.evidence) paragraph(data.evidence, 35, 540, "#151927");
  if (data.publishers.length) paragraph(`Sources reviewed: ${data.publishers.join(" · ")}`, 26, 550, "#49536b");
  paragraph("Check the original links in the accompanying report.", 24, 550, "#49536b");
  if (y > 2300) return null;
  canvas.width = width;
  canvas.height = y + 34;
  ctx.fillStyle = "#fbfbfb";
  ctx.fillRect(0, 0, width, canvas.height);
  ctx.fillStyle = "#214fe4";
  ctx.fillRect(0, 0, width, 12);
  for (const row of rows) {
    ctx.font = row.font;
    ctx.fillStyle = row.color;
    ctx.fillText(row.value, 64, row.y);
  }
  return canvas.toDataURL("image/png");
}

export function CorrectionCard(props: CardContent) {
  const [preview, setPreview] = useState<string | null>();
  return (
    <div className="card-export">
      {preview === undefined && (
        <button
          type="button"
          className="share-button"
          onClick={() => {
            try {
              setPreview(props.claim.length > 1200 || props.evidence.length > 1200 ? null : renderCard(props));
            } catch {
              setPreview(null);
            }
          }}
        >
          <ImageDown size={16} />
          Preview image card
        </button>
      )}
      {preview === null && (
        <p className="share-note">This finding can’t fit an image here. Copy the complete text above.</p>
      )}
      {preview && (
        <>
          <img src={preview} alt="Finding card with claim, conclusion, date and source domains" />
          <a download="bullshit-finding.png" href={preview}>
            Download card · PNG
          </a>
          <p className="share-note">
            Include the text report for clickable sources. The image never includes the original attachment.
          </p>
        </>
      )}
    </div>
  );
}
