import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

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
  vi.clearAllMocks();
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

test("keeps a local multi-turn conversation while the Gateway streams the next reply", async () => {
  const user = userEvent.setup();
  render(<App />);

  await user.type(screen.getByLabelText("发送消息"), "第一轮问题");
  await user.click(screen.getByRole("button", { name: "发送" }));

  expect(mocks.startRun).toHaveBeenCalledWith({ request: "第一轮问题" });
  act(() => {
    mocks.emit?.({
      type: "assistant.delta",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-07T04:00:00.000Z",
      delta: "第一轮回答",
    });
    mocks.emit?.({
      type: "run.completed",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-07T04:00:01.000Z",
      status: "completed",
    });
  });

  await user.type(screen.getByLabelText("发送消息"), "第二轮问题");
  await user.click(screen.getByRole("button", { name: "发送" }));

  expect(mocks.startRun).toHaveBeenLastCalledWith({
    request: "第二轮问题",
    history: [
      { role: "user", content: "第一轮问题" },
      { role: "assistant", content: "第一轮回答" },
    ],
  });
});

test("reveals the account menu from the lower-left profile control", async () => {
  const user = userEvent.setup();
  render(<App />);

  expect(screen.queryByRole("menu")).toBeNull();
  await user.click(screen.getByRole("button", { name: /Jinyunfei/ }));

  expect(screen.getByRole("menu")).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "用量" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "设置" })).toBeTruthy();
});

test("opens the right preview only after a conversational link is selected", async () => {
  const user = userEvent.setup();
  render(<App />);

  expect(screen.queryByLabelText("上下文预览")).toBeNull();
  await user.click(screen.getByRole("button", { name: "添加上下文" }));
  await user.type(
    screen.getByLabelText("链接地址"),
    "https://example.com/research",
  );
  await user.click(screen.getByRole("button", { name: "添加链接" }));
  await user.click(screen.getByRole("button", { name: "example.com" }));

  expect(screen.getByLabelText("上下文预览")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "example.com" })).toBeTruthy();
});

test("renders a safe approval action if the Codex runtime requests one", async () => {
  const user = userEvent.setup();
  render(<App />);

  await user.type(screen.getByLabelText("发送消息"), "继续执行");
  await user.click(screen.getByRole("button", { name: "发送" }));
  act(() => {
    mocks.emit?.({
      type: "approval.requested",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-07T04:00:00.000Z",
      approvalId: "approval_01J0WEB",
      message: "Allow the requested local action to continue?",
    });
  });

  await user.click(screen.getByRole("button", { name: "批准" }));
  expect(mocks.approveRun).toHaveBeenCalledWith(
    "run_01J0WEB",
    "approval_01J0WEB",
  );
});
