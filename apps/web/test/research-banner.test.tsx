import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RESEARCH_BANNER } from "@rpi/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { defaults, fakeApi, makePayload } from "./fixtures";

const researchApi = () =>
  fakeApi(undefined, {
    getDefaults: async () => ({ ...defaults, localOnly: true, research: true }),
  });

describe("TC-ATK-004 the research banner in the UI and in exports", () => {
  const created: Blob[] = [];
  beforeEach(() => {
    created.length = 0;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      created.push(blob);
      return "blob:export";
    });
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => vi.restoreAllMocks());

  it("shows the banner as text in a landmark on the query screen and the compare screen", async () => {
    const user = userEvent.setup();
    render(<App api={researchApi()} />);
    const banner = await screen.findByRole("region", { name: "Research mode" });
    expect(banner).toHaveTextContent(RESEARCH_BANNER);
    await user.click(screen.getByRole("button", { name: "Compare" }));
    expect(screen.getByRole("region", { name: "Research mode" })).toHaveTextContent(
      RESEARCH_BANNER,
    );
  });

  it("shows no banner when research mode is off", async () => {
    render(<App api={fakeApi()} />);
    await screen.findByRole("textbox", { name: /query/i });
    expect(screen.queryByRole("region", { name: "Research mode" })).not.toBeInTheDocument();
    expect(screen.queryByText(RESEARCH_BANNER)).not.toBeInTheDocument();
  });

  it("stamps the banner into an exported run in research mode, and only then", async () => {
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const user = userEvent.setup();
    const { unmount } = render(<App api={researchApi()} />);
    await screen.findByRole("region", { name: "Research mode" });
    await user.type(screen.getByRole("textbox", { name: /query/i }), "refunds{Enter}");
    await user.click(await screen.findByRole("button", { name: "Export" }));
    await user.click(
      within(screen.getByRole("dialog", { name: "Export inspection" })).getByRole("button", {
        name: "Download JSON",
      }),
    );
    expect(JSON.parse(await created[0]!.text())).toEqual({
      ...makePayload(),
      research: RESEARCH_BANNER,
    });
    unmount();

    render(<App api={fakeApi()} />);
    await user.type(await screen.findByRole("textbox", { name: /query/i }), "refunds{Enter}");
    await user.click(await screen.findByRole("button", { name: "Export" }));
    await user.click(
      within(screen.getByRole("dialog", { name: "Export inspection" })).getByRole("button", {
        name: "Download JSON",
      }),
    );
    expect(JSON.parse(await created[1]!.text())).not.toHaveProperty("research");
  });
});
