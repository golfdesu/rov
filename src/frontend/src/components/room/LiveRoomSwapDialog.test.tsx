// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LiveRoomSwapDialog } from "./LiveRoomSwapDialog";
import { coachA, coachB, config, owner, seats, state } from "../../utils/roomTestFixtures";

afterEach(cleanup);

const props = { config, seats, state: { ...state, pending_swap: { from_team: "A" as const, requested_at_ms: 0 } }, onRespond: vi.fn() };

it("allows the opposing coach to approve or decline", () => {
  render(<LiveRoomSwapDialog {...props} you={coachB} />);
  fireEvent.click(screen.getByRole("button", { name: "ยอมรับ" }));
  expect(props.onRespond).toHaveBeenCalledWith(true);
  fireEvent.click(screen.getByRole("button", { name: "ปฏิเสธ" }));
  expect(props.onRespond).toHaveBeenCalledWith(false);
});

it("lets the requester cancel and hides the prompt from other participants", () => {
  const view = render(<LiveRoomSwapDialog {...props} you={coachA} />);
  expect(screen.queryByRole("button", { name: "ยอมรับ" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "ยกเลิกคำขอ" }));
  expect(props.onRespond).toHaveBeenCalledWith(false);
  view.rerender(<LiveRoomSwapDialog {...props} you={owner} />);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("shows which team is on Blue now and after the swap", () => {
  render(<LiveRoomSwapDialog {...props} you={coachB} />);
  const now = screen.getByText("ตอนนี้").closest("div")!.parentElement!;
  const after = screen.getByText("ถ้ายอมรับ").closest("div")!.parentElement!;
  expect(within(now).getAllByText(/Alpha|Bravo/).map((node) => node.textContent)).toEqual(["Alpha", "Bravo"]);
  expect(within(after).getAllByText(/Alpha|Bravo/).map((node) => node.textContent)).toEqual(["Bravo", "Alpha"]);
});
