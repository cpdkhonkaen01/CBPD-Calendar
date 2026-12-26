import { api, currentPerson, rpc, uuidPattern, WorkspaceError } from "../_shared/workspace.ts";

const eventFields = "id,title,notes,location,category,starts_on,ends_on,start_time,end_time,repeat_rule,repeat_until";
const planFields = "id,planned_on,task_id,title,start_time,minutes,done,position,task:workspace_tasks(title,status,archived_at)";
const dayMs = 86400000;
type Row = Record<string, unknown>;

export function calendarDay(value: unknown) {
  if (typeof value === "string" && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(value + "T00:00:00Z");
    if (!isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value) return value;
  }
  throw new WorkspaceError(400, "วันที่ไม่ถูกต้อง");
}

function time(value: unknown) {
  if (value === "" || value == null) return null;
  if (typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return value + ":00";
  throw new WorkspaceError(400, "เวลาไม่ถูกต้อง");
}

function field(value: unknown, max: number, required = false) {
  const text = typeof value === "string" ? value.trim() : "";
  if ((required && !text) || text.length > max) throw new WorkspaceError(400, "กรุณาตรวจความยาวของข้อมูล");
  return text;
}

function identifier(value: unknown) {
  if (typeof value === "string" && uuidPattern.test(value)) return value;
  throw new WorkspaceError(400, "รหัสรายการไม่ถูกต้อง");
}

function eventInput(body: Row) {
  const starts_on = calendarDay(body.starts_on);
  const ends_on = calendarDay(body.ends_on);
  const days = (Date.parse(ends_on) - Date.parse(starts_on)) / dayMs;
  const start_time = time(body.start_time);
  const end_time = time(body.end_time);
  const repeat_rule = body.repeat_rule ?? "none";
  const repeat_until = body.repeat_until ? calendarDay(body.repeat_until) : null;
  if (days < 0 || days > 90 || (start_time === null) !== (end_time === null) ||
    (start_time !== null && end_time !== null && days === 0 && end_time <= start_time)) {
    throw new WorkspaceError(400, "วันหรือเวลาสิ้นสุดไม่ถูกต้อง");
  }
  if (!["none", "daily", "weekly", "monthly", "yearly"].includes(String(repeat_rule)) ||
    (repeat_rule !== "none" && days > 0) ||
    (repeat_until && (repeat_rule === "none" || repeat_until < starts_on))) {
    throw new WorkspaceError(400, "นัดเกิดซ้ำต้องเริ่มและจบภายในวันเดียวกัน");
  }
  return { starts_on, ends_on, start_time, end_time, repeat_rule, repeat_until,
    title: field(body.title, 200, true), notes: field(body.notes, 3000),
    location: field(body.location, 300), category: field(body.category, 80) };
}

function planInput(body: Row, linked: boolean) {
  const start_time = time(body.start_time);
  const minutes = body.minutes ?? null;
  if (minutes !== null && (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) {
    throw new WorkspaceError(400, "ระบุระยะเวลา 1–1440 นาที");
  }
  if (start_time && typeof minutes === "number") {
    const [hour, minute] = start_time.split(":").map(Number);
    if (hour * 60 + minute + minutes > 1440) throw new WorkspaceError(400, "เวลาสิ้นสุดต้องอยู่ภายในวันเดียวกัน");
  }
  return { title: linked ? "" : field(body.title, 200, true), start_time, minutes, planned_on: calendarDay(body.planned_on) };
}

export async function workspaceAgenda(request: Request, body: Row) {
  const action = String(body.action);
  const admin = action === "holiday-save" || action === "holiday-delete";
  const person = await currentPerson(request, admin);
  const caller = { usePublicKey: true, bearer: request.headers.get("authorization")!.slice(7) };
  const accountApi = <T>(resource: string, params: URLSearchParams, method = "GET", data?: Row) =>
    api<T>("/rest/v1/" + resource + "?" + params, { ...caller, method, body: data,
      prefer: method === "GET" ? undefined : "return=representation" });

  if (action === "agenda") {
    const from = calendarDay(body.from), to = calendarDay(body.to);
    if (to < from || Date.parse(to) - Date.parse(from) > 46 * dayMs) {
      throw new WorkspaceError(400, "เลือกช่วงปฏิทินไม่เกิน 47 วัน");
    }
    const due = new URLSearchParams({ select: "id,title,due_on,status,priority", archived_at: "is.null",
      and: "(due_on.gte." + from + ",due_on.lte." + to + ")", order: "due_on,id", limit: "501" });
    const holidays = new URLSearchParams({ select: "holiday_on,title",
      and: "(holiday_on.gte." + from + ",holiday_on.lte." + to + ")", order: "holiday_on" });
    const assignedRange = new URLSearchParams({ select: "task:workspace_team_tasks!inner(id,title,due_on,status,priority)",
      person_id: "eq." + person.id, "task.and": "(due_on.gte." + from + ",due_on.lte." + to + ")", limit: "501" });
    const [personal, group, tasks, daysOff, projects, assigned] = await Promise.all([
      api<Row[]>("/rest/v1/rpc/workspace_event_occurrences", {
        ...caller, method: "POST", body: { from_day: from, to_day: to },
      }),
      body.group === "hide" ? [] : rpc<Row[]>("workspace_group_calendar",
        { person: person.id, from_day: from, to_day: to, include_team: body.group === "team" }),
      accountApi<Row[]>("workspace_tasks", due),
      accountApi<Row[]>("workspace_holidays", holidays),
      api<Row[]>("/rest/v1/rpc/workspace_project_agenda", {
        ...caller, method: "POST", body: { from_day: from, to_day: to },
      }),
      accountApi<{ task: Row }[]>("workspace_team_assignees", assignedRange),
    ]);
    return { success: true, personal, group, tasks, holidays: daysOff, projects, assigned: assigned.map(row => row.task),
      truncated: Math.max(personal.length, group.length, tasks.length, projects.length, assigned.length) > 500 };
  }
  if (admin) {
    const day = calendarDay(body.holiday_on);
    const query = new URLSearchParams({ holiday_on: "eq." + day });
    if (action === "holiday-delete") await api("/rest/v1/workspace_holidays?" + query, { method: "DELETE" });
    else await api("/rest/v1/workspace_holidays?on_conflict=holiday_on", { method: "POST",
      body: { holiday_on: day, title: field(body.title, 120, true) }, prefer: "resolution=merge-duplicates" });
    return { success: true };
  }
  if (action.startsWith("event-")) {
    const id = identifier(body.id);
    const params = new URLSearchParams({ select: eventFields });
    if (action !== "event-create") params.set("id", "eq." + id);
    if (action !== "event-create") params.set("archived_at", "is.null");
    const archive = action === "event-archive";
    const changes = archive ? { archived_at: new Date().toISOString() } : eventInput(body);
    const create = action === "event-create";
    let rows: Row[];
    try {
      rows = await accountApi<Row[]>("workspace_events", params, create ? "POST" : "PATCH",
        create ? { id, ...changes } : changes);
    } catch (error) {
      if (!create || !(error instanceof WorkspaceError) || error.status !== 409) throw error;
      params.set("id", "eq." + id);
      params.set("archived_at", "is.null");
      rows = await accountApi<Row[]>("workspace_events", params);
      if (!rows[0] || !Object.entries(changes).every(([k, v]) => rows[0][k] === v)) throw error;
    }
    if (!rows[0]) throw new WorkspaceError(404, "ไม่พบนัดหมายที่แก้ไขได้");
    return { success: true, event: rows[0] };
  }
  if (action === "plan-list") {
    const day = calendarDay(body.planned_on);
    const params = new URLSearchParams({ select: planFields, planned_on: "eq." + day, order: "position,id", limit: "101" });
    const rows = await accountApi<Row[]>("workspace_daily_plan", params);
    return { success: true, items: rows };
  }
  if (action === "plan-reorder") {
    const plan_day = calendarDay(body.planned_on);
    if (!Array.isArray(body.ids) || body.ids.length < 1 || body.ids.length > 100) {
      throw new WorkspaceError(400, "จำนวนรายการสำหรับจัดลำดับไม่ถูกต้อง");
    }
    const ok = await api<boolean>("/rest/v1/rpc/workspace_reorder_day",
      { ...caller, method: "POST", body: { plan_day, ordered_ids: body.ids.map(identifier) } });
    if (!ok) throw new WorkspaceError(409, "แผนงานมีการเปลี่ยนแปลง กรุณาโหลดล่าสุด");
    return { success: true };
  }
  const id = identifier(body.id);
  const params = new URLSearchParams({ select: planFields, id: "eq." + id });
  const table = "workspace_daily_plan";
  if (action === "plan-create") {
    const task_id = body.task_id == null ? null : identifier(body.task_id);
    if (task_id) {
      const params = new URLSearchParams({ select: "id", id: "eq." + task_id,
        archived_at: "is.null", status: "not.in.(cancelled,done)" });
      if (!(await accountApi<Row[]>("workspace_tasks", params)).length) {
        throw new WorkspaceError(404, "ไม่พบงานที่เพิ่มลงแผนได้");
      }
    }
    try {
      const [item] = await accountApi<Row[]>(table, new URLSearchParams({ select: planFields }), "POST",
        { ...planInput(body, !!task_id), id, task_id });
      return { success: true, item };
    } catch (error) {
      if (error instanceof WorkspaceError && error.status === 409) {
        const [item] = await accountApi<Row[]>(table, params);
        if (item?.task_id === task_id && item?.planned_on === body.planned_on) return { success: true, item };
        throw new WorkspaceError(409, "งานนี้อยู่ในแผนของวันดังกล่าวแล้ว");
      }
      throw error;
    }
  }
  const [item] = await accountApi<Row[]>(table, params);
  if (!item) throw new WorkspaceError(404, "ไม่พบรายการในแผนของคุณ");
  if (action === "plan-complete" && item.task_id) {
    const task = new URLSearchParams({ select: "id", id: "eq." + item.task_id, archived_at: "is.null",
      status: body.done === true ? "not.in.(done,cancelled)" : "eq.done" });
    const changed = await accountApi<Row[]>("workspace_tasks", task, "PATCH", { status: body.done === true ? "done" : "todo" });
    if (!changed.length) throw new WorkspaceError(409, "สถานะงานมีการเปลี่ยนแปลง กรุณาโหลดล่าสุด");
  } else {
    let changes: Row | undefined;
    if (action === "plan-complete") changes = { done: body.done === true };
    if (action === "plan-update") {
      changes = planInput(body, !!item.task_id);
      if (item.planned_on !== changes.planned_on) changes.position = Date.now();
    }
    await accountApi<Row[]>(table, params, changes ? "PATCH" : "DELETE", changes);
  }
  return { success: true };
}
