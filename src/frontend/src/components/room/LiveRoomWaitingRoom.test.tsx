// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LiveRoomWaitingRoom } from "./LiveRoomWaitingRoom";
import { coachA, config, owner, seats, state } from "../../utils/roomTestFixtures";

afterEach(cleanup);

const props = {
  roomCode: "ABCD2345", joinUrl: "https://minidraft.app/room/ABCD2345#t=join",
  config, state, seats, participants: [], isPaid: false, onClaimSeat: vi.fn(), onClearSeat: vi.fn(),
  onReady: vi.fn(), onForceStart: vi.fn(), onRequestSwap: vi.fn(), onUpdateConfig: vi.fn(),
};

it("renders rules as read-only for a coach", () => {
  render(<LiveRoomWaitingRoom {...props} you={coachA} />);
  const rules = within(screen.getByRole("region", { name: "กติกาห้อง" }));
  expect(rules.queryByRole("radio")).toBeNull();
  expect(rules.queryByRole("textbox")).toBeNull();
  expect(rules.getByText("แบน 40 วิ · หยิบ 60 วิ")).toBeTruthy();
  expect(screen.queryByText("เริ่มดราฟต์ทันที")).toBeNull();
});

it("updates owner rules immediately with all series and Private AI unlocked", () => {
  const view = render(<LiveRoomWaitingRoom {...props} you={owner} />);
  fireEvent.click(screen.getByRole("radio", { name: "ปิดจับเวลา" }));
  expect(props.onUpdateConfig).toHaveBeenCalledWith({ timer_seconds: null });
  view.rerender(<LiveRoomWaitingRoom {...props} config={{ ...config, timer_seconds: null }} you={owner} />);
  fireEvent.click(screen.getByRole("radio", { name: "เปิดจับเวลา" }));
  expect(props.onUpdateConfig).toHaveBeenCalledWith({ timer_seconds: 40 });
  expect((screen.getByRole("radio", { name: "Bo7" }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole("radio", { name: "AI ส่วนตัว" }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.queryByRole("link", { name: "ดูแพ็กเกจ" })).toBeNull();
});

it("allows an open team seat to be claimed", () => {
  render(<LiveRoomWaitingRoom {...props} seats={{ ...seats, team_a: null }} you={owner} />);
  fireEvent.click(within(screen.getByRole("region", { name: "Alpha" })).getByRole("button", { name: "นั่งที่นี่" }));
  expect(props.onClaimSeat).toHaveBeenCalledWith("team_a");
});

it("moves directly to an open team slot or to the spectators slot", () => {
  const onClaimSeat = vi.fn();
  render(<LiveRoomWaitingRoom {...props} seats={{ ...seats, team_b: null }} you={coachA} onClaimSeat={onClaimSeat} />);
  expect(within(screen.getByRole("region", { name: "Alpha" })).queryByRole("button", { name: "ไปนั่งผู้ชม" })).toBeNull();
  fireEvent.click(within(screen.getByRole("region", { name: "Bravo" })).getByRole("button", { name: "นั่งที่นี่" }));
  expect(onClaimSeat).toHaveBeenCalledWith("team_b");
  fireEvent.click(within(screen.getByRole("region", { name: "ผู้ชม" })).getByRole("button", { name: "ไปนั่งผู้ชม" }));
  expect(onClaimSeat).toHaveBeenCalledWith("spectator");
});
