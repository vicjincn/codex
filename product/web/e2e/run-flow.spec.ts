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

test("streams a model reply through the local Gateway shell", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("发送消息").fill("继续这个分析。");
  await page.getByRole("button", { name: "发送" }).click();

  await expect(page.getByText("第 80 段：", { exact: false })).toBeVisible();
  const composer = await page.locator(".composer").boundingBox();
  expect(composer).not.toBeNull();
  expect(composer!.y + composer!.height).toBeLessThanOrEqual(
    page.viewportSize()!.height,
  );
  await expect(page.locator("body")).not.toContainText("thread_private");
});

test("keeps the composer visible when conversation history overflows", async ({
  page,
}) => {
  const conversations = Array.from({ length: 40 }, (_unused, index) => ({
    id: `conversation_${String(index).padStart(20, "0")}`,
    title: `历史对话 ${index + 1}`,
    createdAt: "2026-08-07T00:00:00.000Z",
    updatedAt: "2026-08-07T00:01:00.000Z",
  }));
  await page.route("**/api/conversations", async (route) => {
    await route.fulfill({ json: { conversations } });
  });

  await page.goto("/");
  await expect(page.getByText("历史对话 40", { exact: true })).toHaveCount(1);

  const layout = await page.evaluate(() => {
    const composer = document.querySelector(".composer");
    const conversationList = document.querySelector(".conversation-list");
    if (!composer || !conversationList) {
      throw new Error("Expected the composer and conversation list to render.");
    }
    return {
      composerBottom: composer.getBoundingClientRect().bottom,
      conversationListClientHeight: conversationList.clientHeight,
      conversationListScrollHeight: conversationList.scrollHeight,
      viewportHeight: window.innerHeight,
    };
  });

  expect(layout.composerBottom).toBeLessThanOrEqual(layout.viewportHeight);
  expect(layout.conversationListScrollHeight).toBeGreaterThan(
    layout.conversationListClientHeight,
  );
});
