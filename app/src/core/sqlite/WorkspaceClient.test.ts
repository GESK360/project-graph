import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { WorkspaceClient } from "./WorkspaceClient";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));

it("shares a pending workspace open and releases it on failure without conflating different roots", async () => {
  const ipc = vi.mocked(invoke);
  ipc.mockRejectedValueOnce(new Error("busy")).mockResolvedValueOnce("second").mockResolvedValueOnce("retry");
  const first = WorkspaceClient.openWorkspace("one");
  const same = WorkspaceClient.openWorkspace("one");
  const other = WorkspaceClient.openWorkspace("two");
  expect(ipc).toHaveBeenCalledTimes(2);
  await expect(first).rejects.toThrow("busy");
  await expect(same).rejects.toThrow("busy");
  await expect(other).resolves.toBe("second");
  await expect(WorkspaceClient.openWorkspace("one")).resolves.toBe("retry");
  expect(ipc).toHaveBeenCalledTimes(3);
});
