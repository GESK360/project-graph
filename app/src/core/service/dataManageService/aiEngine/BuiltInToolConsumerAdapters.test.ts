import { expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  definition: {
    name: "fixture_tool",
    description: "Fixture tool visible through every built-in consumer",
    inputSchema: { fixture: true },
  },
}));

vi.mock("@/core/service/dataManageService/aiEngine/AIObjectReferenceRegistry", () => ({
  AIObjectReferenceError: class AIObjectReferenceError extends Error {},
  AIObjectReferenceRegistry: class AIObjectReferenceRegistry {},
}));
vi.mock("zod/v4", () => ({ default: { toJSONSchema: (schema: unknown) => ({ schema }) } }));
vi.mock("./BuiltInToolRegistry", () => ({
  builtInToolCatalog: [fixture.definition],
  createLiveProjectBuiltInToolRuntimeHost: vi.fn(() => ({})),
  invokeBuiltInTool: vi.fn(),
}));

import { getBuiltInToolCliEntries } from "./BuiltInToolCliAdapter";

it("exposes the shared registry to the CLI", () => {
  expect(getBuiltInToolCliEntries()).toEqual([{
    name: fixture.definition.name,
    description: fixture.definition.description,
    inputSchema: { schema: fixture.definition.inputSchema },
  }]);
});
