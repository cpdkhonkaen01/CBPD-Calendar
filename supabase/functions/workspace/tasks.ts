import { api, currentPerson, rpc, uuidPattern, WorkspaceError } from "../_shared/workspace.ts";

const fields = "id,title,notes,due_on,status,priority";
const statuses = ["todo", "doing", "review", "done", "on_hold", "cancelled"];
const priorities = ["low", "normal", "high", "urgent"];
const open = "not.in.(done,cancelled)";
const pageSize = 25;
const bangkok = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit",
});

type Task = { id: string; title: string; notes: string; due_on: string | null; status: string; priority: string };

function taskInput(body: Record<string, unknown>) {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const notes = typeof body.notes === "string" ? body.notes.trim() : "";
  const due = body.due_on || null;
  const status = String(body.status ?? "");
  const priority = String(body.priority ?? "");
  if (!title || title.length > 200 || notes.length > 3000 || !statuses.includes(status) || !priorities.includes(priority)) {
    throw new WorkspaceError(400, "กรุณาตรวจชื่อ รายละเอียด สถานะ และความสำคัญของงาน");
  }
  if (due !== null) {
    if (typeof due !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(due) || due.startsWith("0000")) {
      throw new WorkspaceError(400, "วันครบกำหนดไม่ถูกต้อง");
    }
    const date = new Date(due + "T00:00:00.000Z");
    if (isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== due) {
      throw new WorkspaceError(400, "วันครบกำหนดไม่ถูกต้อง");
    }
  }
  return { title, notes, due_on: due as string | null, status, priority };
}

export async function workspaceTasks(request: Request, body: Record<string, unknown>) {
  const person = await currentPerson(request);
  const bearer = request.headers.get("authorization")!.slice(7);
  const caller = { usePublicKey: true, bearer };
  const query = new URLSearchParams({ select: fields, archived_at: "is.null" });

  if (body.action === "dashboard") {
    const [group, counts] = await Promise.all([
      rpc("workspace_group_agenda", { person: person.id }),
      api("/rest/v1/rpc/workspace_task_counts", { ...caller, method: "POST", body: {} }),
    ]);
    return { success: true, group, counts };
  }
  if (body.action === "tasks") {
    const page = body.page ?? 0;
    if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 0 || page > 10000) {
      throw new WorkspaceError(400, "เลขหน้าไม่ถูกต้อง");
    }
    if (body.filter === "open" || body.filter === "overdue") query.set("status", open);
    if (body.filter === "done") query.set("status", "eq.done");
    if (body.filter === "overdue") query.set("due_on", "lt." + bangkok.format(new Date()));
    if (priorities.includes(String(body.priority))) query.set("priority", "eq." + body.priority);
    query.set("order", "due_on.asc.nullslast,created_at.desc,id");
    query.set("limit", String(pageSize + 1));
    query.set("offset", String(page * pageSize));
    const rows = await api<Task[]>("/rest/v1/workspace_tasks?" + query, caller);
    return { success: true, tasks: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
  }

  if (typeof body.id !== "string" || !uuidPattern.test(body.id)) {
    throw new WorkspaceError(400, "รหัสงานไม่ถูกต้อง");
  }
  if (body.action === "task-detail") {
    query.set("id", "eq." + body.id);
    const [task] = await api<Task[]>("/rest/v1/workspace_tasks?" + query, caller);
    if (!task) throw new WorkspaceError(404, "ไม่พบงานในรายการของคุณ");
    return { success: true, task };
  }
  if (body.action === "task-status") {
    const status = String(body.status), from = String(body.from);
    if (!statuses.includes(status) || !statuses.includes(from)) throw new WorkspaceError(400, "สถานะงานไม่ถูกต้อง");
    query.set("id", "eq." + body.id);
    query.set("status", "eq." + from);
    const [task] = await api<Task[]>("/rest/v1/workspace_tasks?" + query,
      { ...caller, method: "PATCH", prefer: "return=representation", body: { status } });
    if (!task) throw new WorkspaceError(409, "ปรับสถานะไม่ได้ กรุณาตรวจรายการล่าสุด");
    return { success: true, task };
  }
  if (body.action === "task-create") {
    const changes = taskInput(body);
    try {
      const [task] = await api<Task[]>("/rest/v1/workspace_tasks?select=" + fields, {
        ...caller, method: "POST", prefer: "return=representation", body: { ...changes, id: body.id },
      });
      return { success: true, task };
    } catch (error) {
      if (!(error instanceof WorkspaceError) || error.status !== 409) throw error;
      query.set("id", "eq." + body.id);
      const [task] = await api<Task[]>("/rest/v1/workspace_tasks?" + query, caller);
      if (task && Object.entries(changes).every(([field, value]) => task[field as keyof Task] === value)) {
        return { success: true, task };
      }
      throw new WorkspaceError(409, "งานนี้ถูกบันทึกแล้ว กรุณาโหลดรายการล่าสุด");
    }
  }
  query.set("id", "eq." + body.id);
  const archive = body.action === "task-archive";
  const [task] = await api<Task[]>("/rest/v1/workspace_tasks?" + query, {
    ...caller, method: "PATCH", prefer: "return=representation",
    body: archive ? { archived_at: new Date().toISOString() } : taskInput(body),
  });
  if (!task) throw new WorkspaceError(404, "ไม่พบงานที่แก้ไขได้");
  return { success: true, task };
}
