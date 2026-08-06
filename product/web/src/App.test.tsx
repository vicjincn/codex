import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import App from "./App.js";

const mocks = vi.hoisted(() => ({
  approveRun: vi.fn(),
  emit: undefined as undefined | ((event: unknown) => void),
  listSkills: vi.fn(),
  startRun: vi.fn(),
  streamRunEvents: vi.fn(),
}));

vi.mock("./api.js", () => ({
  approveRun: mocks.approveRun,
  listSkills: mocks.listSkills,
  startRun: mocks.startRun,
}));

vi.mock("./run-stream.js", () => ({
  streamRunEvents: mocks.streamRunEvents,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listSkills.mockResolvedValue([]);
  mocks.startRun.mockResolvedValue({ runId: "run_01J0WEB" });
  mocks.streamRunEvents.mockImplementation((_runId, onEvent) => {
    mocks.emit = onEvent;
    return vi.fn();
  });
});

afterEach(() => {
  cleanup();
  mocks.emit = undefined;
});

test("selects a discovered fixture Skill by name without exposing its path", async () => {
  const user = userEvent.setup();
  mocks.listSkills.mockResolvedValue([
    {
      name: "research-demo",
      description: "Structure a short research brief.",
      enabled: true,
    },
  ]);
  render(<App />);

  await screen.findByRole("option", { name: "research-demo" });
  await user.selectOptions(screen.getByLabelText("Skill"), "research-demo");
  await user.type(screen.getByLabelText("Request"), "Research this topic.");
  await user.click(screen.getByRole("button", { name: "Run request" }));

  expect(mocks.startRun).toHaveBeenCalledWith({
    request: "Research this topic.",
    skillName: "research-demo",
  });
  expect(document.body.textContent).not.toContain("SKILL.md");
});

test("submits through the Gateway and renders a safe approval card", async () => {
  const user = userEvent.setup();
  render(<App />);

  await user.type(
    screen.getByLabelText("Request"),
    "Produce a concise research brief.",
  );
  await user.click(screen.getByRole("button", { name: "Run request" }));

  expect(mocks.startRun).toHaveBeenCalledWith({
    request: "Produce a concise research brief.",
  });

  act(() => {
    mocks.emit?.({
      type: "approval.requested",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-06T04:20:00.000Z",
      approvalId: "approval_01J0WEB",
      message: "Allow the requested local action to continue?",
    });
  });

  expect(screen.getByText("Approval needed")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Approve" }));
  expect(mocks.approveRun).toHaveBeenCalledWith(
    "run_01J0WEB",
    "approval_01J0WEB",
  );
});

test("coalesces consecutive assistant deltas into one readable ledger entry", async () => {
  const user = userEvent.setup();
  render(<App />);

  await user.type(screen.getByLabelText("Request"), "Stream a response.");
  await user.click(screen.getByRole("button", { name: "Run request" }));

  act(() => {
    mocks.emit?.({
      type: "assistant.delta",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-06T04:20:01.000Z",
      delta: "Question",
    });
    mocks.emit?.({
      type: "assistant.delta",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-06T04:20:02.000Z",
      delta: " and evidence",
    });
  });

  expect(screen.getByText("Question and evidence")).toBeTruthy();
});
