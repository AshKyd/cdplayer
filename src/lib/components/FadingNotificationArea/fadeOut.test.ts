import { describe, expect, it, vi } from "vitest";
import { fadeOut } from "./fadeOut";

/** Just enough of an `Element` for `fadeOut`: `animate` returns an animation whose `finished` is given. */
const fakeElement = (finished: Promise<unknown>) => {
  const animate = vi.fn(() => ({ finished }));
  return { element: { animate } as unknown as Element, animate };
};

describe("fadeOut", () => {
  it("resolves straight away when there is no element", async () => {
    await expect(fadeOut(null)).resolves.toBeUndefined();
  });

  it("animates opacity to 0 and resolves when the fade ends", async () => {
    const { element, animate } = fakeElement(Promise.resolve());
    await expect(fadeOut(element, 150)).resolves.toBeUndefined();
    expect(animate).toHaveBeenCalledWith([{ opacity: 1 }, { opacity: 0 }], expect.objectContaining({ duration: 150 }));
  });

  it("treats a cancelled fade as finished", async () => {
    const { element } = fakeElement(Promise.reject(new DOMException("cancelled", "AbortError")));
    await expect(fadeOut(element)).resolves.toBeUndefined();
  });
});
