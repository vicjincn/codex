import { expect, test } from "@playwright/test";

test("runs through the local Gateway approval flow", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("工作技能").selectOption("research-demo");
  await page
    .getByRole("textbox", { name: "任务说明" })
    .fill("Continue the research demo.");
  await page.getByRole("button", { name: "开始运行" }).click();

  await expect(page.getByText("需要批准")).toBeVisible();
  await page.getByRole("button", { name: "批准" }).click();

  await expect(page.getByText("已完成获批准的操作。")).toBeVisible();
  await expect(page.getByText("已完成", { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("thread_private");
});
