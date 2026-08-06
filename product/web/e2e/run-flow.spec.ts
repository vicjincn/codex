import { expect, test } from "@playwright/test";

test("runs through the local Gateway approval flow", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Skill").selectOption("research-demo");
  await page
    .getByRole("textbox", { name: "Request" })
    .fill("Continue the research demo.");
  await page.getByRole("button", { name: "Run request" }).click();

  await expect(page.getByText("Approval needed")).toBeVisible();
  await page.getByRole("button", { name: "Approve" }).click();

  await expect(page.getByText("The approved action completed.")).toBeVisible();
  await expect(page.getByText("Completed", { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("thread_private");
});
