// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { LiveRoomCountdown } from "./LiveRoomCountdown";
import { config, state } from "../../utils/roomTestFixtures";

afterEach(cleanup);

it("shows whole seconds left and the sides of the game about to start", () => {
  const view = render(<LiveRoomCountdown config={config} state={{ ...state, status: "drafting", game_number: 2, blue_side_team: "B" }} countdownMs={4_200} />);
  expect(screen.getByRole("alertdialog", { name: "ดราฟต์เริ่มใน 5 วินาที" })).toBeTruthy();
  expect(screen.getByText("5")).toBeTruthy();
  expect(screen.getByText("เกม 2 · เตรียมพร้อม")).toBeTruthy();
  expect(screen.getByRole("alertdialog").textContent).toContain("BlueBravo");
  view.rerender(<LiveRoomCountdown config={config} state={{ ...state, status: "drafting" }} countdownMs={300} />);
  expect(screen.getByText("1")).toBeTruthy();
});
