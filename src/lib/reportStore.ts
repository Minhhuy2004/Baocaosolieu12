import type { Member, ReportRow } from "../App"

export type ReportSnapshot = {
  id: string;

  source_name: string;

  created_at: string;

  created_by: string | null;

  members: Member[];

  rows: ReportRow[]
}

export type FollowUpNote = {
  id: string;

  member_code: string;

  member_name: string;

  unit: string;

  content: string;

  status: "open" | "done";

  due_date: string | null;

  created_at: string;

  updated_at: string
}

export type AuditEntry = {
  id: number;

  actor_email: string | null;

  action: string;

  entity_type: string;

  entity_id: string | null;

  created_at: string;

  details: Record<string, unknown>
}

export type NoteComment = {
  id: string;
  note_id: string;
  content: string;
  created_by: string | null;
  created_at: string
}

export type NoteAttachment = {
  id: string;
  note_id: string;
  file_name: string;
  storage_path: string;
  file_size: number;
  created_by: string | null;
  created_at: string
}

export type ReportTarget = {
  id: string;
  period: string;
  scope_type: "unit" | "member";
  scope_name: string;
  member_code: string;
  hdv_target: number;
  td_target: number;
  created_at: string;
  updated_at: string
}

async function getClient() {
  const { supabase } = await import("./supabase")

  if (!supabase) {
    throw new Error("Supabase chưa được cấu hình.")
  }

  return supabase
}

export async function saveReportSnapshot(
  sourceName: string,

  members: Member[],

  rows: ReportRow[],
) {
  const client = await getClient()

  const { error } = await client.from("report_snapshots").insert({
    source_name: sourceName,

    members,

    rows,
  })

  if (error) throw error
}

export async function loadReportSnapshots() {
  const client = await getClient()

  const { data, error } = await client

    .from("report_snapshots")

    .select("id, source_name, created_at, created_by, members, rows")

    .order("created_at", { ascending: false })

    .limit(50)

  if (error) throw error

  return data as unknown as ReportSnapshot[]
}

export async function loadFollowUpNotes() {
  const client = await getClient()

  const { data, error } = await client

    .from("follow_up_notes")

    .select(
      "id, member_code, member_name, unit, content, status, due_date, created_at, updated_at",
    )

    .order("created_at", { ascending: false })

    .limit(500)

  if (error) throw error

  return data as unknown as FollowUpNote[]
}

export async function loadAuditEntries() {
  const client = await getClient()

  const { data, error } = await client

    .from("tracking_audit_log")

    .select(
      "id, actor_email, action, entity_type, entity_id, created_at, details",
    )

    .order("created_at", { ascending: false })

    .limit(100)

  if (error) throw error

  return data as unknown as AuditEntry[]
}

export async function createFollowUpNote(note: {
  member_code: string;

  member_name: string;

  unit: string;

  content: string;

  due_date: string | null
}) {
  const client = await getClient()

  const { error } = await client.from("follow_up_notes").insert(note)

  if (error) throw error
}

export async function updateFollowUpNote(
  id: string,

  changes: Pick<FollowUpNote, "status" | "content" | "due_date">,
) {
  const client = await getClient()

  const { error } = await client

    .from("follow_up_notes")

    .update(changes)

    .eq("id", id)

  if (error) throw error
}

export async function deleteFollowUpNote(id: string) {
  const client = await getClient()

  const { error } = await client

    .from("follow_up_notes")

    .delete()

    .eq("id", id)

  if (error) throw error
}

export async function loadReportTargets() {
  const client = await getClient()
  const { data, error } = await client
    .from("report_targets")
    .select(
      "id, period, scope_type, scope_name, member_code, hdv_target, td_target, created_at, updated_at",
    )
    .order("period", { ascending: false })
    .order("scope_name", { ascending: true })
  if (error) throw error
  return data as unknown as ReportTarget[]
}

export async function upsertReportTarget(target: {
  period: string;
  scope_type: "unit" | "member";
  scope_name: string;
  member_code: string;
  hdv_target: number;
  td_target: number
}) {
  const client = await getClient()
  const { error } = await client
    .from("report_targets")
    .upsert(target, {
      onConflict: "period,scope_type,scope_name,member_code",
    })
  if (error) throw error
}

export async function deleteReportTarget(id: string) {
  const client = await getClient()
  const { error } = await client
    .from("report_targets")
    .delete()
    .eq("id", id)
  if (error) throw error
}

export async function loadNoteComments() {
  const client = await getClient()
  const { data, error } = await client
    .from("note_comments")
    .select("id, note_id, content, created_by, created_at")
    .order("created_at", { ascending: true })
  if (error) throw error
  return data as unknown as NoteComment[]
}

export async function createNoteComment(noteId: string, content: string) {
  const client = await getClient()
  const { error } = await client
    .from("note_comments")
    .insert({ note_id: noteId, content })
  if (error) throw error
}

export async function loadNoteAttachments() {
  const client = await getClient()
  const { data, error } = await client
    .from("note_attachments")
    .select("id, note_id, file_name, storage_path, file_size, created_by, created_at")
    .order("created_at", { ascending: false })
  if (error) throw error
  return data as unknown as NoteAttachment[]
}

export async function uploadNoteAttachment(
  noteId: string,
  file: File,
) {
  const client = await getClient()
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("Tệp đính kèm phải nhỏ hơn 10 MB.")
  }
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_")
  const path = `${noteId}/${crypto.randomUUID()}-${safeName}`
  const { error: uploadError } = await client.storage
    .from("report-evidence")
    .upload(path, file, { upsert: false })
  if (uploadError) throw uploadError

  const { error: recordError } = await client
    .from("note_attachments")
    .insert({
      note_id: noteId,
      file_name: file.name,
      storage_path: path,
      file_size: file.size,
    })
  if (recordError) {
    await client.storage.from("report-evidence").remove([path])
    throw recordError
  }
}

export async function getAttachmentDownloadUrl(storagePath: string) {
  const client = await getClient()
  const { data, error } = await client.storage
    .from("report-evidence")
    .createSignedUrl(storagePath, 60)
  if (error) throw error
  return data.signedUrl
}

export async function getMyRole() {
  const client = await getClient()
  const { data, error } = await client.rpc("get_my_role")
  if (error) throw error
  return (data as "admin" | "manager" | "member") ?? "member"
}
