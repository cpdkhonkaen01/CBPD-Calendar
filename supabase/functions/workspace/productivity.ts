import { api, currentPerson, rpc, uuidPattern, WorkspaceError } from "../_shared/workspace.ts";

type Row = Record<string, unknown>;
const noteFields = "id,owner_id,title,content,kind,category,tags,color,pinned,project_id,task_id,updated_at";
const preferenceKeys = ["daily", "weekly", "deadline", "overdue", "event", "project", "business_days"];
const defaults = { daily: true, weekly: true, deadline: true, overdue: true, event: true, project: true,
  digest_hour: 8, event_lead: 30, business_days: false, quiet_start: null, quiet_end: null };

function uuid(value: unknown) {
  if (typeof value === "string" && uuidPattern.test(value)) return value;
  throw new WorkspaceError(400, "รหัสรายการไม่ถูกต้อง");
}

function inputText(value: unknown, max: number, required = false) {
  const text = typeof value === "string" ? value.trim() : "";
  if ((required && !text) || text.length > max) throw new WorkspaceError(400, "กรุณาตรวจความยาวของข้อมูล");
  return text;
}

function integer(value: unknown, min: number, max: number) {
  if (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max) return value;
  throw new WorkspaceError(400, "ค่าตัวเลขไม่ถูกต้อง");
}

