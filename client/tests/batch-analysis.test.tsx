import { createHash } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  BatchAnalysisPanel,
  SNAPSHOTTER_DOWNLOAD_PATH,
  SNAPSHOTTER_GUI_DOWNLOAD_URL,
} from "../src/components/analyzer/BatchAnalysisPanel";
import { AuthGate } from "../src/components/auth/AuthGate";
import {
  AUTH_ACCOUNT_CHANGED_KEY,
  useAuthenticatedAccountId,
} from "../src/components/auth/authenticated-account";
import { EXPECTED_BATCH_ACCOUNT_HEADER } from "../src/lib/api-client";
import { BATCH_SESSION_TTL_MS } from "../src/lib/batch-session";
import { seedCsrfCookie } from "./auth-fixture";
import { i18n } from "../src/i18n";
import { installUploadXhrUsingFetchFixtures, UploadXhr } from "./xhr-fixture";
import * as saveTransport from "../src/lib/save-upload-transport";

function hash(contents: string): string {
  return createHash("sha256").update(contents).digest("hex");
}

function preflightResponse(init?: RequestInit, knownHashes: string[] = [], status = "missing") {
  const { hashes, verifyResults } = JSON.parse(String(init?.body)) as {
    hashes: string[];
    verifyResults?: boolean;
  };
  expect(verifyResults).toBe(true);
  return Response.json({
    results: hashes.map((hash) => ({ hash, status: knownHashes.includes(hash) ? "readable" : status })),
  });
}

function save(name: string, contents: string): File {
  const file = new File([contents], name);
  Object.defineProperty(file, "arrayBuffer", {
    configurable: true,
    value: async () => Uint8Array.from(Buffer.from(contents)).buffer,
  });
  return file;
}

function folderSave(name: string, contents: string): File {
  const file = save(name, contents);
  Object.defineProperty(file, "webkitRelativePath", {
    configurable: true,
    value: `snapshots/${name}`,
  });
  return file;
}

function AccountBatch() {
  const accountId = useAuthenticatedAccountId();
  return <BatchAnalysisPanel key={accountId} accountId={accountId ?? undefined} />;
}

async function waitFor(check: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return;
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
  throw new Error("Timed out waiting for batch UI");
}

