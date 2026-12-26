import { api, currentPerson, rpc, WorkspaceError } from "../_shared/workspace.ts";

const bucket = "calendar-attachments";
const image = /^(png|jpe?g|gif|webp|heic|heif|bmp|tiff?)$/i;
const document = /^(pdf|docx?|xlsx?|pptx?)$/i;
const filename = /\.([a-z0-9]{1,8})$/i;
const pathPattern = /^tasks\/workspace\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.[a-z0-9]+$/;
type Input = Record<string, unknown>;
const asRecord = (value: unknown): Input => value && typeof value === "object" ? value as Input : {};

function calendarDate(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) {
    throw new WorkspaceError(400, "วันที่ไม่ถูกต้อง");
  }
  const date = new Date(value + "T00:00:00Z");
  if (isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new WorkspaceError(400, "วันที่ไม่ถูกต้อง");
  }
  return value;
}

function taskData(input: Input, operation: string) {
  const id = String(input.id || (operation === "create" ? crypto.randomUUID() : ""));
  const title = String(input.title ?? "").trim();
  const description = String(input.desc ?? "");
  const location = String(input.location ?? "");
  const start = calendarDate(input.date);
  const end = calendarDate(input.endDate || input.date);
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const startTime = String(input.startTime ?? "");
  const endTime = String(input.endTime ?? "");
  const type = String(input.type ?? "");
  const owners = Array.isArray(input.owners) ? [...new Set(input.owners.map(value => String(value).trim()).filter(Boolean))] : [];
  const attachments = Array.isArray(input.attachments) ? input.attachments.map(asRecord) : [];
  if (!id || id.length > 200 || !title || title.length > 500 || description.length > 20000 || location.length > 500
    || !/^[a-z0-9_-]{1,50}$/i.test(type) || !owners.length || owners.length > 50 || owners.some(name => name.length > 200)
    || attachments.length > 50 || !time.test(startTime) || !time.test(endTime) || start > end
    || (start === end && startTime > endTime)) {
    throw new WorkspaceError(400, "กรุณาตรวจรายละเอียดงาน ผู้รับผิดชอบ และวันเวลา");
  }
  return { id, title, description, location, start_date: start, end_date: end,
    start_time: startTime, end_time: endTime, task_type: type, owners, attachments };
}

export async function calendarWrite(request: Request, body: Input) {
  const operation = String(body.operation ?? "");
  const payload = asRecord(body.payload);
  const person = await currentPerson(request);
  switch (operation) {
    case "create":
    case "update": {
      const data = taskData(asRecord(payload.task), operation);
      let task: unknown;
      try {
        task = await rpc("workspace_save_group_task", { actor: person.id, operation, data });
      } catch (error) {
        if (error instanceof WorkspaceError && error.status === 400) {
          throw new WorkspaceError(400, "บันทึกงานไม่ได้ กรุณาตรวจว่าอัปโหลดไฟล์เรียบร้อยแล้ว");
        }
        throw error;
      }
      if (!task) throw new WorkspaceError(404, "ไม่พบงานที่แก้ไขได้");
      return { success: true, task };
    }
    case "delete": {
      const id = typeof payload.id === "string" ? payload.id.trim() : "";
      if (!id || id.length > 200) throw new WorkspaceError(400, "ไม่พบรหัสงาน");
      const rows = await api<unknown[]>("/rest/v1/calendar_tasks?" + new URLSearchParams({
        id: "eq." + id, select: "id",
      }), { method: "DELETE", prefer: "return=representation" });
      if (!rows.length) throw new WorkspaceError(404, "ไม่พบงานที่ต้องการลบ");
      return { success: true };
    }
    case "create-attachment-upload": {
      const file = asRecord(payload.file);
      const name = String(file.name ?? "").trim();
      const size = file.size;
      const extension = name.match(filename)?.[1].toLowerCase() ?? "";
      const mimeType = String(file.type ?? "").trim();
      const isImage = image.test(extension);
      if (!name || name.length > 255 || !(isImage || document.test(extension))
        || typeof size !== "number" || !Number.isInteger(size) || size < 1 || size > (isImage ? 1048576 : 5242880)
        || (mimeType && !/^(image|application)\/[a-z0-9.+-]+$/i.test(mimeType))) {
        throw new WorkspaceError(400, "ชนิดหรือขนาดไฟล์ไม่ถูกต้อง");
      }
      const path = "tasks/workspace/" + person.id + "/" + crypto.randomUUID() + "." + extension;
      const endpoint = "/storage/v1";
      const response = await api<{ url: string }>(endpoint + "/object/upload/sign/" + bucket + "/" + path, {
        method: "POST", body: {},
      });
      if (!response.url?.startsWith("/object/upload/sign/")) {
        throw new WorkspaceError(502, "ไม่ได้รับลิงก์อัปโหลดจาก Supabase");
      }
      await api("/rest/v1/workspace_group_uploads", {
        method: "POST", prefer: "return=minimal",
        body: { path, uploader: person.id, name, bytes: size, mime_type: mimeType || "application/octet-stream" },
      });
      return { success: true, upload: { bucket, path, signedUrl: new URL(
        endpoint + response.url, Deno.env.get("SUPABASE_URL"),
      ).href } };
    }
    case "cleanup-attachment-uploads": {
      const files = Array.isArray(payload.attachments) ? payload.attachments.slice(0, 50) : [];
      for (const file of files) {
        const item = asRecord(file);
        const path = String(item.storagePath || item.path || "");
        if (!pathPattern.test(path)) continue;
        const removed = await api<unknown[]>("/rest/v1/workspace_group_uploads?" + new URLSearchParams({
          path: "eq." + path, uploader: "eq." + person.id, select: "path",
        }), { method: "DELETE", prefer: "return=representation" });
        if (removed.length) {
          await api("/storage/v1/object/" + bucket, { method: "DELETE", body: { prefixes: [path] } });
        }
      }
      return { success: true };
    }
    default:
      throw new WorkspaceError(400, "ไม่รู้จักคำสั่งปฏิทิน");
  }
}
