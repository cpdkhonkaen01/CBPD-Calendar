import { api, currentPerson, uuidPattern, WorkspaceError } from "../_shared/workspace.ts";
import { calendarDay } from "./agenda.ts";

type Input = Record<string, unknown>;
const states = ["todo", "doing", "review", "done", "on_hold", "cancelled"];
const priorities = ["low", "normal", "high", "urgent"];
const children = {
  milestone: "workspace_milestones",
  expense: "workspace_project_expenses",
  kpi: "workspace_project_kpis",
} as const;

function key(value: unknown) {
  if (typeof value === "string" && uuidPattern.test(value)) return value;
  throw new WorkspaceError(400, "รหัสรายการไม่ถูกต้อง");
}

function text(value: unknown, limit: number, required = false) {
  const result = typeof value === "string" ? value.trim() : "";
  if ((required && !result) || result.length > limit) throw new WorkspaceError(400, "กรุณาตรวจความยาวของข้อมูล");
  return result;
}

function number(value: unknown, minimum: number, maximum: number, decimals = 0) {
  if (typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum &&
      Math.abs(value * 10 ** decimals - Math.round(value * 10 ** decimals)) < 0.01) return value;
  throw new WorkspaceError(400, "ค่าตัวเลขอยู่นอกช่วงที่กำหนด");
}

function choice(value: unknown, options: string[]) {
  if (typeof value === "string" && options.includes(value)) return value;
  throw new WorkspaceError(400, "กรุณาเลือกค่าจากรายการ");
}

function dates(body: Input, optional = false) {
  if (optional && !body.starts_on && !body.ends_on) return { starts_on: null, ends_on: null };
  const starts_on = calendarDay(body.starts_on), ends_on = calendarDay(body.ends_on);
  if (ends_on < starts_on) throw new WorkspaceError(400, "วันสิ้นสุดต้องตรงกับหรืออยู่หลังวันเริ่มต้น");
  return { starts_on, ends_on };
}

function projectInput(body: Input) {
  const is_template = body.is_template === true;
  return {
    title: text(body.title, 200, true), code: text(body.code, 50), category: text(body.category, 100),
    fiscal_year: number(body.fiscal_year, 2400, 2700), ...dates(body),
    rationale: text(body.rationale, 6000), objectives: text(body.objectives, 6000),
    targets: text(body.targets, 2000), obstacles: text(body.obstacles, 4000),
    recommendations: text(body.recommendations, 4000),
    budget: number(body.budget ?? 0, 0, 999999999999.99, 2), budget_plan: text(body.budget_plan, 4000),
    progress: number(body.progress ?? 0, 0, 100), priority: choice(body.priority, priorities),
    status: choice(body.status, states), is_template,
    visibility: is_template ? "private" : choice(body.visibility, ["private", "shared", "team"]),
  };
}

function milestoneInput(body: Input) {
  if (!Array.isArray(body.checklist) || body.checklist.length > 100) throw new WorkspaceError(400, "Checklist ใช้ได้ไม่เกิน 100 ข้อ");
  const checklist = body.checklist.map(item => ({ text: text(item?.text, 300, true), done: item?.done === true }));
  const status = choice(body.status, states);
  return { title: text(body.title, 200, true), details: text(body.details, 3000),
    assignee_id: body.assignee_id ? key(body.assignee_id) : null, ...dates(body, true),
    weight: body.weight == null ? null : number(body.weight, 0.01, 10000, 2),
    progress: status === "done" ? 100 : number(body.progress, 0, 100), status, checklist };
}

function expenseInput(body: Input) {
  return { paid_on: calendarDay(body.paid_on), category: text(body.category, 100), details: text(body.details, 1000, true),
    amount: number(body.amount, 0.01, 999999999999.99, 2), reference: text(body.reference, 400) };
}

function kpiInput(body: Input) {
  const kind = choice(body.kind, ["quantitative", "qualitative"]);
  const quantitative = kind === "quantitative";
  const target_value = quantitative ? number(body.target_value, 0.01, 999999999999.99, 2) : null;
  const actual_value = quantitative && body.actual_value != null ? number(body.actual_value, 0, 999999999999.99, 2) : null;
  const achieved = quantitative ? (actual_value == null ? null : actual_value >= target_value!) :
    typeof body.achieved === "boolean" ? body.achieved : null;
  return { kind, title: text(body.title, 200, true), unit: text(body.unit, 80), target_value, actual_value, achieved,
    target_text: quantitative ? "" : text(body.target_text, 1200, true),
    actual_text: quantitative ? "" : text(body.actual_text, 1200), reference: text(body.reference, 400) };
}

