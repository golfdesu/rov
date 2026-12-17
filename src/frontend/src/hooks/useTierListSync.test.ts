// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyTierList, createTierListCollection, type CustomTierListCollection } from "../utils/customTierList";
import { useTierListSync } from "./useTierListSync";

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

afterEach(() => {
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
});
