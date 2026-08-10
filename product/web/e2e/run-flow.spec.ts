import { expect, test } from "@playwright/test";

test("keeps the chat context hidden until a conversational link is selected", async ({
  page,
}) => {
  await page.goto("/");

  await expect(
    page.getByRole("complementary", { name: "上下文预览" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "添加上下文" }).click();
  await page.getByLabel("链接地址").fill("https://example.com/research-brief");
  await page.getByRole("button", { name: "添加链接" }).click();
  await page.getByRole("button", { name: "example.com" }).click();

  await expect(
    page.getByRole("complementary", { name: "上下文预览" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "example.com" }),
  ).toBeVisible();
});

test("browses, edits, and reviews the selected project workspace", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "打开项目工作区" }).click();
  const pane = page.getByRole("complementary", { name: "项目文件与变更" });
  await expect(pane).toBeVisible();
  await page.getByRole("button", { name: "打开文件 README.md" }).click();
  const editor = page.getByRole("textbox", { name: "编辑 README.md" });
  await expect(editor).toHaveValue("# EWS-runtime\n");
  await editor.fill("# EWS Workbench\n");
  await page.getByRole("button", { name: "保存 README.md" }).click();
  await expect(page.getByText("已保存")).toBeVisible();

  await page.getByRole("tab", { name: "工件" }).click();
  await expect(
    page.getByRole("button", { name: "预览工件 README.md" }),
  ).toBeVisible();

  await page.getByRole("tab", { name: "Changes" }).click();
  await expect(page.getByLabel("当前 Git 分支")).toHaveText("main");
  await expect(page.getByText("+# EWS-runtime")).toBeVisible();
  await page.getByText("Git 操作").click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "暂存当前文件" }).click();
  await expect(
    page.getByRole("region", { name: "Git 操作输出" }),
  ).toContainText("已暂存 1 个文件");
  await page.getByLabel("提交说明").fill("update workbench");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "提交", exact: true }).click();
  await expect(page.getByRole("region", { name: "提交前审阅" })).toBeVisible();
  await page.getByRole("button", { name: "确认提交" }).click();
  await expect(
    page.getByRole("region", { name: "Git 操作输出" }),
  ).toContainText("0123456789ab");

  await page.getByRole("button", { name: "关闭工作区" }).click();
  await expect(pane).toHaveCount(0);
  await expect(page.getByLabel("发送消息")).toBeVisible();
});

test("streams a model reply through the local Gateway shell", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("发送消息").fill("继续这个分析。");
  await page.getByRole("button", { name: "发送" }).click();

  await expect(page.getByRole("region", { name: "任务计划" })).toContainText(
    "任务：汇总结果",
  );
  await expect(page.getByRole("region", { name: "执行过程" })).toContainText(
    "搜索完成",
  );
  await expect(page.getByText("pnpm --filter @ews/web test")).toBeVisible();
  await expect(page.getByText("/workspace/EWS-Codex")).toBeVisible();
  await expect(page.getByText("退出码 0")).toBeVisible();
  await expect(page.getByText("1.3 秒")).toBeVisible();
  await expect(page.getByText("修改 · product/web/src/App.tsx")).toBeVisible();
  await page.getByText("终端输出").click();
  await expect(page.getByText("PASS product/web")).toBeVisible();
  await expect(page.getByRole("region", { name: "需要批准" })).toContainText(
    "额外能力",
  );
  await page.getByRole("button", { name: "批准" }).click();
  await expect(page.getByRole("region", { name: "审批记录" })).toContainText(
    "已允许一次",
  );
  await expect(page.getByText("第 80 段：", { exact: false })).toBeVisible();
  const composer = await page.locator(".composer").boundingBox();
  expect(composer).not.toBeNull();
  expect(composer!.y + composer!.height).toBeLessThanOrEqual(
    page.viewportSize()!.height,
  );
  await expect(page.locator("body")).not.toContainText("thread_private");

  await page.reload();
  await expect(page.getByText("第 80 段：", { exact: false })).toBeVisible();
  await expect(
    page.locator(".chat-message.user").getByText("继续这个分析。", {
      exact: true,
    }),
  ).toBeVisible();
});

test("keeps the composer visible when conversation history overflows", async ({
  page,
}) => {
  const conversations = Array.from({ length: 40 }, (_unused, index) => ({
    id: `conversation_${String(index).padStart(20, "0")}`,
    title: `历史对话 ${index + 1}`,
    createdAt: "2026-08-07T00:00:00.000Z",
    updatedAt: "2026-08-07T00:01:00.000Z",
    cwd: "/workspace/EWS-Codex",
    modelProvider: "ews_chat_bridge",
    status: "completed",
  }));
  await page.route(
    "**/api/projects/project_repository/conversations",
    async (route) => {
      await route.fulfill({ json: { conversations } });
    },
  );

  await page.goto("/");
  await expect(page.getByText("历史对话 40", { exact: true })).toHaveCount(1);

  const layout = await page.evaluate(() => {
    const composer = document.querySelector(".composer");
    const projectScroll = document.querySelector(".project-scroll");
    if (!composer || !projectScroll) {
      throw new Error("Expected the composer and conversation list to render.");
    }
    return {
      composerBottom: composer.getBoundingClientRect().bottom,
      conversationListClientHeight: projectScroll.clientHeight,
      conversationListScrollHeight: projectScroll.scrollHeight,
      viewportHeight: window.innerHeight,
    };
  });

  expect(layout.composerBottom).toBeLessThanOrEqual(layout.viewportHeight);
  expect(layout.conversationListScrollHeight).toBeGreaterThan(
    layout.conversationListClientHeight,
  );
});

test("keeps the header and composer usable on a narrow window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/");

  await expect(page.getByRole("button", { name: "新建对话" })).toBeVisible();
  await expect(page.getByLabel("发送消息")).toBeVisible();
  const layout = await page.evaluate(() => {
    const header = document.querySelector(".stage-header");
    const composer = document.querySelector(".composer");
    if (!header || !composer) throw new Error("Expected fixed chat controls");
    return {
      headerTop: header.getBoundingClientRect().top,
      composerBottom: composer.getBoundingClientRect().bottom,
      viewportHeight: window.innerHeight,
      bodyScrollWidth: document.body.scrollWidth,
      viewportWidth: window.innerWidth,
    };
  });
  expect(layout.headerTop).toBeGreaterThanOrEqual(0);
  expect(layout.composerBottom).toBeLessThanOrEqual(layout.viewportHeight);
  expect(layout.bodyScrollWidth).toBeLessThanOrEqual(layout.viewportWidth);

  await page.getByRole("button", { name: "打开项目工作区" }).click();
  const pane = page.getByRole("complementary", { name: "项目文件与变更" });
  await expect(pane).toBeVisible();
  const paneBox = await pane.boundingBox();
  expect(paneBox).not.toBeNull();
  expect(paneBox!.width).toBeLessThanOrEqual(320);
  await page.getByRole("button", { name: "关闭工作区" }).click();
  await expect(page.getByLabel("发送消息")).toBeVisible();
});
