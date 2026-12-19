import { getClaim, type LibraryEnv, type PublicClaim } from "../_lib/library";

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function list(title: string, items: string[]) {
  return items.length ? `<h3>${title}</h3><ul>${items.map(item => `<li>${item}</li>`).join("")}</ul>` : "";
}

function link(url: string, title: string) {
  return `<a href="${escapeHtml(url)}" rel="noreferrer">${escapeHtml(title)}</a>`;
}

function entry(record: PublicClaim["history"][number]) {
  const sources = record.sources.map(s => {
    const dependencies = s.related_urls.map(url => link(url, new URL(url).hostname)).join(", ");
    return `${link(s.url, s.title)} — ${escapeHtml(s.stance)}${s.published_date ? `, ${s.published_date}` : ""}
      ${s.origin_group ? ` · Source group: ${escapeHtml(s.origin_group)}` : ""}
      ${s.attribution ? ` · ${escapeHtml(s.attribution)}` : ""}${dependencies ? ` · Linked sources: ${dependencies}` : ""}`;
  });
  return `<article>
    <h2>Version ${record.version}: ${escapeHtml(record.tier.replaceAll("_", " "))}</h2>
    <p>As of <time>${escapeHtml(record.as_of_date)}</time> · Review due <time>${escapeHtml(record.expires_on)}</time></p>
    <p>${escapeHtml(record.reasoning)}</p>
    ${list("Sources", sources) || "<p>No qualifying sources.</p>"}
    ${list(
      "Reported origins",
      record.origins.map(o => `${link(o.url, o.title)} · observed ${o.observed_on}`),
    )}
  </article>`;
}

function documentFor(claim: PublicClaim, origin: string) {
  const canonical = `${origin}/claims/${claim.id}`;
  const { scope } = claim;
  const description = `${claim.expired ? "Historical review" : "Fact check"} as of ${claim.as_of_date}: ${claim.text}`;
  return `<!doctype html><html lang="en"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(claim.text)} · Bullshit fact check</title>
    <meta name="description" content="${escapeHtml(description)}">
    <link rel="canonical" href="${escapeHtml(canonical)}">
    ${claim.expired ? '<meta name="robots" content="noindex">' : ""}
    <style>
      body{font:1.1rem/1.6 system-ui,sans-serif;color:#182135;background:#fafafa;margin:auto;
        padding:2rem 5%;max-width:44rem;overflow-wrap:anywhere}
      h1,h2,h3{line-height:1.25}a{color:#134ab0}a:focus-visible{outline:3px solid #974600}
      article,section{border-top:1px solid #adb5c5;margin-top:1.5rem}li{margin:.5rem 0}
    </style></head><body>
    <header><a href="/">Bullshit · Check another claim</a></header>
    <main><h1>${escapeHtml(claim.text)}</h1>
    ${claim.expired ? "<p><strong>Review overdue. This historical verdict is not current.</strong></p>" : ""}
    <p>Scope: ${escapeHtml(scope.geography)} · ${scope.from ?? "Open start"} to ${scope.to ?? "open end"}
    ${scope.entities.length ? ` · ${escapeHtml(scope.entities.join(", "))}` : ""}</p>
    <section aria-label="Verdict and evidence history">${claim.history.map(entry).join("")}</section>
    <section aria-label="Claim connections">
      ${list("Other wording", claim.variants.map(escape))}
      ${list(
        "Reviewed connections",
        claim.relations.map(r => `${escapeHtml(r.kind.replaceAll("_", " "))}: ${link(`/claims/${r.id}`, r.text)}`),
      )}
      ${list(
        "Similar claims (automated suggestions, not evidence)",
        claim.similar.map(r => link(`/claims/${r.id}`, r.text)),
      )}
    </section></main></body></html>`;
}

export const onRequestGet: PagesFunction<LibraryEnv, "id"> = async ({ request, env, params }) => {
  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  };
  try {
    const claim = await getClaim(env, String(params.id));
    if (!claim) return new Response("<h1>Claim not found</h1><a href='/'>Check a claim</a>", { status: 404, headers });
    return new Response(documentFor(claim, new URL(request.url).origin), { headers });
  } catch {
    return new Response("<h1>Claim library temporarily unavailable</h1>", { status: 503, headers });
  }
};
