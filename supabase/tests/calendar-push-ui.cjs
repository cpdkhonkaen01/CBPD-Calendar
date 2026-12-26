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
      let active = false, tests = 0, activated = false, passwordChanged = false, recovered = false;
      let personalTask;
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
          ["/", "/calendar-push.js", "/web-reminders.js", "/install-app.js",
            "/workspace/", "/workspace/session.js", "/workspace/workspace.js", "/workspace/board.js",
            "/workspace/agenda.js", "/workspace/projects.js", "/workspace/productivity.js", "/workspace/report-export.js",
            "/workspace/team.js", "/workspace/workspace.css"]
            .includes(u.pathname)
        ) {
          return r.fulfill({
            path: u.pathname === "/" ? "index.html" :
              u.pathname === "/workspace/" ? "workspace/index.html" : u.pathname.slice(1),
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
          if (u.pathname.endsWith("/workspace")) {
            if (action === "directory") json.people = [{ id: "staff", display_name: "เจ้าหน้าที่ทดสอบ" }];
            if (action === "activate") {
              assert.equal(r.request().postDataJSON().code, "001234");
              activated = true;
            }
            if (action === "login") {
              assert.ok(activated);
              json.session = { access_token: "test-session", refresh_token: "test-refresh", expires_in: 3600 };
            }
            if (action === "change-password") {
              assert.equal(r.request().postDataJSON().currentPassword, "A1b!2");
              assert.equal(r.request().postDataJSON().password, "C1d!2");
              passwordChanged = true;
            }
            if (action === "recover") {
              assert.equal(r.request().postDataJSON().code, "000450");
              assert.equal(r.request().postDataJSON().password, "E1f!2");
              recovered = true;
            }
            if (action === "me") json.person = { id: "staff", display_name: "เจ้าหน้าที่ทดสอบ", role: "member" };
            if (action === "dashboard") {
              json.group = { today: "2026-12-21", tomorrow: "2026-12-22", today_count: 1, tomorrow_count: 0,
                appointments: [{ id: "id1", title: "งานกลุ่มจำลอง", start_date: "2026-12-21", end_date: "2026-12-21" }] };
              json.counts = { open: personalTask ? 1 : 0, overdue: 0, done: 0 };
            }
            if (action === "tasks") json.tasks = personalTask ? [personalTask] : [];
            if (action === "agenda") Object.assign(json, {
              personal: [], tasks: [], holidays: [], group: [],
            });
            if (action === "plan-list") json.items = [];
            if (action === "project-list") json.items = [];
            if (action === "note-list") json.notes = [];
            if (action === "notification-list") Object.assign(json, { unread: 1, items: [] });
            if (action === "team-list") Object.assign(json, { tasks: [], manager: false });
            if (action === "performance-report") Object.assign(json, { from: "2026-10-01", to: "2027-09-30",
              person: "เจ้าหน้าที่ทดสอบ", projects: [], total: 0, overdue: 0, done: 0, assigned: 0, open: 0,
              groupCount: 0, with_deadline: 0, kpis: 0, kpis_achieved: 0 });
            if (action === "task-create") personalTask = r.request().postDataJSON();
            if (action === "task-status") personalTask.status = r.request().postDataJSON().status;
            if (action === "task-archive") personalTask = undefined;
          }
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
      await page.goto("https://example.org/workspace/#setup=" + "a".repeat(64) + "&person=staff");
      await page.getByText("ตั้งรหัสผ่านสำหรับบัญชีผู้ดูแลคนแรก").waitFor();
      assert.equal(new URL(page.url()).hash, "");
      assert.equal(await page.isDisabled("#person"), true);
      assert.equal(await page.getAttribute("#activation-code", "maxlength"), "5");
      await page.fill("#activation-code", "Z9bty");
      await page.fill("#password", "A1b!2");
      await page.fill("#confirmation", "A1b!2");
      assert.equal(await page.locator("#account-form").evaluate(el => el.checkValidity()), true);
      await page.goto("https://example.org/");
      const workspaceLink = page.getByRole("link", { name: "พื้นที่ของฉัน" });
      assert.ok(await workspaceLink.isVisible());
      const linkBox = await workspaceLink.boundingBox();
      assert.ok(linkBox.x >= 0 && linkBox.x + linkBox.width <= width);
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
        workspaceClient.saveSession({ access_token: "test-session", refresh_token: "test-refresh", expires_in: 3600 }, false);
        adminUnlocked = true;
        openAdminPanel();
      });
      await page.waitForSelector("#pushHistory p");
      await page.goto("https://example.org/?appointment=id1&date=2026-12-21");
      await page.waitForSelector("#summaryTitle");
      assert.equal(await page.innerText("#summaryTitle"), "meeting");
      assert.equal(new URL(page.url()).pathname, "/");
      await page.evaluate(() => workspaceClient.clearSession());
      await page.click("#btnEditTask");
      await page.waitForURL("**/workspace/?next=%2F");
      await page.click("#activation-mode");
      await page.selectOption("#person", "staff");
      await page.fill("#activation-code", "001234");
      await page.fill("#password", "A1b!");
      await page.fill("#confirmation", "A1b!");
      await page.click("#submit-account");
      assert.equal(await page.locator("#password").evaluate(el => el.validity.tooShort), true);
      assert.equal(activated, false);
      await page.fill("#password", "A1b!2");
      await page.fill("#confirmation", "A1b!2");
      await page.click("#submit-account");
      await page.waitForURL("https://example.org/");
      assert.equal(activated, true);
      assert.equal(await page.evaluate(() => workspaceClient.hasSession()), true);
      await page.getByRole("link", { name: "พื้นที่ของฉัน" }).click();
      await page.fill("#current-password", "A1b!2");
      await page.fill("#new-password", "C1d!2");
      await page.fill("#repeat-password", "Wrong Confirmation 123!");
      await page.click("#save-password");
      await page.getByText("รหัสผ่านใหม่ทั้งสองช่องต้องตรงกัน").waitFor();
      assert.equal(passwordChanged, false);
      await page.fill("#repeat-password", "C1d!2");
      await page.click("#save-password");
      await page.getByText("เปลี่ยนรหัสผ่านแล้ว กรุณาเข้าสู่ระบบอีกครั้ง").waitFor();
      assert.equal(await page.evaluate(() => workspaceClient.hasSession()), false);
      await page.click("#recovery-mode");
      await page.selectOption("#person", "staff");
      await page.fill("#activation-code", "000450");
      await page.fill("#password", "E1f!2");
      await page.fill("#confirmation", "E1f!2");
      await page.click("#submit-account");
      await page.locator("#account-name").waitFor();
      assert.equal(passwordChanged, true);
      assert.equal(recovered, true);
      assert.equal(await page.evaluate(() => workspaceClient.hasSession()), true);
      await page.getByRole("link", { name: "งานกลุ่มจำลอง" }).waitFor();
      await page.click("#nav-calendar");
      await page.locator(".agenda-grid").waitFor();
      assert.equal(await page.locator(".agenda-day").count(), 42);
      assert.ok(await page.locator("#calendar-content").evaluate(el => el.scrollWidth <= el.clientWidth));
      await page.click("#event-add");
      await page.locator("#event-form").waitFor();
      await page.click("#event-cancel");
      await page.click("#nav-planner");
      await page.getByText("ยังไม่มีรายการในแผนวันนี้").waitFor();
      await page.click("#plan-add");
      await page.locator("#plan-form").waitFor();
      await page.click("#plan-cancel");
      await page.click("#nav-projects");
      await page.getByText("ยังไม่มีโครงการในรายการนี้").waitFor();
      await page.click("#project-add");
      await page.locator("#project-form input[name=title]").fill("โครงการทดสอบ");
      assert.equal(await page.locator("#project-form").evaluate(el => el.checkValidity()), true);
      await page.click("#project-cancel");
      await page.click("#nav-notes");
      await page.getByText("ยังไม่มีบันทึกในรายการนี้").waitFor();
      await page.click("#note-add");
      await page.fill("#note-content", "บันทึกทดสอบ");
      await page.evaluate(() => document.querySelector("#note-content").select());
      await page.click("[data-note-format=bold]");
      assert.equal(await page.inputValue("#note-content"), "**บันทึกทดสอบ**");
      await page.click("#nav-notifications");
      await page.getByText("ไม่มีการแจ้งเตือนในรายการนี้").waitFor();
      await page.click("#nav-team");
      await page.getByText("ยังไม่มีงานที่มอบหมาย").waitFor();
      assert.equal(await page.locator("#team-add").isVisible(), false);
      await page.click("#nav-performance");
      await page.getByRole("button", { name: "ดาวน์โหลด Excel" }).waitFor();
      const excelPromise = page.waitForEvent("download");
      await page.click("#performance-excel");
      assert.match((await excelPromise).suggestedFilename(), /\.xlsx$/);
      await page.click("#nav-tasks");
      await page.click("#task-add");
      await page.fill("#task-title", "งานส่วนตัวทดสอบ");
      await page.click("#task-save");
      await page.getByText("งานส่วนตัวทดสอบ", { exact: true }).waitFor();
      await page.selectOption("#task-view", "kanban");
      await page.getByLabel("สถานะของ งานส่วนตัวทดสอบ").selectOption("doing");
      await page.getByText("อัปเดตสถานะงานแล้ว").waitFor();
      assert.equal(personalTask.status, "doing");
      page.once("dialog", dialog => dialog.accept());
      await page.getByRole("button", { name: "ลบงาน", exact: true }).click();
      await page.getByText("ไม่มีงานในรายการนี้").waitFor();
      assert.deepEqual(errors, []);
      console.log(width, "passed");
      await page.close();
    }
  } finally {
    await b.close();
  }
})();
