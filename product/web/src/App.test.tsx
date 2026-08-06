import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

import App from "./App.js";

const mocks = vi.hoisted(() => ({
  approveRun: vi.fn(),
  emit: undefined as undefined | ((event: unknown) => void),
  startRun: vi.fn(),
  streamRunEvents: vi.fn(),
}));

vi.mock("./api.js", () => ({
  approveRun: mocks.approveRun,
  startRun: mocks.startRun,
}));

vi.mock("./run-stream.js", () => ({
  streamRunEvents: mocks.streamRunEvents,
}));

beforeEach(() => {
  mocks.startRun.mockResolvedValue({ runId: "run_01J0WEB" });
  mocks.streamRunEvents.mockImplementation((_runId, onEvent) => {
    mocks.emit = onEvent;
    return vi.fn();
  });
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
