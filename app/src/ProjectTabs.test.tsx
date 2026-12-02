// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Tab } from "./core/Tab";

const settingsRef = vi.hoisted(() => ({
  protectingPrivacy: false,
  tabWidthMode: "maxWidth" as "auto" | "maxWidth" | "fixed",
  tabMaxWidth: 200,
  tabFixedWidth: 160,
  tabMinWidth: 80,
}));

vi.mock("./core/service/Settings", () => ({
  Settings: {
    get protectingPrivacy() {
      return settingsRef.protectingPrivacy;
    },
    watch: vi.fn(() => () => {}),
    use: (key: keyof typeof settingsRef) => [settingsRef[key], vi.fn()],
  },
}));

vi.mock("./core/service/feedbackService/SoundService", () => ({
  SoundService: { play: { mouseClickButton: vi.fn(), mouseEnterButton: vi.fn(), cuttingLineRelease: vi.fn() } },
}));

vi.mock("./components/tab-context-menu", () => ({
  default: ({ children }: { children: React.ReactElement }) => children,
}));

vi.mock("./state", async () => {
  const { atom } = await import("jotai");
  return {
    activeResourceTabAtom: atom(undefined),
  };
});

import { ProjectTabs } from "./ProjectTabs";

class MockTab extends Tab {
  private readonly _title: string;

  constructor(title: string) {
    super({});
    this._title = title;
  }

  override get title() {
    return this._title;
  }

  getComponent() {
    return () => null;
  }
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  settingsRef.protectingPrivacy = false;
  settingsRef.tabWidthMode = "maxWidth";
  settingsRef.tabMaxWidth = 200;
  settingsRef.tabFixedWidth = 160;
  settingsRef.tabMinWidth = 80;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("ProjectTabs", () => {
  it("applies maxWidth, fixed, and auto tab width modes from settings", async () => {
    const tab = new MockTab("非常非常长的测试标签页标题用于验证截断与宽度限制");

    await act(async () =>
      root.render(
        <ProjectTabs
          groupId="main"
          tabs={[tab]}
          activeTab={tab}
          onTabClick={vi.fn()}
          onTabClose={vi.fn()}
          isClassroomMode={false}
        />,
      ),
    );
    let button = container.querySelector<HTMLButtonElement>(`[data-pg-docked-tab-id="${tab.id}"]`)!;
    expect(button.style.maxWidth).toBe("200px");
    expect(button.style.minWidth).toBe("80px");
    expect(button.title).toBe(tab.title);
    expect(button.querySelector("span.truncate")?.textContent).toBe(tab.title);

    settingsRef.tabWidthMode = "fixed";
    settingsRef.tabFixedWidth = 140;
    await act(async () =>
      root.render(
        <ProjectTabs
          groupId="main"
          tabs={[tab]}
          activeTab={tab}
          onTabClick={vi.fn()}
          onTabClose={vi.fn()}
          isClassroomMode={false}
        />,
      ),
    );
    button = container.querySelector<HTMLButtonElement>(`[data-pg-docked-tab-id="${tab.id}"]`)!;
    expect(button.style.width).toBe("140px");
    expect(button.style.maxWidth).toBe("");

    settingsRef.tabWidthMode = "auto";
    settingsRef.tabMinWidth = 96;
    await act(async () =>
      root.render(
        <ProjectTabs
          groupId="main"
          tabs={[tab]}
          activeTab={tab}
          onTabClick={vi.fn()}
          onTabClose={vi.fn()}
          isClassroomMode={false}
        />,
      ),
    );
    button = container.querySelector<HTMLButtonElement>(`[data-pg-docked-tab-id="${tab.id}"]`)!;
    expect(button.style.minWidth).toBe("96px");
    expect(button.style.width).toBe("");
    expect(button.style.maxWidth).toBe("");
  });
});
