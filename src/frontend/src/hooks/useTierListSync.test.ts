// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyTierList, createTierListCollection, type CustomTierListCollection } from "../utils/customTierList";
import { useTierListSync } from "./useTierListSync";

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useTierListSync", () => {
  it("keeps the account's newer lists when this device edits an older copy before they load", async () => {
    const older = createTierListCollection({ ...createEmptyTierList("Old copy", "", "tl-1"), updatedAt: 1_000 });
    const account = createTierListCollection({ ...createEmptyTierList("From the other device", "", "tl-1"), updatedAt: 5_000 });
    const accountPayload = { ...account, updatedAt: 5_000 };

    let answerLoad: (res: Response) => void = () => undefined;
    const puts: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === "PUT") {
          puts.push(JSON.parse(String(init.body)));
          return Promise.resolve(jsonResponse({ ...JSON.parse(String(init.body)), updatedAt: 6_000 }));
        }
        return new Promise<Response>((resolve) => {
          answerLoad = resolve;
        });
      }),
    );

    const onRemote = vi.fn();
    const { result, rerender } = renderHook(
      ({ collection }: { collection: CustomTierListCollection }) =>
        useTierListSync({ enabled: true, userKey: "u1", collection, onRemoteCollection: onRemote }),
      { initialProps: { collection: older } },
    );

    // A drag on the old copy while the account is still loading.
    const edited = { ...older, updatedAt: Date.now() };
    act(() => result.current.markEdited());
    rerender({ collection: edited });

    act(() => answerLoad(jsonResponse(accountPayload)));
    await waitFor(() => expect(onRemote).toHaveBeenCalled());
    expect(onRemote.mock.calls[0][0].lists[0].title).toBe("From the other device");
    await new Promise((r) => setTimeout(r, 600));
    expect(puts).toEqual([]);
  });

  it("still saves an edit made while loading when the account holds the same lists", async () => {
    const same = createTierListCollection({ ...createEmptyTierList("Mine", "", "tl-1"), updatedAt: 4_990 });
    let answerLoad: (res: Response) => void = () => undefined;
    const puts: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === "PUT") {
          puts.push(JSON.parse(String(init.body)));
          return Promise.resolve(jsonResponse({ ...JSON.parse(String(init.body)), updatedAt: 6_000 }));
        }
        return new Promise<Response>((resolve) => {
          answerLoad = resolve;
        });
      }),
    );

    const onRemote = vi.fn();
    const { result, rerender } = renderHook(
      ({ collection }: { collection: CustomTierListCollection }) =>
        useTierListSync({ enabled: true, userKey: "u1", collection, onRemoteCollection: onRemote }),
      { initialProps: { collection: same } },
    );
    const edited = { ...same, lists: [{ ...same.lists[0], title: "Mine, edited" }], updatedAt: Date.now() };
    act(() => result.current.markEdited());
    rerender({ collection: edited });

    // The server version is a little past this device's stamp, as after any save.
    act(() => answerLoad(jsonResponse({ ...same, updatedAt: 5_000 })));
    await waitFor(() => expect(puts.length).toBe(1));
    expect((puts[0] as CustomTierListCollection).lists[0].title).toBe("Mine, edited");
    expect(onRemote).not.toHaveBeenCalled();
  });

  it("does not let a refocus GET overwrite local edits while a queued save is still in flight", async () => {
    const initial = createTierListCollection({ ...createEmptyTierList("Initial", "", "tl-1"), updatedAt: 1_000 });
    const putResolvers: Array<(res: Response) => void> = [];
    const putTitles: string[] = [];
    let getCount = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === "PUT") {
          const body = JSON.parse(String(init.body)) as CustomTierListCollection;
          putTitles.push(body.lists[0].title);
          return new Promise<Response>((resolve) => {
            putResolvers.push(resolve);
          });
        }
        getCount += 1;
        // Return server snapshot from version 1 on initial load or version 2 on any refocus GET.
        const title = getCount === 1 ? "Initial" : "Edit A on server";
        const updatedAt = getCount === 1 ? 1_000 : 2_000;
        return Promise.resolve(
          jsonResponse({ ...createTierListCollection({ ...createEmptyTierList(title, "", "tl-1"), updatedAt }), updatedAt }),
        );
      }),
    );

    const onRemote = vi.fn();
    const { result, rerender } = renderHook(
      ({ collection }: { collection: CustomTierListCollection }) =>
        useTierListSync({ enabled: true, userKey: "u1", collection, onRemoteCollection: onRemote }),
      { initialProps: { collection: initial } },
    );
    await waitFor(() => expect(result.current.syncStatus).toBe("synced"));

    // Edit A starts PUT #1 (remains pending).
    const editA = { ...initial, lists: [{ ...initial.lists[0], title: "Edit A" }], updatedAt: 2_000 };
    act(() => result.current.markEdited());
    rerender({ collection: editA });
    await waitFor(() => expect(putTitles).toEqual(["Edit A"]));

    // Edit B queues PUT #2 behind PUT #1; debounce clears dirtyRef while both saves are in flight.
    const editB = { ...initial, lists: [{ ...initial.lists[0], title: "Edit B" }], updatedAt: 3_000 };
    act(() => result.current.markEdited());
    rerender({ collection: editB });
    await new Promise((r) => setTimeout(r, 450));

    // Refocus while PUT #1 is still in flight -> must NOT fire a GET that overwrites Edit B.
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(getCount).toBe(1);

    // Resolve PUT #1 -> PUT #2 immediately runs; refocus while PUT #2 is in flight must still be blocked.
    act(() => putResolvers[0](jsonResponse({ ...editA, updatedAt: 2_000 })));
    await waitFor(() => expect(putTitles).toEqual(["Edit A", "Edit B"]));
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(getCount).toBe(1);
    expect(onRemote).not.toHaveBeenCalled();

    // Resolve PUT #2 -> synced cleanly with Edit B preserved.
    act(() => putResolvers[1](jsonResponse({ ...editB, updatedAt: 3_000 })));
    await waitFor(() => expect(result.current.syncStatus).toBe("synced"));
    expect(onRemote).not.toHaveBeenCalled();
  });
});