export async function workspaceProjects(request: Request, body: Input) {
  const actor = await currentPerson(request);
  const caller = { usePublicKey: true, bearer: request.headers.get("authorization")!.slice(7) };
  const resource = <T>(path: string, query: Input, method = "GET", data?: Input) => api<T>(
    "/rest/v1/" + path + "?" + new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])),
    { ...caller, method, body: data, prefer: method === "GET" ? undefined : "return=representation" },
  );
  const action = String(body.action);
  if (action === "project-list") {
    const page = number(body.page ?? 0, 0, 10000);
    const tab = choice(body.tab ?? "all", ["all", "owned", "templates"]);
    const query: Input = { select: "id,title,code,owner_id,fiscal_year,starts_on,ends_on,progress,status,priority,category,visibility,is_template",
      archived_at: "is.null", is_template: tab === "templates" ? "is.true" : "is.false",
      order: "fiscal_year.desc,starts_on,id", offset: page * 25, limit: 26 };
    if (tab === "owned") query.owner_id = "eq." + actor.id;
    if (body.fiscal_year != null) query.fiscal_year = "eq." + number(body.fiscal_year, 2400, 2700);
    const results = await resource<Input[]>("workspace_projects", query);
    return { success: true, items: results.slice(0, 25), hasMore: results.length > 25 };
  }
  const projectId = key(body.project_id ?? body.id);
  if (action === "project-create") {
    const [project] = await resource<Input[]>("workspace_projects", { select: "id" }, "POST", { ...projectInput(body), id: projectId });
    return { success: true, id: project.id };
  }
  const target = { id: "eq." + projectId, archived_at: "is.null" };
  const [project] = await resource<Input[]>("workspace_projects", target);
  if (!project) throw new WorkspaceError(404, "ไม่พบโครงการที่คุณเข้าถึงได้");
  const owned = project.owner_id === actor.id;
  if (action === "project-detail") {
    const [members, milestones, expenses, kpis, totals] = await Promise.all([
      owned ? resource<Input[]>("workspace_project_members", { select: "person_id", project_id: "eq." + projectId, order: "person_id" }) : [],
      resource<Input[]>(children.milestone, { project_id: "eq." + projectId, order: "starts_on.asc.nullslast,id" }),
      resource<Input[]>(children.expense, { project_id: "eq." + projectId, order: "paid_on.desc,id" }),
      resource<Input[]>(children.kpi, { project_id: "eq." + projectId, order: "title,id" }),
      resource<Input>("rpc/workspace_project_totals", {}, "POST", { target: projectId }),
    ]);
    return { success: true, project, owned, members, milestones, expenses, kpis, totals };
  }
  if (!owned) throw new WorkspaceError(403, "เจ้าของโครงการเท่านั้นที่แก้ไขได้");
  if (action === "project-clone") {
    const id = await resource<string>("rpc/workspace_clone_project", {}, "POST", {
      source: projectId, target: key(body.target_id), target_title: text(body.title, 200, true),
      next_year: number(body.fiscal_year, 2400, 2700), template: body.is_template === true,
    });
    if (!id) throw new WorkspaceError(404, "ไม่พบโครงการที่คัดลอกได้");
    return { success: true, id };
  }
  if (action === "project-update" || action === "project-archive") {
    const [changed] = await resource<Input[]>("workspace_projects", { ...target, select: "id" }, "PATCH",
      action === "project-archive" ? { archived_at: new Date().toISOString() } : projectInput(body));
    if (!changed) throw new WorkspaceError(409, "โครงการมีการเปลี่ยนแปลง กรุณาโหลดล่าสุด");
    return { success: true, id: changed.id };
  }
  if (action === "project-member-add" || action === "project-member-remove") {
    const personId = key(body.person_id);
    if (action === "project-member-add") {
      if (project.visibility === "private" || project.is_template || personId === actor.id) {
        throw new WorkspaceError(400, "เลือกโครงการแบบแชร์และระบุผู้ร่วมดำเนินงาน");
      }
      await resource("workspace_project_members", {}, "POST", { project_id: projectId, person_id: personId });
    } else {
      await resource("workspace_project_members", { project_id: "eq." + projectId, person_id: "eq." + personId }, "DELETE");
    }
    return { success: true };
  }
  const [, kind, operation] = /^project-(milestone|expense|kpi)-(save|delete)$/.exec(action) || [];
  if (!kind || !operation) throw new WorkspaceError(400, "ไม่รู้จักคำสั่งโครงการ");
  const table = children[kind as keyof typeof children];
  const id = key(body.id);
  const childTarget = { project_id: "eq." + projectId, id: "eq." + id };
  if (operation === "delete") {
    const [deleted] = await resource<Input[]>(table, childTarget, "DELETE");
    if (!deleted) throw new WorkspaceError(404, "ไม่พบรายการที่ลบได้");
    return { success: true };
  }
  let data: Input;
  if (kind === "expense") data = expenseInput(body);
  else if (kind === "kpi") data = kpiInput(body);
  else {
    data = milestoneInput(body);
    if (data.assignee_id && data.assignee_id !== actor.id && project.visibility !== "team") {
      const member = project.visibility === "shared" && (await resource<Input[]>("workspace_project_members", {
        project_id: "eq." + projectId, person_id: "eq." + data.assignee_id,
      })).length;
      if (!member) throw new WorkspaceError(400, "แชร์โครงการกับผู้รับผิดชอบก่อนมอบหมายกิจกรรม");
    }
  }
  const [row] = body.edit === true
    ? await resource<Input[]>(table, childTarget, "PATCH", data)
    : await resource<Input[]>(table, {}, "POST", { ...data, id, project_id: projectId });
  if (!row) throw new WorkspaceError(404, "ไม่พบรายการที่บันทึกได้");
  return { success: true, row };
}
