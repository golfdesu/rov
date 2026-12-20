// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HeroTile } from "./HeroTile";

afterEach(cleanup);

it("defaults to a square overlay with a scrim, name and motion-safe interactions", () => {
  render(<HeroTile hero="Krixi" />);
  const button = screen.getByRole("button");
  const portrait = screen.getByAltText("Krixi");
  expect(button.classList.contains("aspect-square")).toBe(true);
  expect(button.classList.contains("motion-safe:active:scale-[0.96]")).toBe(true);
  expect(button.classList.contains("focus-visible:outline-gold")).toBe(true);
  expect(button.classList.contains("hover:border-gold/70")).toBe(true);
  expect(button.querySelector(".bg-gradient-to-t")).not.toBeNull();
  expect(button.getAttribute("type")).toBe("button");
  expect(button.hasAttribute("aria-pressed")).toBe(false);
  expect(portrait.parentElement?.classList.contains("overflow-hidden")).toBe(true);
  expect(portrait.classList.contains("motion-safe:transition-transform")).toBe(true);
  expect(portrait.classList.contains("motion-safe:group-hover:scale-[1.06]")).toBe(true);
  expect(screen.getByText("Krixi").parentElement?.classList.contains("bottom-0")).toBe(true);
});

it.each([
  ["stacked", "aspect-square"],
  ["compact", "size-9"],
] as const)("renders the %s portrait above the label", (variant, portraitSize) => {
  render(<HeroTile hero="Krixi" label="Localized name" variant={variant} portraitClassName="grayscale" labelClassName="custom-label" />);
  const button = screen.getByRole("button");
  const portrait = screen.getByAltText("Krixi");
  const label = screen.getByText("Localized name");
  expect(button.classList.contains("flex-col")).toBe(true);
  expect(portrait.parentElement?.classList.contains(portraitSize)).toBe(true);
  expect(portrait.classList.contains("grayscale")).toBe(true);
  expect(label.classList.contains("custom-label")).toBe(true);
  expect(label.previousElementSibling).toBe(portrait.parentElement);
  expect(button.querySelector(".bg-gradient-to-t")).toBeNull();
});

it.each([
  ["blue", "hover:border-blue/70"],
  ["red", "hover:border-red/70"],
  ["gold", "hover:border-gold/70"],
  ["neutral", "hover:border-line-strong"],
] as const)("applies the %s hover tone", (hoverTone, expectedClass) => {
  render(<HeroTile hero="Krixi" hoverTone={hoverTone} />);
  expect(screen.getByRole("button").classList.contains(expectedClass)).toBe(true);
});

it("supports selected and disabled state, standard button props and caller overrides", () => {
  const onClick = vi.fn();
  const { rerender } = render(
    <HeroTile hero="Krixi" selected aria-label="Pick Krixi" title="Hero" data-grid-hero="Krixi" type="submit" onClick={onClick} className="custom-tile" />,
  );
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "Pick Krixi" });
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(button.classList.contains("border-gold")).toBe(true);
  expect(button.classList.contains("custom-tile")).toBe(true);
  expect(button.getAttribute("data-grid-hero")).toBe("Krixi");
  expect(button.title).toBe("Hero");
  expect(button.type).toBe("submit");
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledTimes(1);

  rerender(<HeroTile hero="Krixi" selected disabled aria-pressed={false} onClick={onClick} />);
  expect(button.disabled).toBe(true);
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(button.classList.contains("disabled:active:scale-100")).toBe(true);
  expect(button.classList.contains("disabled:cursor-not-allowed")).toBe(true);
  expect(button.classList.contains("hover:border-gold/70")).toBe(false);
  expect(screen.getByAltText("Krixi").classList.contains("motion-safe:group-hover:scale-[1.06]")).toBe(false);
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledTimes(1);
});

it("renders overlay badges, compact portrait badges and an omitted label", () => {
  const { rerender } = render(
    <HeroTile hero="Krixi" label="" labelEnd={<span>Mid</span>}><span>#1</span></HeroTile>,
  );
  expect(screen.queryByText("Krixi")).toBeNull();
  expect(screen.getByText("#1").parentElement).toBe(screen.getByRole("button"));
  expect(screen.getByText("Mid")).toBeTruthy();

  rerender(<HeroTile hero="Krixi" variant="compact" selected={false}><span>Check badge</span></HeroTile>);
  expect(screen.getByText("Check badge").parentElement).toBe(screen.getByAltText("Krixi").parentElement);
  expect(screen.getByRole("button").getAttribute("aria-pressed")).toBe("false");
});
