import { resolveConfig, type AppEnv } from "../../_lib/config";
import { errorResponse, jsonResponse } from "../../_lib/http";
import { extractFromImage } from "../../_lib/ingestion";
import { runVerificationPipeline } from "../../_lib/workflow";

const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB

export const onRequestPost: PagesFunction<AppEnv> = async ({ request, env }) => {
  try {
    const formData = await request.formData();
    const fileEntry = formData.get("file");

    if (!fileEntry || typeof fileEntry === "string") {
      return jsonResponse({ detail: "Missing multipart file field 'file'." }, 400);
    }

    const mime = (fileEntry.type || "").toLowerCase();
    if (!ALLOWED_IMAGE_TYPES.has(mime)) {
      return jsonResponse(
        { detail: `Unsupported image type '${mime}'. Allowed: PNG, JPEG, WebP.` },
        400
      );
    }

    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    if (bytes.byteLength === 0) {
      return jsonResponse({ detail: "Uploaded image file is empty." }, 400);
    }
    if (bytes.byteLength > MAX_IMAGE_BYTES) {
      return jsonResponse({ detail: "Image exceeds maximum allowed size of 10 MB." }, 400);
    }

    const config = resolveConfig(env);
    const extracted = await extractFromImage(bytes, mime, config);
    const { report } = await runVerificationPipeline(extracted, config);
    return jsonResponse(report, 200);
  } catch (err) {
    return errorResponse(err);
  }
};