describe("BatchAnalysisPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    sessionStorage.clear();
    localStorage.removeItem(AUTH_ACCOUNT_CHANGED_KEY);
    await i18n.changeLanguage("en");
    seedCsrfCookie();
    installUploadXhrUsingFetchFixtures();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    await i18n.changeLanguage("en");
  });

  const input = () =>
    container.querySelector<HTMLInputElement>(
      'input[type="file"][multiple]',
    )!;
  const folderInput = () =>
    container.querySelector<HTMLInputElement>(
      'input[aria-label="Select a campaign snapshot folder"]',
    )!;
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (element) => element.textContent?.trim() === label,
    )!;
  const choose = async (files: File[]) => {
    Object.defineProperty(input(), "files", {
      configurable: true,
      value: files,
    });
    await act(async () =>
      input().dispatchEvent(new Event("change", { bubbles: true })),
    );
  };
  const select = async (files: File[]) => {
    await choose(files);
    await waitFor(
      () =>
        container
          .querySelector(".batch-analysis-panel")
          ?.getAttribute("data-phase") === "review",
    );
  };

  const checkpointKey = "hoi4:batch:v1:account-a";
  const seedCheckpoint = (contents: string[], expiresAt = Date.now() + BATCH_SESSION_TTL_MS / 2) => {
    sessionStorage.setItem(checkpointKey, JSON.stringify({
      expiresAt,
      items: contents.map((value) => ({ hash: hash(value), name: `${value}.hoi4`, confirmed: false })),
    }));
  };
  const checkpoint = () => sessionStorage.getItem(checkpointKey);
  const row = (name: string) => [...container.querySelectorAll("tbody tr")]
    .find((element) => element.querySelector("strong")?.textContent === name);
  const renderAccountA = () => act(async () =>
    root.render(<BatchAnalysisPanel accountId="account-a" />),
  );
  const reload = async () => {
    await act(async () => root.render(null));
    await renderAccountA();
  };

  test("reload reconciles acknowledged and uncertain saves with the server and resumes only the remaining file", async () => {
    const saved = new Set<string>();
    const attempted: string[] = [];
    let release!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/analyze/batch/preflight") {
        return preflightResponse(init, [...saved]);
      }
      if (!(init?.body instanceof FormData)) throw new Error("Missing upload form");
      const file = init.body.get("file") as File;
      attempted.push(file.name);
      const digest = hash(file.name);
      saved.add(digest);
      if (file.name === "lost-response.hoi4") return new Promise<Response>((resolve) => { release = resolve; });
      return Response.json({ hash: digest, gameDate: "1936.1.1", campaignId: null });
    }));

    await renderAccountA();
    const names = ["done.hoi4", "lost-response.hoi4", "remaining.hoi4", "absent.hoi4"];
    await select(names.map((name) => save(name, name)));
    await act(async () => button("Analyze 4 new saves").click());
    await waitFor(() => attempted.length === 2);
    expect(JSON.parse(checkpoint()!).items).toEqual(names.map((name, index) => ({
      hash: hash(name), name, confirmed: index === 0,
    })));

    await reload();
    expect(UploadXhr.requests[1].aborted).toBe(true);
    expect(row("lost-response.hoi4")?.textContent).toContain("Reselect file to continue");
    expect(row("done.hoi4")?.textContent).toContain("Reselect file to continue");
    expect(row("remaining.hoi4")?.textContent).toContain("Reselect file to continue");
    expect(container.textContent).toContain("Files still needed: 4");
    expect(attempted).toEqual(names.slice(0, 2));
    expect(button("Resume selected saves (1)")).toBeUndefined();
    await act(async () => release(Response.json({ hash: hash(names[1]), gameDate: "1936.1.1", campaignId: null })));

    await select(names.slice(0, 3).map((name) => save(name, name)));
    expect(row("lost-response.hoi4")?.textContent).toContain("Already analyzed");
    expect(row("done.hoi4")?.textContent).toContain("Already analyzed");
    expect(attempted).toHaveLength(2);
    await act(async () => button("Resume selected saves (1)").click());
    await waitFor(() => container.textContent?.includes("Selected saves processed") === true);
    await waitFor(() => row("remaining.hoi4")?.textContent?.includes("Completed") === true);
    expect(attempted).toEqual(names.slice(0, 3));
    expect(checkpoint()).toContain(hash(names[3]));

    await select([save(names[3], names[3])]);
    await act(async () => button("Resume selected saves (1)").click());
    await waitFor(() => checkpoint() === null);
    expect(row("absent.hoi4")?.textContent).toContain("Completed");
    expect(attempted).toEqual(names);
    expect(checkpoint()).toBeNull();
  });

  test("requires matching content and deduplicates repeated selection of a renamed file", async () => {
    const uploaded: string[] = [];
    const digest = hash("private original bytes");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/analyze/batch/preflight") return preflightResponse(init, uploaded.length ? [digest] : []);
      if (!(init?.body instanceof FormData)) throw new Error("Missing upload form");
      const file = init.body.get("file") as File;
      uploaded.push(file.name);
      return Response.json({ hash: digest, gameDate: "1936.1.1", campaignId: null });
    }));
    await renderAccountA();
    await select([save("original.hoi4", "private original bytes")]);
    expect(checkpoint()).not.toContain("private original bytes");
    await reload();
    await select([save("original.hoi4", "changed bytes")]);
    expect(container.textContent).toContain("Files that could not be matched by content: 1");
    expect(row("original.hoi4")?.textContent).toContain("Reselect file to continue");
    expect(button("Resume selected saves (1)")).toBeUndefined();

    const renamed = save("renamed.hoi4", "private original bytes");
    await select([renamed]);
    await select([renamed, renamed]);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(uploaded).toEqual([]);
    await act(async () => button("Resume selected saves (1)").click());
    await waitFor(() => checkpoint() === null);
    expect(row("renamed.hoi4")?.textContent).toContain("Completed");
    expect(uploaded).toEqual(["renamed.hoi4"]);
  });

  test.each(["invalid", "uncertain", "legacy"])("initial selection preserves the checkpoint for %s evidence", async (status) => {
    const digest = hash("existing save");
    const request = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("/api/analyze/batch/preflight");
      const response = preflightResponse(init, [], status);
      return status === "legacy" ? Response.json({ knownHashes: [digest] }) : response;
    });
    vi.stubGlobal("fetch", request);
    await renderAccountA();
    await select([save("existing.hoi4", "existing save")]);

    expect(row("existing.hoi4")?.textContent).not.toContain("Already analyzed");
    expect(JSON.parse(checkpoint()!).items).toEqual([{ hash: digest, name: "existing.hoi4", confirmed: false }]);
    if (status === "invalid") {
      expect(row("existing.hoi4")?.textContent).toContain("The saved result is invalid");
      expect(button("Analyze 1 new save")).toBeDefined();
    } else {
      expect(button("Try again")).toBeDefined();
      expect(button("Analyze 1 new save")).toBeUndefined();
    }
    expect(request).toHaveBeenCalledOnce();
    expect(UploadXhr.requests).toHaveLength(0);
  });

  test.each(["missing", "invalid", "uncertain"])("final verification keeps a previously verified result that is now %s in the checkpoint", async (status) => {
    const a = hash("first");
    const b = hash("second");
    seedCheckpoint(["first", "second"]);
    const checks: string[][] = [];
    let release!: (response: Response) => void;
    let firstStatus = "readable";
    let secondSaved = false;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/analyze/batch/preflight") {
        checks.push((JSON.parse(String(init?.body)) as { hashes: string[] }).hashes);
        const readable = [firstStatus === "readable" ? a : null, secondSaved ? b : null]
          .filter((digest): digest is string => digest !== null);
        return preflightResponse(init, readable, firstStatus === "readable" ? "missing" : firstStatus);
      }
      return new Promise<Response>((resolve) => { release = resolve; });
    }));
    await renderAccountA();
    await select([save("first.hoi4", "first"), save("second.hoi4", "second")]);
    expect(row("first.hoi4")?.textContent).toContain("Already analyzed");
    await act(async () => button("Resume selected saves (1)").click());
    await waitFor(() => typeof release === "function");
    firstStatus = status;
    secondSaved = true;
    await act(async () => release(Response.json({ hash: b, gameDate: "1936.1.1", campaignId: null })));
    await waitFor(() => checks.length === 3 && container.querySelector('[data-phase="review"]') !== null);

    expect(checks).toEqual([[a, b], [b], [a, b]]);
    expect(UploadXhr.requests).toHaveLength(1);
    expect(container.textContent).not.toContain("Batch complete");
    expect(JSON.parse(checkpoint()!).items).toEqual([
      { hash: a, name: "first.hoi4", confirmed: status === "uncertain" },
      { hash: b, name: "second.hoi4", confirmed: true },
    ]);
    if (status === "uncertain") {
      expect(button("Resume selected saves (1)")).toBeUndefined();
      // Both results are readable again. An explicit check can close without uploading.
      firstStatus = "readable";
      await act(async () => button("Try again").click());
      await waitFor(() => checks.length === 4 && container.querySelector('[data-phase="review"]') !== null);
      expect(checks[3]).toEqual([a, b]);
      expect(checkpoint()).toBeNull();
    } else {
      expect(row("first.hoi4")?.textContent).toContain("Queued");
      expect(row("first.hoi4")?.textContent).toContain(status === "missing"
        ? "Saved analysis unavailable" : "The saved result is invalid");
      expect(button("Resume selected saves (1)")).toBeDefined();
    }
    expect(UploadXhr.requests).toHaveLength(1);
  });

  test("a late final response cannot remove a replacement checkpoint", async () => {
    seedCheckpoint(["old"]);
    let finalSignal: AbortSignal | null | undefined;
    let finish!: (value: unknown) => void;
    let uploaded = false;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/analyze/batch/preflight") {
        if (!uploaded) return preflightResponse(init);
        finalSignal = init?.signal;
        const response = Response.json({});
        response.json = () => new Promise((resolve) => { finish = resolve; });
        return response;
      }
      uploaded = true;
      return Response.json({ hash: hash("old"), gameDate: "1936.1.1", campaignId: null });
    }));
    await renderAccountA();
    await select([save("old.hoi4", "old")]);
    await act(async () => button("Resume selected saves (1)").click());
    await waitFor(() => typeof finish === "function");
    expect(checkpoint()).toContain(hash("old"));

    seedCheckpoint(["replacement"]);
    const replacement = checkpoint();
    await reload();
    expect(finalSignal?.aborted).toBe(true);
    await act(async () => finish({ results: [{ hash: hash("old"), status: "readable" }] }));
    expect(row("replacement.hoi4")?.textContent).toContain("Reselect file to continue");
    expect(checkpoint()).toBe(replacement);
  });

  test.each(["offline", "uncertain", "malformed"] as const)("a %s recovery check blocks upload until explicit revalidation", async (failure) => {
    let preflight: "ok" | "offline" | "uncertain" | "malformed" | "confirmed" = "ok";
    const upload = vi.fn(() => { throw new Error("Lost upload response"); });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== "/api/analyze/batch/preflight") return upload();
      if (preflight === "offline") throw new Error("Private network error");
      if (preflight === "malformed") return Response.json({ results: [] });
      return preflightResponse(init, preflight === "confirmed" ? [hash("uncertain")] : [], preflight === "uncertain" ? "uncertain" : "missing");
    }));
    await renderAccountA();
    await select([save("uncertain.hoi4", "uncertain")]);
    await act(async () => button("Analyze 1 new save").click());
    await waitFor(() => row("uncertain.hoi4")?.textContent?.includes("Failed") === true);
    expect(upload).toHaveBeenCalledOnce();

    await reload();
    await select([save("uncertain.hoi4", "uncertain")]);
    const original = checkpoint();
    preflight = failure;
    await act(async () => button("Resume selected saves (1)").click());
    await waitFor(() => button("Try again") !== undefined);
    expect(row("uncertain.hoi4")?.textContent).not.toContain("Already analyzed");
    expect(checkpoint()).toBe(original);
    if (failure === "uncertain") expect(container.textContent).toContain("Could not verify a saved result");
    expect(upload).toHaveBeenCalledOnce();
    preflight = "confirmed";
    await act(async () => button("Try again").click());
    await waitFor(() => row("uncertain.hoi4")?.textContent?.includes("Already analyzed") === true);
    expect(upload).toHaveBeenCalledOnce();
    expect(checkpoint()).toBeNull();
  });

  test("saved progress alone cannot confirm a snapshot the server no longer has", async () => {
    sessionStorage.setItem(checkpointKey, JSON.stringify({
      expiresAt: Date.now() + BATCH_SESSION_TTL_MS / 2,
      items: [{ hash: hash("old"), name: "old.hoi4", confirmed: true }],
    }));
    const preflight = vi.fn(async (_url: string, init?: RequestInit) => preflightResponse(init));
    vi.stubGlobal("fetch", preflight);
    await renderAccountA();
    await waitFor(() => container.textContent?.includes("Files still needed: 1") === true);
    expect(row("old.hoi4")?.textContent).toContain("Reselect file to continue");
    expect(row("old.hoi4")?.textContent).not.toContain("Already analyzed");
    expect(preflight).not.toHaveBeenCalled();
    await select([save("old.hoi4", "old")]);
    expect(JSON.parse(checkpoint()!).items[0].confirmed).toBe(false);
    expect(preflight).toHaveBeenCalledOnce();
  });

  test("a substituted stored hash cannot confirm the filename or silently remove the checkpoint", async () => {
    const substituted = hash("other save");
    sessionStorage.setItem(checkpointKey, JSON.stringify({
      expiresAt: Date.now() + BATCH_SESSION_TTL_MS / 2,
      items: [{ hash: substituted, name: "original.hoi4", confirmed: true }],
    }));
    const preflight = vi.fn(async (_url: string, init?: RequestInit) => preflightResponse(init, [substituted]));
    vi.stubGlobal("fetch", preflight);
    await renderAccountA();
    expect(preflight).not.toHaveBeenCalled();
    expect(checkpoint()).not.toBeNull();
    await select([save("original.hoi4", "original save")]);
    expect(preflight).not.toHaveBeenCalled();
    expect(row("original.hoi4")?.textContent).toContain("Reselect file to continue");
    expect(checkpoint()).not.toBeNull();

    await select([save("actual-name.hoi4", "other save")]);
    expect(row("original.hoi4")).toBeUndefined();
    expect(row("actual-name.hoi4")?.textContent).toContain("Already analyzed");
    expect(preflight).toHaveBeenCalledOnce();
    expect(checkpoint()).toBeNull();
    expect(UploadXhr.requests).toHaveLength(0);
  });

  test("a confirmed invalid artifact is offered for repair only after an explicit upload action", async () => {
    seedCheckpoint(["invalid"]);
    let repaired = false;
    const request = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/analyze/batch/preflight") return preflightResponse(init, repaired ? [hash("invalid")] : [], "invalid");
      repaired = true;
      return Response.json({ hash: hash("invalid"), gameDate: "1936.1.1", campaignId: null });
    });
    vi.stubGlobal("fetch", request);
    await renderAccountA();
    await select([save("invalid.hoi4", "invalid")]);
    expect(row("invalid.hoi4")?.textContent).toContain("The saved result is invalid");
    expect(checkpoint()).not.toBeNull();
    expect(UploadXhr.requests).toHaveLength(0);
    await act(async () => button("Resume selected saves (1)").click());
    await waitFor(() => checkpoint() === null);
    expect(row("invalid.hoi4")?.textContent).toContain("Completed");
    expect(UploadXhr.requests).toHaveLength(1);
    expect(checkpoint()).toBeNull();
  });

  test.each([
    ["{", "could not be restored"],
    [JSON.stringify({ expiresAt: Date.now() - 1, items: [{ hash: hash("old"), name: "old.hoi4", confirmed: true }] }), "has expired"],
  ])("does not resume invalid or expired metadata (%s)", async (stored, message) => {
    sessionStorage.setItem(checkpointKey, stored);
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    await renderAccountA();
    expect(container.textContent).toContain(message);
    expect(button("Reselect save files")).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
    await act(async () => button("Discard saved session").click());
    expect(checkpoint()).toBeNull();
  });

  test.each(["before resume", "during preflight"])("expiration in an open panel blocks upload %s", async (when) => {
    const deadline = Date.now() + 60_000;
    seedCheckpoint(["expiring"], deadline);
    const clock = vi.spyOn(Date, "now");
    let release!: () => void;
    let defer = false;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const response = preflightResponse(init);
      if (defer) await new Promise<void>((resolve) => { release = resolve; });
      return response;
    }));
    try {
      await renderAccountA();
      await select([save("expiring.hoi4", "expiring")]);
      if (when === "before resume") clock.mockReturnValue(deadline);
      else defer = true;
      await act(async () => button("Resume selected saves (1)").click());
      if (when === "during preflight") {
        await waitFor(() => typeof release === "function");
        clock.mockReturnValue(deadline);
        await act(async () => release());
      }
      expect(UploadXhr.requests).toHaveLength(0);
      expect(container.textContent).toContain("This saved import session has expired");
      expect(button("Resume selected saves (1)")).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  test("an expired session sends no next file after an admitted upload settles", async () => {
    const deadline = Date.now() + 60_000;
    seedCheckpoint(["first", "second"], deadline);
    const clock = vi.spyOn(Date, "now");
    let release!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/analyze/batch/preflight") return preflightResponse(init);
      return new Promise<Response>((resolve) => { release = resolve; });
    }));
    try {
      await renderAccountA();
      await select([save("first.hoi4", "first"), save("second.hoi4", "second")]);
      await act(async () => button("Resume selected saves (2)").click());
      await waitFor(() => typeof release === "function");
      clock.mockReturnValue(deadline);
      await act(async () => release(Response.json({ hash: hash("first"), gameDate: "1936.1.1", campaignId: null })));
      await waitFor(() => container.textContent?.includes("This saved import session has expired") === true);
      expect(UploadXhr.requests).toHaveLength(1);
      expect(button("Resume selected saves (1)")).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  test.each([true, false])("discard restores import focus only when it held focus (%s)", async (focused) => {
    seedCheckpoint(["discard"]);
    const other = document.createElement("button");
    document.body.append(other);
    try {
      await renderAccountA();
      const discard = button("Discard saved session");
      (focused ? discard : other).focus();
      await act(async () => discard.click());
      expect(document.activeElement).toBe(focused ? button("Import Campaign") : other);
    } finally {
      other.remove();
    }
  });

  test.each(["same tab", "another tab"])("account switch in %s invalidates a late preflight body", async (where) => {
    const user = (id: string) => ({ user: { id, email: `${id}@example.test`, createdAt: "2026-01-01" } });
    const original = JSON.stringify({
      expiresAt: Date.now() + BATCH_SESSION_TTL_MS / 2,
      items: [{ hash: hash("old"), name: "old.hoi4", confirmed: true }],
    });
    sessionStorage.setItem(checkpointKey, original);
    let release!: (body: unknown) => void;
    let oldSignal: AbortSignal | null | undefined;
    let authenticated = "account-a";
    const old = Response.json({});
    old.json = () => new Promise((resolve) => { release = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/auth/me") return Response.json(user(authenticated));
      if (url === "/api/auth/logout") return new Response(null, { status: 204 });
      if (url === "/api/auth/login") return Response.json(user("account-b"));
      const { hashes } = JSON.parse(String(init?.body)) as { hashes: string[] };
      if (hashes.includes(hash("old"))) {
        oldSignal = init?.signal;
        return old;
      }
      return preflightResponse(init);
    }));

    await act(async () => root.render(<AuthGate><AccountBatch /></AuthGate>));
    await choose([save("old.hoi4", "old")]);
    await waitFor(() => typeof release === "function");
    if (where === "another tab") {
      authenticated = "account-b";
      await act(async () => window.dispatchEvent(new StorageEvent("storage", {
        key: AUTH_ACCOUNT_CHANGED_KEY, newValue: "remote-change", storageArea: localStorage,
      })));
    } else {
      await act(async () => button("Sign out").click());
      const logoutNotice = localStorage.getItem(AUTH_ACCOUNT_CHANGED_KEY);
      expect(logoutNotice).toBeTruthy();
      const form = container.querySelector("form")!;
      form.querySelector<HTMLInputElement>('[name="email"]')!.value = "account-b@example.test";
      form.querySelector<HTMLInputElement>('[name="password"]')!.value = "test-password-123";
      await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
      expect(localStorage.getItem(AUTH_ACCOUNT_CHANGED_KEY)).not.toBe(logoutNotice);
    }
    expect(oldSignal?.aborted).toBe(true);
    await waitFor(() => button("Import Campaign") !== undefined);
    expect(container.textContent).not.toContain("old.hoi4");
    await select([save("new.hoi4", "new")]);
    await act(async () => release({ results: [{ hash: hash("old"), status: "readable" }] }));

    expect(row("new.hoi4")?.textContent).toContain("Queued");
    expect(row("old.hoi4")).toBeUndefined();
    expect(checkpoint()).toBe(original);
    expect(sessionStorage.getItem("hoi4:batch:v1:account-b")).toContain(hash("new"));
  });

  test.each(["after preflight", "between uploads"])("every resumed upload is account-bound when cookies change %s", async (when) => {
    seedCheckpoint(["first", "second"]);
    let authenticated = "account-a";
    let preflights = 0;
    const admitted: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/auth/me") return Response.json({
        user: { id: authenticated, email: `${authenticated}@example.test`, createdAt: "2026-01-01" },
      });
      const expected = new Headers(init?.headers).get(EXPECTED_BATCH_ACCOUNT_HEADER);
      expect(expected).toBe("account-a");
      if (expected !== authenticated) return Response.json({ code: "BATCH_ACCOUNT_MISMATCH" }, { status: 403 });
      if (url === "/api/analyze/batch/preflight") {
        if (++preflights === 2 && when === "after preflight") authenticated = "account-b";
        return preflightResponse(init);
      }
      if (!(init?.body instanceof FormData)) throw new Error("Missing upload form");
      const file = init.body.get("file") as File;
      admitted.push(file.name);
      authenticated = "account-b";
      return Response.json({ hash: hash("first"), gameDate: "1936.1.1", campaignId: null });
    }));
    await act(async () => root.render(<AuthGate><AccountBatch /></AuthGate>));
    await select([save("first.hoi4", "first"), save("second.hoi4", "second")]);
    await act(async () => button("Resume selected saves (2)").click());
    await waitFor(() => container.textContent?.includes("Signed in as account-b@example.test") === true);
    expect(admitted).toEqual(when === "between uploads" ? ["first.hoi4"] : []);
    expect(UploadXhr.requests).toHaveLength(when === "between uploads" ? 2 : 1);
    expect(UploadXhr.requests.every((xhr) => xhr.headers.get(EXPECTED_BATCH_ACCOUNT_HEADER) === "account-a")).toBe(true);
    expect(row("first.hoi4")).toBeUndefined();
    expect(sessionStorage.getItem("hoi4:batch:v1:account-b")).toBeNull();
    expect(JSON.parse(checkpoint()!).items.map((item: { confirmed: boolean }) => item.confirmed))
      .toEqual([when === "between uploads", false]);
  });

  test("a superseded file hash cannot replace the new queue or rewrite its checkpoint", async () => {
    const preflight = vi.fn(async (_url: string, init?: RequestInit) => preflightResponse(init));
    vi.stubGlobal("fetch", preflight);
    const slow = save("slow.hoi4", "slow");
    let release!: (bytes: ArrayBuffer) => void;
    Object.defineProperty(slow, "arrayBuffer", {
      value: () => new Promise<ArrayBuffer>((resolve) => { release = resolve; }),
    });
    await renderAccountA();
    await choose([slow]);
    await select([save("fresh.hoi4", "fresh")]);
    const latest = checkpoint();
    await act(async () => release(Uint8Array.from(Buffer.from("slow")).buffer));

    expect(row("fresh.hoi4")?.textContent).toContain("Queued");
    expect(row("slow.hoi4")).toBeUndefined();
    expect(checkpoint()).toBe(latest);
    expect(checkpoint()).toContain(hash("fresh"));
    expect(preflight).toHaveBeenCalledOnce();
    await act(async () => button("Discard saved session").click());
    expect(row("fresh.hoi4")).toBeUndefined();
    expect(checkpoint()).toBeNull();
  });

  test("explains campaign import before files are selected", async () => {
    await act(async () => root.render(<BatchAnalysisPanel />));

    expect(container.textContent).toContain("Import campaign");
    expect(container.textContent).toContain("Select or drop multiple .hoi4 saves");
    expect(container.textContent).toContain("Already analyzed saves are skipped");
    expect(container.textContent).toContain("added to Campaign Trends");
    expect(button("Import Campaign")).toBeDefined();
    expect(button("Select snapshot folder")).toBeDefined();
    expect(input().multiple).toBe(true);
    expect(folderInput().hasAttribute("webkitdirectory")).toBe(true);
  });

  test("offers the Windows GUI first and keeps the PowerShell fallback", async () => {
    await act(async () => root.render(<BatchAnalysisPanel />));

    const onboarding = container.querySelector(".snapshotter-onboarding")!;
    const guiDownload = onboarding.querySelector<HTMLAnchorElement>(
      `.snapshotter-onboarding-intro a[href="${SNAPSHOTTER_GUI_DOWNLOAD_URL}"]`,
    )!;
    const primarySteps = onboarding.querySelector(".snapshotter-gui-steps")!;
    const advanced = onboarding.querySelector("details")!;
    const powershellDownload = advanced.querySelector<HTMLAnchorElement>("a[download]")!;
    expect(onboarding.textContent).toContain("Automatic campaign snapshots");
    expect(onboarding.textContent).toContain("Hearts of Iron IV overwrites autosaves");
    expect(guiDownload.textContent).toBe("Download for Windows");
    expect(guiDownload.getAttribute("href")).toBe(SNAPSHOTTER_GUI_DOWNLOAD_URL);
    expect(guiDownload.hasAttribute("download")).toBe(false);
    expect(primarySteps.textContent).toContain("Run Snapshotter.Gui.exe");
    expect(primarySteps.textContent).toContain("Start watching");
    expect(primarySteps.textContent).toContain("select the snapshot folder");
    expect(primarySteps.textContent).not.toMatch(/PowerShell|SourceDir|OutputDir|Unblock-File|execution policy/i);
    expect(onboarding.textContent).toContain("unsigned");
    expect(onboarding.textContent).toContain("SmartScreen");
    expect(advanced.compareDocumentPosition(guiDownload) & Node.DOCUMENT_POSITION_PRECEDING)
      .toBeTruthy();
    expect(advanced.querySelector("summary")?.textContent).toBe("Advanced: PowerShell version");
    expect(powershellDownload.textContent).toBe("Download PowerShell script");
    expect(powershellDownload.getAttribute("href")).toBe(SNAPSHOTTER_DOWNLOAD_PATH);
    expect(powershellDownload.getAttribute("download")).toBe("hoi4-save-snapshotter.ps1");
    const command = onboarding.querySelector("pre")?.textContent ?? "";
    expect(command).toContain('-SourceDir "<YOUR_HOI4_SAVE_FOLDER>"');
    expect(command).toContain('-OutputDir "C:\\HoI4Snapshots"');
    expect(command).not.toContain("C:\\Path\\To");
    expect(onboarding.textContent).toContain("<YOUR_HOI4_SAVE_FOLDER> is not a real path");
    expect(onboarding.textContent).toContain("Documents\\Paradox Interactive\\Hearts of Iron IV\\save games");
    expect(onboarding.textContent).toContain("OneDrive");
    expect(onboarding.textContent).toContain("Properties → Unblock → Apply");
    expect(onboarding.textContent).toContain(
      'Unblock-File -LiteralPath ".\\hoi4-save-snapshotter.ps1"',
    );
    expect(onboarding.textContent).toContain("Leave PowerShell running");
    expect(onboarding.textContent).not.toContain("Set-ExecutionPolicy");
    expect(onboarding.textContent).not.toContain("-Patterns");
    expect(onboarding.textContent).not.toMatch(/panas|custom-projects/i);
  });

  test("fully localizes snapshotter onboarding in Russian", async () => {
    await i18n.changeLanguage("ru");
    await act(async () => root.render(<BatchAnalysisPanel />));

    const onboarding = container.querySelector(".snapshotter-onboarding")!;
    expect(onboarding.textContent).toContain("Автоматические снимки кампании");
    expect(onboarding.querySelector(".snapshotter-onboarding-intro a")?.textContent)
      .toBe("Скачать для Windows");
    expect(onboarding.querySelector(".snapshotter-gui-steps")?.textContent)
      .toContain("Проверьте или выберите папку сохранений HoI4");
    expect(onboarding.querySelector(".snapshotter-gui-steps")?.textContent)
      .toContain("Нажмите Start watching");
    expect(onboarding.querySelector(".snapshotter-gui-steps")?.textContent)
      .not.toMatch(/PowerShell|SourceDir|OutputDir|Unblock-File/i);
    expect(onboarding.textContent).toContain("SmartScreen");
    expect(onboarding.querySelector("details summary")?.textContent)
      .toContain("Для опытных пользователей: версия PowerShell");
    expect(onboarding.querySelector("details a[download]")?.textContent)
      .toBe("Скачать скрипт PowerShell");
    expect(onboarding.querySelector("pre")?.textContent).toContain(
      '-SourceDir "<ПУТЬ_К_ПАПКЕ_СЕЙВОВ_HOI4>"',
    );
    expect(onboarding.textContent).toContain("не настоящий путь");
    expect(onboarding.textContent).toContain("Документы\\Paradox Interactive\\Hearts of Iron IV\\save games");
    expect(onboarding.textContent).toContain("OneDrive");
    expect(onboarding.textContent).toContain("Свойства → Разблокировать → Применить");
    expect(onboarding.textContent).toContain(
      'Unblock-File -LiteralPath ".\\hoi4-save-snapshotter.ps1"',
    );
    expect(onboarding.textContent).toContain("Оставьте PowerShell запущенным");
    expect(onboarding.textContent).toContain("25 файлов");
    expect(onboarding.textContent).not.toContain("Download Snapshotter");
    expect(onboarding.textContent).not.toContain("C:\\Path\\To");
    expect(onboarding.textContent).not.toContain("Set-ExecutionPolicy");
    expect(onboarding.textContent).not.toContain("-Patterns");
  });

  test("samples a snapshot folder before sending only selected files into the existing batch flow", async () => {
    const files = Array.from({ length: 79 }, (_, index) => {
      const hour = String(15 + Math.floor(index / 60)).padStart(2, "0");
      const minute = String(index % 60).padStart(2, "0");
      return folderSave(
        `autosave_temp_2026-09-21_${hour}-${minute}-00.hoi4`,
        `snapshot-${index}`,
      );
    });
    const hashes = new Map(
      files.map((file, index) => [file.name, hash(`snapshot-${index}`)]),
    );
    const uploaded: string[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/analyze/batch/preflight") return preflightResponse(init);
      if (!(init?.body instanceof FormData)) throw new Error("Missing upload");
      const file = init.body.get("file") as File;
      uploaded.push(file.name);
      return Response.json(
        {
          hash: hashes.get(file.name),
          gameDate: "1944.5.1",
          campaignId: "campaign-a",
        },
        { status: 201 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => root.render(<BatchAnalysisPanel />));
    Object.defineProperty(folderInput(), "files", {
      configurable: true,
      value: files,
    });
    await act(async () =>
      folderInput().dispatchEvent(new Event("change", { bubbles: true })),
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Snapshots found79");
    expect(container.textContent).toContain("Selected25");
    expect(container.textContent).toContain("Skipped54");
    expect(
      container.querySelector<HTMLSelectElement>(
        ".snapshot-folder-controls select",
      )?.value,
    ).toBe("25");

    await act(async () => button("Use selected snapshots").click());
    await waitFor(
      () =>
        container
          .querySelector(".batch-analysis-panel")
          ?.getAttribute("data-phase") === "review",
    );
    expect(container.textContent).toContain("25Selected");
    expect(uploaded).toEqual([]);

    await act(async () => button("Analyze 25 new saves").click());
    await waitFor(
      () =>
        uploaded.length === 25 &&
        container.textContent?.includes("Batch complete") === true,
    );
    expect(uploaded).toHaveLength(25);
    expect(uploaded[0]).toBe(files[0].name);
    expect(uploaded.at(-1)).toBe(files.at(-1)?.name);
  });

  test("recalculates folder sample counts and fully localizes the workflow", async () => {
    await i18n.changeLanguage("ru");
    await act(async () => root.render(<BatchAnalysisPanel />));
    const russianFolderInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Выбрать папку со снимками кампании"]',
    )!;
    const files = Array.from({ length: 18 }, (_, index) =>
      folderSave(
        `autosave_temp_2026-09-21_15-${String(index).padStart(2, "0")}-00.hoi4`,
        "x".repeat(index + 1),
      ),
    );
    Object.defineProperty(russianFolderInput, "files", {
      configurable: true,
      value: files,
    });
    await act(async () =>
      russianFolderInput.dispatchEvent(new Event("change", { bubbles: true })),
    );

    expect(button("Выбрать папку со снимками")).toBeDefined();
    expect(container.textContent).toContain("Найдено снимков18");
    expect(container.textContent).toContain("Выбрано18");
    expect(container.textContent).toContain("Пропущено0");
    expect(container.textContent).toContain("Объём выбранных файлов171 B");
    expect(container.textContent).toContain("Общий объём снимков171 B");
    expect(container.textContent).toContain("Рекомендуется");
    expect(container.textContent).toContain("Точные игровые даты");

    const target = container.querySelector<HTMLSelectElement>(
      ".snapshot-folder-controls select",
    )!;
    await act(async () => {
      target.value = "10";
      target.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.textContent).toContain("Выбрано10");
    expect(container.textContent).toContain("Пропущено8");
    expect(container.textContent).toContain("Объём выбранных файлов95 B");
    expect(container.textContent).toContain("Общий объём снимков171 B");
  });

  test("reviews, deduplicates and sequentially processes files with isolated retry", async () => {
    const knownContents = "known";
    const firstContents = "first";
    const secondContents = "second";
    const knownHash = hash(knownContents);
    const firstHash = hash(firstContents);
    const secondHash = hash(secondContents);
    let firstAttempts = 0;
    let active = 0;
    let maxActive = 0;
    const batchNames: string[] = [];
    const historyChanged = vi.fn();
    const running = vi.fn();
    const navigate = vi.fn();

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/analyze/batch/preflight")
          return preflightResponse(init, [knownHash]);
        expect(url).toBe("/api/analyze?response=batch");
        if (!(init?.body instanceof FormData))
          throw new Error("Missing upload");
        active++;
        maxActive = Math.max(maxActive, active);
        const file = init.body.get("file") as File;
        batchNames.push(file.name);
        await new Promise((resolve) => setTimeout(resolve, 0));
        active--;
        if (file.name === "first.hoi4" && firstAttempts++ === 0)
          return Response.json(
            { code: "INVALID_SAVE", message: "C:/private/STACK" },
            { status: 400 },
          );
        const fileHash = file.name === "first.hoi4" ? firstHash : secondHash;
        return Response.json(
          { hash: fileHash, gameDate: "1944.5.1", campaignId: "campaign-a" },
          { status: 201 },
        );
      }),
    );

    await act(async () =>
      root.render(
        <BatchAnalysisPanel
          onRunningChange={running}
          onHistoryChanged={historyChanged}
          onNavigateToCampaignTrends={navigate}
        />,
      ),
    );
    expect(input().multiple).toBe(true);
    await select([
      save("known.hoi4", knownContents),
      save("first.hoi4", firstContents),
      save("second.hoi4", secondContents),
      save("duplicate.hoi4", firstContents),
      save("wrong.txt", "wrong"),
      save("empty.hoi4", ""),
    ]);

    expect(container.textContent).toContain("6Selected");
    expect(container.textContent).toContain("1Already analyzed");
    expect(container.textContent).toContain("2New");
    expect(container.textContent).toContain("2Invalid");
    expect(container.textContent).toContain("1Duplicates skipped");
    expect(batchNames).toEqual([]);

    await act(async () => button("Analyze 2 new saves").click());
    await waitFor(
      () => container.textContent?.includes("Batch complete") === true,
    );
    expect(batchNames).toEqual(["first.hoi4", "second.hoi4"]);
    expect(maxActive).toBe(1);
    expect(container.textContent).toContain(
      "Completed: 1 · Failed: 1",
    );
    expect(container.textContent).toContain(
      "This is not a valid Hearts of Iron IV save",
    );
    expect(container.textContent).not.toMatch(/private|STACK/);
    expect(historyChanged).toHaveBeenCalledTimes(1);
    expect(running.mock.calls).toEqual([[true], [false]]);

    await act(async () => button("Retry failed").click());
    await waitFor(
      () =>
        batchNames.length === 3 &&
        container.textContent?.includes("Failed: 0") === true,
    );
    expect(batchNames).toEqual(["first.hoi4", "second.hoi4", "first.hoi4"]);
    expect(historyChanged).toHaveBeenCalledTimes(2);
    await act(async () => button("View Campaign Trends").click());
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  test("localizes completed analysis navigation actions in Russian", async () => {
    const contents = "campaign";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/analyze/batch/preflight") return preflightResponse(init);
        return Response.json(
          { hash: hash(contents), gameDate: "1944.5.1", campaignId: "campaign-a" },
          { status: 201 },
        );
      }),
    );
    await i18n.changeLanguage("ru");
    await act(async () =>
      root.render(<BatchAnalysisPanel onNavigateToCampaignTrends={() => undefined} />),
    );
    await select([save("campaign.hoi4", contents)]);
    await act(async () => button("Проанализировать 1 новое сохранение").click());
    await waitFor(() => container.textContent?.includes("Пакетный анализ завершён") === true);
    expect(button("Посмотреть недавние анализы")).toBeDefined();
    expect(button("Открыть динамику кампании")).toBeDefined();
  });

  test("cancel stops queued uploads while allowing the current file to finish", async () => {
    const files = [save("one.hoi4", "one"), save("two.hoi4", "two")];
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const analyzed: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/analyze/batch/preflight") return preflightResponse(init);
        if (!(init?.body instanceof FormData))
          throw new Error("Missing upload");
        const file = init.body.get("file") as File;
        analyzed.push(file.name);
        await pending;
        return Response.json(
          {
            hash: hash(file.name === "one.hoi4" ? "one" : "two"),
            gameDate: "1944.5.1",
            campaignId: null,
          },
          { status: 201 },
        );
      }),
    );
    await act(async () => root.render(<BatchAnalysisPanel />));
    await select(files);
    await act(async () => button("Analyze 2 new saves").click());
    await waitFor(() => analyzed.length === 1);
    await act(async () => button("Cancel remaining").click());
    release();
    await waitFor(
      () => container.textContent?.includes("Batch complete") === true,
    );
    expect(analyzed).toEqual(["one.hoi4"]);
    expect(container.textContent).toContain("Cancelled");
  });

  test.each([false,true])("prepares only the current batch file; Cancel remaining=%s preserves the active request", async (cancel) => {
    const files = [save("one.hoi4","one"),save("two.hoi4","two")];
    for (const file of files) Object.defineProperties(file, {
      size:{value:saveTransport.GZIP_MIN_SOURCE_BYTES}, stream:{value:()=>new ReadableStream()},
    });
    vi.stubGlobal("CompressionStream", class {});
    const releases: Array<() => void> = [];
    const responses: Array<(response:Response) => void> = [];
    const preparation = vi.spyOn(saveTransport,"prepareSaveUpload").mockImplementation(async (original) => {
      await new Promise<void>((resolve) => releases.push(resolve));
      const body = new FormData();
      body.append("transportEncoding","gzip");
      body.append("file",new File(["compressed fixture"],(original.get("file") as File).name));
      return body;
    });
    vi.stubGlobal("fetch",vi.fn((url:string, init?: RequestInit) => url === "/api/analyze/batch/preflight"
      ? Promise.resolve(preflightResponse(init))
      : new Promise<Response>((resolve) => responses.push(resolve))));
    try {
      await act(async () => root.render(<BatchAnalysisPanel />));
      await select(files);
      expect(preparation).not.toHaveBeenCalled();
      await act(async () => button("Analyze 2 new saves").click());
      await waitFor(() => releases.length === 1);
      expect(container.querySelector(".batch-analysis-progress")?.textContent).toContain("Preparing save…");
      expect(UploadXhr.requests).toHaveLength(0);
      if (cancel) await act(async () => button("Cancel remaining").click());
      await act(async () => releases[0]());
      await waitFor(() => UploadXhr.requests.length === 1);
      expect(preparation).toHaveBeenCalledOnce();
      expect(UploadXhr.requests[0].body?.get("transportEncoding")).toBe("gzip");
      await act(async () => responses[0](Response.json({hash:hash("one"),gameDate:"1944.5.1",campaignId:null})));
      if (!cancel) {
        await waitFor(() => releases.length === 2);
        expect(UploadXhr.requests).toHaveLength(1);
        await act(async () => releases[1]());
        await waitFor(() => UploadXhr.requests.length === 2);
        await act(async () => responses[1](Response.json({hash:hash("two"),gameDate:"1944.5.2",campaignId:null})));
      }
      await waitFor(() => container.textContent?.includes("Batch complete") === true);
      expect(preparation).toHaveBeenCalledTimes(cancel ? 1 : 2);
      expect(UploadXhr.requests).toHaveLength(cancel ? 1 : 2);
    } finally { preparation.mockRestore(); }
  });

  test("shows current-file upload/analysis stages and preserves sequential overall progress", async () => {
    const responses: Array<(response: Response) => void> = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => url === "/api/analyze/batch/preflight"
      ? Promise.resolve(preflightResponse(init))
      : new Promise<Response>((resolve) => responses.push(resolve))));
    await act(async () => root.render(<BatchAnalysisPanel />));
    await select([save("one.hoi4", "one"), save("two.hoi4", "two")]);
    expect(UploadXhr.requests).toHaveLength(0);
    await act(async () => button("Analyze 2 new saves").click());
    await waitFor(() => UploadXhr.requests.length === 1);
    const first = UploadXhr.requests[0];
    expect(container.querySelector(".batch-analysis-progress")?.textContent).toContain("Uploading save…");
    expect(container.querySelector(".batch-analysis-progress")?.textContent).toContain("one.hoi4");
    await act(async () => first.progress(50, 100));
    expect(container.querySelector(".save-upload-progress strong")?.textContent).toBe("50%");
    await act(async () => first.uploaded());
    expect(container.querySelector(".batch-analysis-progress")?.textContent).toContain("Analyzing save…");
    expect(container.querySelector(".save-upload-progress")).toBeNull();
    expect(UploadXhr.requests).toHaveLength(1); // Upload completion alone cannot start the next file.
    await act(async () => responses[0](Response.json({ hash: hash("one"), gameDate: "1944.5.1", campaignId: null })));
    await waitFor(() => UploadXhr.requests.length === 2);
    expect(container.querySelector(".batch-analysis-progress")?.textContent).toContain("two.hoi4");
    expect(container.querySelector(".batch-analysis-progress")?.textContent).toContain("1 / 2");
    expect(container.querySelector(".save-upload-progress progress")?.hasAttribute("value")).toBe(false);
    expect(container.querySelector(".save-upload-progress strong")).toBeNull();
    await act(async () => responses[1](Response.json({ hash: hash("two"), gameDate: "1944.6.1", campaignId: null })));
    await waitFor(() => container.textContent?.includes("Batch complete") === true);
    expect(container.textContent).toContain("Completed: 2 · Failed: 0");
    expect(container.querySelector(".save-upload-progress")).toBeNull();
  });

  test("unmount aborts current upload, releases the parent lock and sends no queued files", async () => {
    let respond!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => url === "/api/analyze/batch/preflight"
      ? Promise.resolve(preflightResponse(init))
      : new Promise<Response>((resolve) => { respond = resolve; })));
    const running = vi.fn();
    const history = vi.fn();
    await act(async () => root.render(<BatchAnalysisPanel onRunningChange={running} onHistoryChanged={history} />));
    await select([save("one.hoi4", "one"), save("two.hoi4", "two")]);
    await act(async () => button("Analyze 2 new saves").click());
    await waitFor(() => UploadXhr.requests.length === 1);
    await act(async () => root.render(null));
    expect(UploadXhr.requests[0].aborted).toBe(true);
    expect(running.mock.calls).toEqual([[true], [false]]);
    await act(async () => respond(Response.json({ hash: hash("one"), gameDate: "1944.5.1", campaignId: null })));
    expect(UploadXhr.requests).toHaveLength(1);
    expect(history).not.toHaveBeenCalled();
  });

  test("network failure stays local, later files continue, and Retry failed retries only that file", async () => {
    const attempted: string[] = [];
    let firstAttempt = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/analyze/batch/preflight")
          return preflightResponse(init);
        if (!(init?.body instanceof FormData))
          throw new Error("Missing upload form");
        const file = init.body.get("file") as File;
        attempted.push(file.name);
        if (file.name === "offline.hoi4" && firstAttempt) {
          firstAttempt = false;
          throw new Error("Worker stack C:/private/upload");
        }
        return Response.json(
          {
            hash: hash(file.name === "offline.hoi4" ? "offline" : "good"),
            gameDate: "1944.5.1",
            campaignId: null,
          },
          { status: 201 },
        );
      }),
    );
    await act(async () => root.render(<BatchAnalysisPanel />));
    await select([
      save("offline.hoi4", "offline"),
      save("good.hoi4", "good"),
    ]);
    await act(async () => button("Analyze 2 new saves").click());
    await waitFor(() => container.textContent?.includes("Batch complete") === true);

    expect(attempted).toEqual(["offline.hoi4", "good.hoi4"]);
    expect(container.textContent).toContain("Completed: 1 · Failed: 1");
    expect(container.textContent).toContain("Cannot reach the analyzer service");
    expect(container.textContent).not.toMatch(/Worker|private/);

    await act(async () => button("Retry failed").click());
    await waitFor(() => container.textContent?.includes("Failed: 0") === true);
    expect(attempted).toEqual([
      "offline.hoi4",
      "good.hoi4",
      "offline.hoi4",
    ]);
  });

  test("preflight network failure uploads nothing and can be retried", async () => {
    let preflightAttempt = 0;
    let uploads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/analyze/batch/preflight") {
          if (preflightAttempt++ === 0)
            throw new Error("C:/private/preflight");
          return preflightResponse(init);
        }
        uploads++;
        return Response.json({});
      }),
    );
    await act(async () => root.render(<BatchAnalysisPanel />));
    await select([save("one.hoi4", "one")]);
    expect(container.textContent).toContain("Cannot reach the analyzer service");
    expect(container.textContent).not.toContain("private");
    expect(uploads).toBe(0);

    await act(async () => button("Try again").click());
    await waitFor(() => button("Analyze 1 new save") !== undefined);
    expect(uploads).toBe(0);
  });

  test("renders a compact accessible 100-file known batch without uploads", async () => {
    const files = Array.from({ length: 100 }, (_, index) =>
      save(`autosave_${index}.hoi4`, `save-${index}`),
    );
    const allHashes = files.map((_, index) => hash(`save-${index}`));
    let uploadCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/analyze/batch/preflight") return preflightResponse(init, allHashes);
        uploadCalls++;
        return Response.json({}, { status: 500 });
      }),
    );
    await act(async () => root.render(<BatchAnalysisPanel />));
    await select(files);
    expect(container.textContent).toContain("100Selected");
    expect(container.textContent).toContain("100Already analyzed");
    expect(container.querySelectorAll("tbody tr")).toHaveLength(100);
    expect(
      container
        .querySelector('[aria-label="Batch save files"]')
        ?.getAttribute("tabindex"),
    ).toBe("0");
    expect(uploadCalls).toBe(0);
  });
});