function formatTime(value: unknown) {
  if (!value) return null;
  if (typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return value;
  throw new WorkspaceError(400, "เวลาไม่ถูกต้อง");
}

function noteInput(body: Row) {
  const kind = body.kind ?? "note", color = body.color ?? "green";
  if (!["note", "meeting", "sticky"].includes(String(kind)) || !["green", "blue", "purple", "amber", "neutral"].includes(String(color))) {
    throw new WorkspaceError(400, "ประเภทหรือสีของบันทึกไม่ถูกต้อง");
  }
  if (!Array.isArray(body.tags) || body.tags.length > 15) throw new WorkspaceError(400, "ใช้ได้ไม่เกิน 15 แท็ก");
  return { title: inputText(body.title, 200, true), content: inputText(body.content, 20000),
    category: inputText(body.category, 80), tags: [...new Set(body.tags.map(tag => inputText(tag, 40, true)))],
    kind, color, pinned: body.pinned === true, project_id: body.project_id ? uuid(body.project_id) : null,
    task_id: body.task_id ? uuid(body.task_id) : null };
}

export async function workspaceProductivity(request: Request, body: Row) {
  const actor = await currentPerson(request);
  const caller = { usePublicKey: true, bearer: request.headers.get("authorization")!.slice(7) };
  const resource = <T>(path: string, query: Row, method = "GET", data?: Row, prefer = "return=representation") => api<T>(
    "/rest/v1/" + path + "?" + new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])),
    { ...caller, method, body: data, prefer: method === "GET" ? undefined : prefer },
  );
  const action = String(body.action);
  if (action === "global-search") {
    const needle = inputText(body.query, 120, true);
    if (needle.length < 2) throw new WorkspaceError(400, "พิมพ์คำค้นอย่างน้อย 2 ตัวอักษร");
    const [personal, group] = await Promise.all([
      resource<Row>("rpc/workspace_search_private", {}, "POST", { needle }),
      rpc<Row[]>("workspace_search_group", { needle }),
    ]);
    return { success: true, ...personal, group };
  }
  if (action === "note-list") {
    const page = integer(body.page ?? 0, 0, 10000);
    const query: Row = { select: noteFields, archived_at: "is.null", order: "pinned.desc,updated_at.desc,id", offset: page * 20, limit: 21 };
    if (body.pinned === true) query.pinned = "is.true";
    const rows = await resource<Row[]>("workspace_notes", query);
    return { success: true, notes: rows.slice(0, 20), hasMore: rows.length > 20, person: actor.id };
  }
  if (action.startsWith("note-")) {
    const id = uuid(body.id);
    const query: Row = { select: noteFields, id: "eq." + id, archived_at: "is.null" };
    if (action === "note-create") {
      const [note] = await resource<Row[]>("workspace_notes", { select: noteFields }, "POST", { id, ...noteInput(body) });
      return { success: true, note, owned: true };
    }
    const [note] = await resource<Row[]>("workspace_notes", query);
    if (!note) throw new WorkspaceError(404, "ไม่พบบันทึกที่คุณเข้าถึงได้");
    const owned = note.owner_id === actor.id;
    if (action === "note-detail") {
      const shared = owned ? await resource<Row[]>("workspace_note_shares", { select: "person_id", note_id: "eq." + id }) : [];
      return { success: true, note, owned, shared };
    }
    if (!owned) throw new WorkspaceError(403, "เจ้าของบันทึกเท่านั้นที่แก้ไขได้");
    if (action === "note-share" || action === "note-unshare") {
      const person = uuid(body.person_id);
      if (person === actor.id) throw new WorkspaceError(400, "เลือกเจ้าหน้าที่คนอื่นเพื่อแชร์");
      if (action === "note-share") await resource("workspace_note_shares", {}, "POST", { note_id: id, person_id: person });
      else await resource("workspace_note_shares", { note_id: "eq." + id, person_id: "eq." + person }, "DELETE");
      return { success: true };
    }
    if (action === "note-to-task") {
      const task = await resource<string>("rpc/workspace_note_to_task", {}, "POST", { source: id, target: uuid(body.task_id) });
      if (!task) throw new WorkspaceError(409, "สร้างงานจากบันทึกไม่สำเร็จ");
      return { success: true, task };
    }
    let changes: Row;
    if (action === "note-archive") changes = { archived_at: new Date().toISOString() };
    else if (action === "note-update") {
      if (typeof body.updated_at !== "string" || body.updated_at !== note.updated_at) {
        throw new WorkspaceError(409, "บันทึกถูกแก้ไขจากหน้าต่างอื่น กรุณาโหลดฉบับล่าสุด");
      }
      query.updated_at = "eq." + body.updated_at;
      changes = noteInput(body);
      if (changes.project_id && changes.project_id !== note.project_id &&
        !(await resource<Row[]>("workspace_projects", { id: "eq." + changes.project_id, archived_at: "is.null", select: "id" })).length) {
        throw new WorkspaceError(404, "ไม่พบโครงการที่เชื่อมได้");
      }
    } else throw new WorkspaceError(400, "ไม่รู้จักคำสั่งบันทึก");
    const [updated] = await resource<Row[]>("workspace_notes", query, "PATCH", changes);
    if (!updated) throw new WorkspaceError(409, "บันทึกถูกแก้ไขแล้ว กรุณาโหลดฉบับล่าสุด");
    return { success: true, note: updated, owned };
  }
  if (action === "notification-preferences") {
    const [prefs] = await resource<Row[]>("workspace_notification_preferences", {});
    return { success: true, preferences: prefs ?? defaults };
  }
  if (action === "notification-save") {
    const quiet_start = formatTime(body.quiet_start), quiet_end = formatTime(body.quiet_end);
    if ((quiet_start === null) !== (quiet_end === null)) throw new WorkspaceError(400, "กำหนดเวลาเริ่มและสิ้นสุดช่วงห้ามรบกวน");
    const data = Object.fromEntries(preferenceKeys.map(key => [key, body[key] === true]));
    await resource("workspace_notification_preferences", { on_conflict: "owner_id" }, "POST", {
      ...data, quiet_start, quiet_end, digest_hour: integer(body.digest_hour, 0, 23),
      event_lead: integer(body.event_lead, 0, 1440),
    }, "resolution=merge-duplicates,return=minimal");
    return { success: true };
  }
  if (action === "notification-test") {
    await api("/rest/v1/workspace_notifications?on_conflict=owner_id,dedupe", { method: "POST",
      prefer: "resolution=ignore-duplicates,return=minimal",
      body: { owner_id: actor.id, kind: "test", title: "ทดสอบการแจ้งเตือน", dedupe: "test:" + new Date().toISOString().slice(0, 16) } });
    return { success: true };
  }
  const now = new Date().toISOString();
  const active = { deleted_at: "is.null", or: "(snoozed_until.is.null,snoozed_until.lte." + now + ")" };
  if (action === "notification-list") {
    const type = typeof body.kind === "string" ? body.kind : "";
    const page = integer(body.page ?? 0, 0, 10000);
    const query: Row = { ...active, order: "created_at.desc,id", offset: 25 * page, limit: 26 };
    if (body.unread === true) query.read_at = "is.null";
    if (["daily", "weekly", "deadline", "overdue", "event", "project", "test", "assigned"].includes(type)) query.kind = "eq." + type;
    const [items, unread] = await Promise.all([
      resource<Row[]>("workspace_notifications", query),
      resource<Row[]>("workspace_notifications", { ...active, read_at: "is.null", select: "id", limit: 100 }),
    ]);
    return { success: true, items: items.slice(0, 25), unread: unread.length, hasMore: items.length > 25 };
  }
  if (action === "notification-read-all") {
    await resource("workspace_notifications", { ...active, read_at: "is.null" }, "PATCH", { read_at: now }, "return=minimal");
    return { success: true };
  }
  const id = uuid(body.id);
  let change: Row;
  if (action === "notification-read") change = { read_at: body.unread === true ? null : now };
  else if (action === "notification-delete") change = { deleted_at: now };
  else if (action === "notification-snooze") {
    const minutes = integer(body.minutes, 5, 10080);
    change = { snoozed_until: new Date(Date.now() + minutes * 60000).toISOString(), read_at: null };
  } else throw new WorkspaceError(400, "ไม่รู้จักคำสั่งแจ้งเตือน");
  const [changed] = await resource<Row[]>("workspace_notifications", { deleted_at: "is.null", id: "eq." + id },
    "PATCH", change);
  if (!changed) throw new WorkspaceError(404, "ไม่พบการแจ้งเตือน");
  return { success: true };
}
