import os

from playwright.sync_api import sync_playwright


base_url = os.environ.get("EWS_SMOKE_BASE_URL", "http://127.0.0.1:15174")
screenshot = os.environ.get(
    "EWS_SMOKE_SCREENSHOT", "/tmp/ews-runtime-browser-smoke.png"
)
mode = os.environ.get("EWS_SMOKE_MODE", "mock")

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True)
    page = browser.new_page(viewport={"width": 1365, "height": 900})
    page.goto(base_url)
    page.wait_for_load_state("networkidle")
    if mode == "production":
        page.locator(".account-trigger").click()
        page.get_by_role("menuitem", name="帮助与反馈").click()
        page.get_by_role("dialog", name="EWS-runtime 设置").wait_for()
        page.get_by_text("current-fork-release", exact=True).wait_for()
        page.get_by_text("ews_chat_bridge", exact=True).wait_for()
    else:
        page.get_by_label("发送消息").fill("执行浏览器烟测")
        page.get_by_role("button", name="发送", exact=True).click()
        page.get_by_role("region", name="任务计划").wait_for()
        page.get_by_text("终端输出", exact=True).click()
        page.get_by_text("PASS product/web", exact=True).wait_for()
        page.get_by_role("region", name="需要批准").wait_for()
        page.get_by_role("button", name="批准", exact=True).click()
        page.get_by_text("第 80 段：", exact=False).wait_for()
    page.screenshot(path=screenshot, full_page=True)
    assert "thread_private" not in page.locator("body").inner_text()
    assert "HY3-Ioa" in page.locator("body").inner_text()
    browser.close()
