import { describe, expect, it } from "vitest";
import { notifications } from "./notifications.svelte";

describe("notifications", () => {
  it("adds a timed toast with its own id for each problem, and removes one when dismissed", () => {
    notifications.notify({ variant: "error", title: "Couldn't play a", message: "unsupported file" });
    notifications.notify({ variant: "warning", title: "Damaged audio", message: "3 packets skipped" });

    const [first, second] = notifications.items;
    expect(first).toMatchObject({ variant: "error", title: "Couldn't play a", message: "unsupported file", timeout: 10000 });
    expect(first.id).not.toBe(second.id);

    notifications.dismiss(first.id);
    expect(notifications.items.map(({ id }) => id)).toEqual([second.id]);
    notifications.dismiss(second.id);
    expect(notifications.items).toEqual([]);
  });

  it("runs a toast's onDismiss once when it is removed", () => {
    let dismissals = 0;
    notifications.notify({
      variant: "info",
      title: "Update available",
      message: "0.2.0",
      onDismiss: () => (dismissals += 1),
    });

    const [toast] = notifications.items;
    expect(toast).toMatchObject({ timeout: 10000, dismissible: true });

    notifications.dismiss(toast.id);
    notifications.dismiss(toast.id);
    expect(dismissals).toBe(1);
    expect(notifications.items).toEqual([]);
  });

  it("shows one toast per key at a time, and another once it is dismissed", () => {
    notifications.notify({ variant: "error", title: "Couldn't play a", message: "read error", key: "file-error" });
    notifications.notify({ variant: "error", title: "Couldn't play b", message: "read error", key: "file-error" });
    notifications.notify({ variant: "warning", title: "c is damaged", message: "2 packets", key: "file-damaged" });

    expect(notifications.items.map(({ title }) => title)).toEqual(["Couldn't play a", "c is damaged"]);

    notifications.items.forEach(({ id }) => notifications.dismiss(id));
    notifications.notify({ variant: "error", title: "Couldn't play d", message: "read error", key: "file-error" });
    expect(notifications.items.map(({ title }) => title)).toEqual(["Couldn't play d"]);
    notifications.dismiss(notifications.items[0].id);
  });
});
