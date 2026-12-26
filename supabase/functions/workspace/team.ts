import { api, currentPerson, rpc, uuidPattern, WorkspaceError } from "../_shared/workspace.ts";
import { calendarDay } from "./agenda.ts";

type Data = Record<string, unknown>;
const states = ["todo", "doing", "review", "done", "on_hold", "cancelled"];
const levels = ["low", "normal", "high", "urgent"];
const listFields = "id,title,due_on,status,priority,progress,creator_id,project_id,assignees:workspace_team_assignees(person_id)";

function id(value: unknown) {
  if (typeof value === "string" && uuidPattern.test(value)) return value;
  throw new WorkspaceError(400, "รหัสรายการไม่ถูกต้อง");
}

function text(value: unknown, length: number, required = false) {
  const result = typeof value === "string" ? value.trim() : "";
  if ((required && !result) || result.length > length) throw new WorkspaceError(400, "กรุณาตรวจความยาวของข้อมูล");
  return result;
}

export async function workspaceTeam(request: Request, body: Data) {
  const actor = await currentPerson(request);
  const manager = actor.role === "manager" || actor.role === "admin";
  const bearer = request.headers.get("authorization")!.slice(7);
  const caller = { usePublicKey: true, bearer };
  const read = <T>(table: string, query: URLSearchParams) => api<T>("/rest/v1/" + table + "?" + query, caller);
  const action = String(body.action);
  if (action === "performance-report") {
    const from_day = calendarDay(body.from), to_day = calendarDay(body.to);
    if (to_day < from_day || Date.parse(to_day) - Date.parse(from_day) > 370 * 86400000) {
      throw new WorkspaceError(400, "เลือกช่วงรายงานไม่เกิน 371 วัน");
    }
    const [metrics, groupCount] = await Promise.all([
      api<Data>("/rest/v1/rpc/workspace_personal_report", { ...caller, method: "POST", body: { from_day, to_day } }),
      rpc<number>("workspace_group_report", { person: actor.id, from_day, to_day }),
    ]);
    return { success: true, person: actor.display_name, from: from_day, to: to_day, ...metrics, groupCount };
  }
  if (action === "team-list") {
    const page = body.page ?? 0;
    if (typeof page !== "number" || !Number.isInteger(page) || page < 0 || page > 10000) {
      throw new WorkspaceError(400, "เลขหน้าไม่ถูกต้อง");
    }
    const query = new URLSearchParams({ select: listFields, archived_at: "is.null",
      order: "due_on.asc.nullslast,created_at.desc,id", limit: "26", offset: String(page * 25) });
    if (states.includes(String(body.status))) query.set("status", "eq." + body.status);
    const mine = !manager || body.mine === true;
    if (mine) {
      query.set("select", listFields.replace("workspace_team_assignees(person_id)", "workspace_team_assignees!inner(person_id)"));
      query.set("assignees.person_id", "eq." + actor.id);
    }
    const items = await read<Data[]>("workspace_team_tasks", query);
    return { success: true, tasks: items.slice(0, 25), hasMore: items.length > 25, manager };
  }
  if (action === "team-workload") {
    if (!manager) throw new WorkspaceError(403, "เฉพาะหัวหน้ากลุ่มที่ดูภาพรวมภาระงานได้");
    const rows = await api<Data[]>("/rest/v1/rpc/workspace_team_workload", { ...caller, method: "POST", body: {} });
    const projects = await read<Data[]>("workspace_projects", new URLSearchParams({
      select: "id,title,status,starts_on,ends_on", visibility: "eq.team", archived_at: "is.null",
      is_template: "is.false", order: "ends_on,id", limit: "25",
    }));
    return { success: true, rows, projects };
  }
  const task = id(body.id);
  if (action === "team-detail") {
    const [item] = await read<Data[]>("workspace_team_tasks", new URLSearchParams({
      select: listFields + ",details,private_result,created_at,updated_at,completed_at", id: "eq." + task, archived_at: "is.null",
    }));
    if (!item) throw new WorkspaceError(404, "ไม่พบงานที่คุณเข้าถึงได้");
    const history = await read<Data[]>("workspace_team_updates", new URLSearchParams({
      select: "id,actor_id,event,message,created_at", task_id: "eq." + task, order: "created_at.desc,id", limit: "50",
    }));
    return { success: true, item, history, manager };
  }
  const operation = action.slice(5);
  let payload: Data = { message: text(body.message, 4000, operation === "comment" || operation === "returned") };
  if (["create", "edit", "approved", "returned", "archived"].includes(operation) && !manager) {
    throw new WorkspaceError(403, "คุณไม่มีสิทธิ์จัดการงานที่มอบหมาย");
  }
  if (operation === "create" || operation === "edit") {
    if (!Array.isArray(body.assignees) || !body.assignees.length || body.assignees.length > 50 ||
      !levels.includes(String(body.priority))) throw new WorkspaceError(400, "เลือกผู้รับผิดชอบและระดับความสำคัญ");
    const project_id = body.project_id ? id(body.project_id) : null;
    if (project_id && !(await read<Data[]>("workspace_projects", new URLSearchParams({
      select: "id", id: "eq." + project_id, archived_at: "is.null", is_template: "is.false",
    }))).length) throw new WorkspaceError(404, "ไม่พบโครงการที่เชื่อมได้");
    payload = { ...payload, title: text(body.title, 200, true), details: text(body.details, 4000),
      due_on: body.due_on ? calendarDay(body.due_on) : null, priority: body.priority,
      project_id, assignees: body.assignees.map(id) };
  } else if (operation === "progress" || operation === "submitted") {
    const progress = body.progress;
    if (typeof progress !== "number" || !Number.isInteger(progress) || progress < 0 || progress > 100) {
      throw new WorkspaceError(400, "ระบุความคืบหน้า 0–100%");
    }
    payload = { ...payload, progress, result: text(body.result, 4000) };
  } else if (!["approved", "returned", "comment", "archived"].includes(operation)) {
    throw new WorkspaceError(400, "ไม่รู้จักคำสั่งงานทีม");
  }
  if (!await rpc<boolean>("workspace_team_change", { actor: actor.id, target: task, operation, payload })) {
    throw new WorkspaceError(409, "บันทึกไม่ได้ กรุณาตรวจสถานะงานและสิทธิ์อีกครั้ง");
  }
  return { success: true, id: task };
}
