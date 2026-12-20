// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { tabPath } from "../appTabs";
import { forgetLastRoom, lastRoomPath, rememberLastRoom } from "./lastLiveRoom";

describe("lastLiveRoom", () => {
  afterEach(() => window.sessionStorage.clear());

  it("sends the Live tab back to the remembered room", () => {
    expect(tabPath("room")).toBe("/room");
    rememberLastRoom("/room/ABCD2345#t=tok_en-1");
    expect(lastRoomPath()).toBe("/room/ABCD2345#t=tok_en-1");
    expect(tabPath("room")).toBe("/room/ABCD2345#t=tok_en-1");
    expect(tabPath("tier")).toBe("/tier");
  });

  it("ignores paths that are not a room", () => {
    rememberLastRoom("/tier");
    rememberLastRoom("https://evil.example/room/ABCD2345");
    expect(lastRoomPath()).toBeNull();
  });

  it("forgets only the named room", () => {
    rememberLastRoom("/room/ABCD2345");
    forgetLastRoom("WXYZ6789");
    expect(lastRoomPath()).toBe("/room/ABCD2345");
    forgetLastRoom("abcd2345");
    expect(lastRoomPath()).toBeNull();
    rememberLastRoom("/room/ABCD2345");
    forgetLastRoom();
    expect(tabPath("room")).toBe("/room");
  });
});
