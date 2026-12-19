import { type AppEnv, resolveConfig } from "../../_lib/config";
import { errorResponse, jsonResponse } from "../../_lib/http";
import { extractFromImage } from "../../_lib/ingestion";
import { rejectIfLimited } from "../../_lib/rateLimit";
import { VerificationOptionsSchema } from "../../_lib/schemas";
import { telemetrySink } from "../../_lib/telemetry";
import { runVerificationPipeline } from "../../_lib/workflow";

const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB

export const onRequestPost: PagesFunction<AppEnv> = async ({ request, env }) => {
  const limited = await rejectIfLimited(env, request);
  if (limited) return limited;
  try {
    const formData = await request.formData().catch(() => null);
    const fileEntry = formData?.get("file");

    if (!fileEntry || typeof fileEntry === "string") {
      return jsonResponse({ detail: "Choose a screenshot to check." }, 400);
    }

    const options = VerificationOptionsSchema.safeParse({
      mode: formData?.get("mode") ?? undefined,
      reference_date: formData?.get("reference_date") ?? null,
    });
    if (!options.success) {
      return jsonResponse(
        { detail: "Use standard, deep or investigative mode and a valid non-future date (YYYY-MM-DD)." },
        400,
      );
    }

    const mime = (fileEntry.type || "").toLowerCase();
    if (!ALLOWED_IMAGE_TYPES.has(mime)) {
      return jsonResponse({ detail: "Choose a PNG, JPEG, or WebP image." }, 400);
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
    const { report } = await runVerificationPipeline(
      extracted,
      config,
      { telemetry: telemetrySink(env) },
      options.data,
    );
    return jsonResponse(report, 200);
  } catch (err) {
    return errorResponse(err);
  }
};
