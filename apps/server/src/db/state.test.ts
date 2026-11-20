import { describe, expect, it } from "vitest";
import { getState, setState } from "./state.js";

describe("app_state KV", () => {
  it("returns null for unknown keys, stores and overwrites", () => {
    expect(getState("state-test")).toBeNull();
    setState("state-test", "first");
    expect(getState("state-test")).toBe("first");
    setState("state-test", "second");
    expect(getState("state-test")).toBe("second");
  });
});
