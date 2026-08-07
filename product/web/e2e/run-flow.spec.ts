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

  await expect(
    page.getByText("已收到你的请求。", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText("thread_private");
});
