const { chromium } = require("playwright"), assert = require("assert/strict");
(async () => {
  const b = await chromium.launch({ channel: "chrome" });
  try {
    for (const width of [375, 412, 1366]) {
      const page = await b.newPage({
        viewport: { width, height: 800 },
        isMobile: width < 500,
        serviceWorkers: "block",
      });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(4000);
      let active = false, tests = 0;
      await page.addInitScript(() => {
        let sub = null;
        const pushManager = {
          getSubscription: async () => sub,
          subscribe: async (opts) => {
            if (opts.applicationServerKey.length !== 65) {
              throw Error("key length");
            }
            return sub = {
              endpoint: "test",
              unsubscribe: async () => {
                sub = null;
              },
            };
          },
        };
        Object.defineProperty(navigator, "serviceWorker", {
          value: {
            register: async () => ({ pushManager }),
            ready: Promise.resolve({ pushManager }),
          },
        });
        window.Notification = {
          permission: "default",
          requestPermission: async () => Notification.permission = "granted",
        };
        window.PushManager = class {};
      });
      await page.route("**/*", (r) => {
        const u = new URL(r.request().url());
        if (
          u.host === "example.org" &&
          ["/", "/calendar-push.js", "/web-reminders.js", "/install-app.js"]
            .includes(u.pathname)
        ) {
          return r.fulfill({
            path: u.pathname === "/" ? "index.html" : u.pathname.slice(1),
          });
        }
        let json = { success: true };
        if (u.pathname.endsWith("calendar_settings")) {
          json = [{ key: "web_reminder", value: [30] }];
        }
        if (u.pathname.endsWith("calendar_tasks")) {
          json = [{
            id: "id1",
            title: "meeting",
            start_time: "09:00",
            end_time: "10:00",
            start_date: "2026-12-21",
            end_date: "2026-12-21",
          }];
        }
        if (r.request().method() === "POST") {
          const { action } = r.request().postDataJSON();
          if (action === "key") json.publicKey = "B" + "A".repeat(86);
          if (action === "subscribe") active = true;
          if (action === "unsubscribe") active = false;
          if (action === "test") tests++;
          if (action === "push-report") {
            json = {
              success: true,
              history: [{
                title: "meeting",
                status: "sent",
                attempted_at: new Date().toISOString(),
              }],
              count: 2,
            };
          }
          json.active = active;
        }
        return r.fulfill({ json });
      });
      await page.goto("https://example.org/");
      await page.click("#pushOpen");
      await page.click("#pushToggle");
      await page.click("#pushTest");
      await page.waitForFunction(() =>
        !document.querySelector("#pushTest").disabled
      );
      assert.equal(active, true);
      assert.equal(tests, 1);
      assert.ok(
        await page.locator("dialog").evaluate((el) =>
          el.getBoundingClientRect().right <= innerWidth
        ),
      );
      await page.click("#pushClose");
      await page.click("#pushOpen");
      await page.waitForSelector("#pushTest");
      await page.click("#pushToggle");
      await page.waitForSelector("#pushTest", { state: "hidden" });
      assert.equal(active, false);
      await page.click("#pushClose");
      await page.evaluate(() => {
        adminUnlocked = true;
        openAdminPanel();
      });
      await page.waitForSelector("#pushHistory p");
      await page.goto("https://example.org/?appointment=id1&date=2026-12-21");
      await page.waitForSelector("#summaryTitle");
      assert.equal(await page.innerText("#summaryTitle"), "meeting");
      assert.deepEqual(errors, []);
      console.log(width, "passed");
      await page.close();
    }
  } finally {
    await b.close();
  }
})();
