// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { examples } from "./examples";
import { headline, passages, unchecked } from "./findings";
import type { ClaimVerdict, VerificationReport } from "./types";

const sample = examples[0];
const base = sample.claims[0];
const unknown: ClaimVerdict = {
  ...base,
  tier: "UNVERIFIED",
  outcome: "no_sources",
  citations: [],
  sources: [],
};
const button = (name: string) => screen.getByRole("button", { name });
const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "What do you want to check?" });
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const post = vi.fn<(url: string, options: RequestInit) => Promise<Response>>();

beforeEach(() => {
  post.mockReset();
  vi.stubGlobal("fetch", (url: string, options: RequestInit) =>
    url.endsWith("/api/health") ? Promise.resolve(Response.json({ claim_limit: 8 })) : post(url, options),
  );
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("scrollTo", vi.fn());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(vi.fn());
  URL.createObjectURL = vi.fn(() => "blob:local");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function submit(result: VerificationReport) {
  post.mockResolvedValueOnce(Response.json(result));
  render(<App />);
  type("A statement.");
  fireEvent.click(button("Check facts"));
  await screen.findByRole("button", { name: "New check" });
}

describe("the checker", () => {
  it("uses the chosen date and mode, then compares only unchanged wording on a fresh check", async () => {
    const settings = { mode: "deep", reference_date: "2020-03-01" };
    post
      .mockResolvedValueOnce(Response.json({ ...sample, ...settings }))
      .mockResolvedValueOnce(
        Response.json({ ...sample, mode: "deep", claims: [{ ...base, text: "A different claim." }] }),
      );
    render(<App />);
    type(sample.extracted_text);
    fireEvent.click(screen.getByText("Standard check"));
    fireEvent.click(screen.getByLabelText("Deep"));
    fireEvent.change(screen.getByLabelText("Evidence cutoff"), { target: { value: settings.reference_date } });
    fireEvent.click(button("Check facts"));
    fireEvent.click(await screen.findByText(/Recheck text against/));
    expect(await screen.findByText(/no unique wording match/)).toBeTruthy();
    expect(post.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([
      { text: sample.extracted_text, ...settings },
      { text: sample.extracted_text, mode: "deep", reference_date: null },
    ]);
  });

  it.each([
    [{ reviewer: false }, "No second-model review is set up on this deployment."],
    [{ reviewer: true }, "A second AI model also reviews the claim and sources."],
    [undefined, "An additional AI provider may review the claim and sources if configured."],
  ])("describes Investigative as this deployment runs it: %j", async (configured_providers, hint) => {
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ claim_limit: 8, configured_providers })));
    render(<App />);
    fireEvent.click(screen.getByText("Standard check"));
    expect(screen.getByText(/a second pass if the first finds too little/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Investigative"));
    expect(await screen.findByText(new RegExp(hint.replace(/\./g, "\\.")))).toBeTruthy();
  });

  it("sends the chosen settings with an image and rejects a server silently ignoring them", async () => {
    post.mockResolvedValueOnce(Response.json(sample));
    render(<App />);
    const image = new File(["png"], "private.png", { type: "image/png" });
    fireEvent.paste(window, { clipboardData: { files: [image] } });
    fireEvent.click(screen.getByText("Standard check"));
    fireEvent.click(screen.getByLabelText("Investigative"));
    fireEvent.change(screen.getByLabelText("Evidence cutoff"), { target: { value: "2020-02-29" } });
    fireEvent.click(button("Check facts"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/withheld/);
    const body = post.mock.calls[0][1].body as FormData;
    expect(body.get("file")).toBe(image);
    expect(body.get("mode")).toBe("investigative");
    expect(body.get("reference_date")).toBe("2020-02-29");
  });

  it("requires fresh consent after an edit and contributes only the approved statement", async () => {
    await submit(sample);
    fireEvent.click(screen.getByText("Contribute a public claim"));
    const consent = screen.getByLabelText(/I confirm this text is public/);
    fireEvent.click(consent);
    const text = "This public statement is for review.";
    fireEvent.change(screen.getByLabelText("Exact text sent for review"), { target: { value: text } });
    expect((button("Submit for review") as HTMLButtonElement).disabled).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    post.mockResolvedValueOnce(Response.json({ received: true }));
    fireEvent.click(consent);
    fireEvent.click(button("Submit for review"));
    await screen.findByText(/Nothing has been published/);
    expect(post.mock.calls[1][0]).toMatch(/api\/contributions$/);
    expect(JSON.parse(String(post.mock.calls[1][1].body))).toEqual({ text, consent: true });
  });

  it("never sends the private draft to the library", async () => {
    post.mockResolvedValueOnce(Response.json({ claims: [] })).mockResolvedValueOnce(Response.json({ claims: [] }));
    render(<App />);
    type("Private statement");
    fireEvent.click(screen.getByText("Library"));
    await screen.findByText(/No claims have been published/);
    fireEvent.change(screen.getByLabelText("Search public topics"), { target: { value: "public topic" } });
    fireEvent.click(button("Search"));
    await screen.findByText("No matching reviewed claims.");
    expect(post.mock.calls.map(([url]) => url)).toEqual(["/api/claims", "/api/claims?q=public%20topic"]);
    fireEvent.click(screen.getByText("Back to checker"));
    expect(field().value).toBe("Private statement");
  });

  it("opens a mobile handoff once as an unsent draft and removes its token", async () => {
    const token = "c42e7199-5ec8-4530-8660-2bee00af14fd";
    history.replaceState(null, "", `/?incoming=${token}`);
    post.mockResolvedValueOnce(
      new Response("text=Shared+text", {
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      }),
    );
    render(<App />);
    await screen.findByDisplayValue("Shared text");
    expect(location.search).toBe("");
    expect(post.mock.calls.map(([url]) => url)).toEqual([`/shared-draft/${token}`]);
  });

  it("lets a user explore a labeled example without submitting anything", () => {
    render(<App />);
    fireEvent.click(button(sample.extracted_text));
    expect(screen.getByText(/not a live check/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Source 1:/ }).getAttribute("href")).toBe(base.sources[0].url);
    fireEvent.click(button("Edit text"));
    expect(field().value).toBe(sample.extracted_text);
    expect(document.activeElement).toBe(field());
    expect(screen.queryByText("False")).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it("rejects invalid entries before sending them", () => {
    render(<App />);
    fireEvent.click(button("Check facts"));
    expect(screen.getByRole("alert").textContent).toMatch(/enter a claim/i);
    type("x".repeat(15001));
    fireEvent.click(button("Check facts"));
    expect(screen.getByRole("alert").textContent).toMatch(/shorten/i);
    expect(post).not.toHaveBeenCalled();
  });

  it("keeps the previous report separate from the draft and survives a failed recheck", async () => {
    await submit(sample);
    fireEvent.click(button("Edit text"));
    type("Second claim");
    expect(screen.queryByRole("article")).toBeNull();
    post.mockResolvedValueOnce(Response.json({ detail: "raw provider error" }, { status: 502 }));
    fireEvent.keyDown(field(), { key: "Enter", metaKey: true });
    expect((await screen.findByRole("alert")).textContent).not.toMatch(/raw provider/);
    expect(field().value).toBe("Second claim");
    fireEvent.click(button("View previous check"));
    expect(screen.getByRole("heading", { name: base.text })).toBeTruthy();
    fireEvent.click(button("New check"));
    expect(field().value).toBe("");
    expect(screen.queryByText("View previous check")).toBeNull();
  });

  it("ignores a late response after Stop waiting even when the transport ignores abort", async () => {
    let resolve!: (response: Response) => void;
    post.mockReturnValueOnce(
      new Promise(done => {
        resolve = done;
      }),
    );
    render(<App />);
    type("Slow check");
    fireEvent.keyDown(field(), { key: "Enter", ctrlKey: true });
    fireEvent.click(button("Stop waiting"));
    expect(post.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(field().value).toBe("Slow check");
    type("A newer draft");
    await act(async () => resolve(Response.json(sample)));
    expect(field().value).toBe("A newer draft");
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("replaces a result with a pasted image, rejects invalid replacement, and edits the transcription", async () => {
    await submit(sample);
    const paste = (file: File) => fireEvent.paste(window, { clipboardData: { files: [file] } });
    const png = new File(["png"], "post.png", { type: "image/png" });
    paste(png);
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.getByText("post.png")).toBeTruthy();
    paste(new File(["gif"], "post.gif", { type: "image/gif" }));
    expect(screen.getByRole("alert").textContent).toContain("No image is attached");
    expect(screen.queryByText("post.png")).toBeNull();
    paste(png);
    post.mockResolvedValueOnce(Response.json({ ...sample, input_type: "screenshot" }));
    fireEvent.click(button("Check facts"));
    fireEvent.click(await screen.findByRole("button", { name: "Edit transcription" }));
    expect(post.mock.calls[1][0]).toMatch(/verify\/image$/);
    expect(field().value).toBe(sample.extracted_text);
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });

  it("does not show scores for an abstention or empty result", async () => {
    await submit({ ...sample, claims: [unknown] });
    expect(screen.getByText("Not enough evidence")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\/100|truth score/i);
    fireEvent.click(button("New check"));
    type("Opinion");
    post.mockResolvedValueOnce(Response.json({ ...sample, claims: [] }));
    fireEvent.click(button("Check facts"));
    expect(await screen.findByText(/didn’t find a factual claim/)).toBeTruthy();
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("names the statements that were not checked beside the findings", async () => {
    const skipped = "It is still powered by its solar panels.";
    const supported = { ...base, tier: "VERIFIED" } as const;
    const claims = [supported, { ...supported, claim_id: "claim_2" }];
    await submit({ ...sample, claims, unchecked_statements: [skipped] });
    expect(screen.getByText(unchecked([skipped]))).toBeTruthy();
    expect(screen.getByText(`“${skipped}”`)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("the 2 claims we checked");
  });

  it("offers retry after a provider outage while retaining the completed claims", async () => {
    await submit({ ...sample, claims: [base, { ...unknown, claim_id: "second", outcome: "search_unavailable" }] });
    expect(screen.getAllByRole("article")).toHaveLength(2);
    post.mockResolvedValueOnce(Response.json(sample));
    fireEvent.click(button("Retry submission"));
    await screen.findByRole("button", { name: "New check" });
    expect(post.mock.calls[1][1].body).toBe(post.mock.calls[0][1].body);
    expect(screen.queryByText("Retry submission")).toBeNull();
  });

  it("places a retrieved citation beside the exact supported sentence", async () => {
    await submit({
      ...sample,
      claims: [
        {
          ...base,
          reasoning: "First fact. Second fact.",
          citation_passages: ["First fact."],
        },
      ],
    });
    expect(document.activeElement?.tagName).toBe("H1");
    expect(document.querySelector(".reason")?.textContent).toBe("First fact. [1] Second fact.");
  });

  it("keeps feedback opt-in and sends only fixed labels", async () => {
    await submit(sample);
    // jsdom doesn't implement native dialog opening.
    document.querySelectorAll("dialog").forEach(dialog => {
      dialog.showModal = () => {
        dialog.open = true;
      };
    });
    fireEvent.click(button("Give feedback"));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "irrelevant" } });
    expect(post).toHaveBeenCalledTimes(1);
    post.mockResolvedValueOnce(Response.json({ received: true }));
    fireEvent.click(button("Send feedback"));
    expect(await screen.findByText(/Feedback received/)).toBeTruthy();
    expect(post.mock.calls[1][0]).toMatch(/api\/feedback$/);
    expect(JSON.parse(String(post.mock.calls[1][1].body))).toEqual({
      tier: "FALSE",
      outcome: "assessed",
      issue: "irrelevant",
      source_stance: "refutes",
    });
  });
});

it("distinguishes unresolved, false, and mixed without using the aggregate score", () => {
  const supported = { ...base, tier: "VERIFIED" } as const;
  expect(headline([supported, unknown, unknown, unknown])).toContain("3 of 4 claims remain unresolved");
  expect(headline([supported, base, unknown])).toContain("1 of 3 claims is false");
  expect(headline([supported, { ...base, tier: "MIXED" }])).toMatch(/mixed/);
  expect(headline([supported, supported])).toContain("all 2 claims");
  // With a statement left unchecked, the headline cannot speak for the whole text.
  expect(headline([supported, supported], 1)).toBe("The evidence supports the 2 claims we checked.");
  expect(unchecked(["a", "b"])).toMatch(/2 statements .* can’t be “Verified”/);
});

it("never guesses a highlight for ambiguous, missing, or overlapping quotes", () => {
  const quoted = (original_quote: string) => ({ ...base, original_quote });
  expect(passages("abc abc", [quoted("abc")])).toEqual([]);
  expect(passages("abc", [quoted("ab"), quoted("bc"), quoted("missing")])).toEqual([]);
  expect(passages("a b", [quoted("b"), quoted("a")]).map(r => r.index)).toEqual([1, 0]);
});
