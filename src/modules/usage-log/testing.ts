import { vi } from "vitest";
import * as repository from "./repository.js";

export function failNextRequestRecord() {
  vi.spyOn(repository, "recordRequest").mockRejectedValueOnce(new Error("boom"));
}
