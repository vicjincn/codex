import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import App from "./App.js";

const nativeConversation = {
  id: "conversation_AuvBwtHS2XuBDKpZ0fRa",
  title: "研究计划",
  createdAt: "2026-08-07T00:00:00.000Z",
  updatedAt: "2026-08-07T00:01:00.000Z",
};

const mocks = vi.hoisted(() => ({
  approveRun: vi.fn(),
  archiveConversation: vi.fn(),
  emit: undefined as undefined | ((event: unknown) => void),
  interruptRun: vi.fn(),
  listConversations: vi.fn(),
  readConversation: vi.fn(),
  renameConversation: vi.fn(),
  startRun: vi.fn(),
  streamRunEvents: vi.fn(),
}));

vi.mock("./api.js", () => ({
  approveRun: mocks.approveRun,
  archiveConversation: mocks.archiveConversation,
  interruptRun: mocks.interruptRun,
  listConversations: mocks.listConversations,
  readConversation: mocks.readConversation,
  renameConversation: mocks.renameConversation,
  startRun: mocks.startRun,
}));

vi.mock("./run-stream.js", () => ({
  streamRunEvents: mocks.streamRunEvents,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listConversations.mockResolvedValue([]);
  mocks.readConversation.mockResolvedValue({
    ...nativeConversation,
    messages: [],
  });
  mocks.startRun.mockResolvedValue({
    runId: "run_01J0WEB",
    conversationId: nativeConversation.id,
  });
  mocks.streamRunEvents.mockImplementation((_runId, onEvent) => {
    mocks.emit = onEvent;
    return vi.fn();
  });
});

afterEach(() => {
  cleanup();
  mocks.emit = undefined;
});

test("creates a persisted Codex conversation and streams its first answer", async () => {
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

  expect(screen.getByText("第一轮回答")).toBeTruthy();
  expect(mocks.listConversations).toHaveBeenCalled();
});

test("reconciles the completed Codex turn when no live delta reaches the page", async () => {
  const user = userEvent.setup();
  mocks.readConversation.mockResolvedValue({
    ...nativeConversation,
    messages: [
      { role: "user", content: "第一轮问题" },
      { role: "assistant", content: "已从 Codex 历史同步回答。" },
    ],
  });
  render(<App />);

  await user.type(screen.getByLabelText("发送消息"), "第一轮问题");
  await user.click(screen.getByRole("button", { name: "发送" }));
  act(() => {
    mocks.emit?.({
      type: "run.completed",
      runId: "run_01J0WEB",
      occurredAt: "2026-08-07T04:00:01.000Z",
      status: "completed",
    });
  });

  await waitFor(() => {
    expect(screen.getByText("已从 Codex 历史同步回答。")).toBeTruthy();
  });
  expect(mocks.readConversation).toHaveBeenCalledWith(nativeConversation.id);
});

test("loads a Codex thread from the Gateway and resumes it without browser history", async () => {
  const user = userEvent.setup();
  mocks.listConversations.mockResolvedValue([nativeConversation]);
  mocks.readConversation.mockResolvedValue({
    ...nativeConversation,
    messages: [
      { role: "user", content: "第一轮问题" },
      { role: "assistant", content: "第一轮回答" },
    ],
  });
  render(<App />);

  const list = await screen.findByRole("navigation", { name: "项目对话" });
  await user.click(within(list).getByRole("button", { name: /研究计划/ }));
  expect(mocks.readConversation).toHaveBeenCalledWith(nativeConversation.id);
  expect(screen.getByText("第一轮回答")).toBeTruthy();

  await user.type(screen.getByLabelText("发送消息"), "第二轮问题");
  await user.click(screen.getByRole("button", { name: "发送" }));
  expect(mocks.startRun).toHaveBeenLastCalledWith({
    request: "第二轮问题",
    conversationId: nativeConversation.id,
  });
});

test("renames and archives the selected native Codex conversation", async () => {
  const user = userEvent.setup();
  mocks.listConversations.mockResolvedValue([nativeConversation]);
  render(<App />);

  await user.click(await screen.findByRole("button", { name: /研究计划/ }));
  await user.click(screen.getByRole("button", { name: "更多操作" }));
  await user.click(screen.getByRole("menuitem", { name: "重命名" }));
  await user.clear(screen.getByLabelText("对话标题"));
  await user.type(screen.getByLabelText("对话标题"), "周五研究会");
  await user.keyboard("{Enter}");

  expect(mocks.renameConversation).toHaveBeenCalledWith(
    nativeConversation.id,
    "周五研究会",
  );
  await user.click(screen.getByRole("button", { name: "更多操作" }));
  await user.click(screen.getByRole("menuitem", { name: "归档对话" }));
  await user.click(screen.getByRole("menuitem", { name: "确认归档" }));
  expect(mocks.archiveConversation).toHaveBeenCalledWith(nativeConversation.id);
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

test("forwards approval and interrupt controls to the active Codex run", async () => {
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
  await user.click(screen.getByRole("button", { name: "停止生成" }));
  expect(mocks.interruptRun).toHaveBeenCalledWith("run_01J0WEB");
});
