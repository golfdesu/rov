// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LiveRoomGameCompleteModal } from "./LiveRoomGameCompleteModal";
import { coachA, completed, config, owner, seats } from "../../utils/roomTestFixtures";

afterEach(cleanup);

const props = {
  config, state: completed, seats, participants: [], savedCount: 0,
  onClaimSeat: vi.fn(), onClearSeat: vi.fn(), onSetWinner: vi.fn(), onReady: vi.fn(),
  onForceNextGame: vi.fn(), onRequestSwap: vi.fn(), onSaveHistory: vi.fn(),
};

it("minimizes and reopens an optional-winner game summary", () => {
  render(<LiveRoomGameCompleteModal {...props} you={owner} />);
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(screen.getByRole("radio", { name: "ยังไม่ระบุ" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("radio", { name: "Blue · Alpha" }));
  expect(props.onSetWinner).toHaveBeenCalledWith("blue");
  fireEvent.click(screen.getByRole("radio", { name: "ยังไม่ระบุ" }));
  expect(props.onSetWinner).toHaveBeenCalledWith(null);
  fireEvent.click(screen.getByRole("button", { name: "ย่อ" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "เปิดสรุปเกม" }));
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "เริ่มเกมถัดไปทันที" }));
  expect(props.onForceNextGame).toHaveBeenCalledOnce();
});

it("gives coaches ready and save actions and spectators read-only summaries", () => {
  const view = render(<LiveRoomGameCompleteModal {...props} you={coachA} />);
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.queryByRole("button", { name: "เริ่มเกมถัดไปทันที" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "พร้อมเกมถัดไป" }));
  expect(props.onReady).toHaveBeenCalledWith(true);
  expect(screen.getByRole("button", { name: "บันทึกลงประวัติ" })).toBeTruthy();
  view.rerender(<LiveRoomGameCompleteModal {...props} you={{ ...owner, is_owner: false }} />);
  expect(screen.queryByRole("button", { name: "บันทึกลงประวัติ" })).toBeNull();
});
