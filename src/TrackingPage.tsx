import { useCallback, useEffect, useMemo, useState } from "react"

import type { Member, Metric } from "./App"

import { getNumericPct } from "./utils/formatters"

import {
  createNoteComment,
  createFollowUpNote,
  deleteFollowUpNote,
  deleteReportTarget,
  loadAuditEntries,
  loadFollowUpNotes,
  loadNoteAttachments,
  loadNoteComments,
  loadReportSnapshots,
  loadReportTargets,
  getAttachmentDownloadUrl,
  getMyRole,
  updateFollowUpNote,
  uploadNoteAttachment,
  upsertReportTarget,
  type AuditEntry,
  type FollowUpNote,
  type NoteAttachment,
  type NoteComment,
  type ReportSnapshot,
  type ReportTarget,
} from "./lib/reportStore"

type TrackingTab =
  | "history"
  | "forecast"
  | "alerts"
  | "notes"
  | "audit"
  | "summary"
  | "targets"

type MetricKey = "hdv" | "td"

const TABS: { id: TrackingTab; label: string }[] = [
  { id: "history", label: "Lịch sử & so sánh" },

  { id: "forecast", label: "Dự báo cuối kỳ" },

  { id: "alerts", label: "Cảnh báo tiến độ" },

  { id: "notes", label: "Ghi chú & việc cần làm" },

  { id: "audit", label: "Nhật ký thay đổi" },

  { id: "targets", label: "Mục tiêu" },

  { id: "summary", label: "Tổng hợp & in" },
]

const panelStyle: React.CSSProperties = {
  background: "#fff",

  border: "1px solid #e2e8f0",

  borderRadius: 12,

  padding: 20,

  boxShadow: "0 1px 3px rgba(15, 23, 42, 0.04)",
}

const buttonStyle: React.CSSProperties = {
  border: 0,

  borderRadius: 7,

  padding: "8px 13px",

  background: "#006b68",

  color: "#fff",

  fontSize: 12,

  fontWeight: 700,

  cursor: "pointer",
}

const inputStyle: React.CSSProperties = {
  border: "1px solid #cbd5e1",

  borderRadius: 7,

  padding: "9px 10px",

  color: "#0f172a",

  font: "inherit",

  fontSize: 13,

  minWidth: 0,
}

const fmt = (value: number) =>
  value.toLocaleString("vi-VN", { maximumFractionDigits: 1 })

const dateTime = (value: string) =>
  new Date(value).toLocaleString("vi-VN", {
    dateStyle: "short",
    timeStyle: "short",
  })

const localDateKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`

function total(members: Member[], metric: MetricKey, field: keyof Metric) {
  return members.reduce((sum, member) => {
    const value = member[metric][field]

    return sum + (typeof value === "number" ? value : 0)
  }, 0)
}

function totals(members: Member[]) {
  return {
    hdv: total(members, "hdv", "th"),

    hdvPct: members.length
      ? members.reduce((sum, member) => sum + getNumericPct(member.hdv), 0) /
        members.length
      : 0,

    td: total(members, "td", "th"),

    tdPct: members.length
      ? members.reduce((sum, member) => sum + getNumericPct(member.td), 0) /
        members.length
      : 0,
  }
}

function memberComparisonKey(member: Member) {
  const code = member.code?.trim()
  if (code) return `code:${code}`
  return `name:${member.fullName || member.name}|unit:${member.unit}`
}

function TrackingPage({
  members,

  visibleMembers,

  sourceName,

  currentUserEmail,

  refreshToken,
}: Readonly<{
  members: Member[];

  visibleMembers: Member[];

  sourceName: string;

  currentUserEmail: string;

  refreshToken: number
}>) {
  const [tab, setTab] = useState<TrackingTab>("history")

  const [metric, setMetric] = useState<MetricKey>("hdv")

  const [snapshots, setSnapshots] = useState<ReportSnapshot[]>([])

  const [notes, setNotes] = useState<FollowUpNote[]>([])

  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([])

  const [targets, setTargets] = useState<ReportTarget[]>([])

  const [comments, setComments] = useState<NoteComment[]>([])

  const [attachments, setAttachments] = useState<NoteAttachment[]>([])

  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({})

  const [userRole, setUserRole] = useState<"admin" | "manager" | "member">("member")

  const [targetPeriod, setTargetPeriod] = useState(
    `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}`,
  )

  const [targetScopeType, setTargetScopeType] = useState<"unit" | "member">("unit")

  const [targetScopeName, setTargetScopeName] = useState("")

  const [targetHdv, setTargetHdv] = useState("")

  const [targetTd, setTargetTd] = useState("")

  const [loadError, setLoadError] = useState("")

  const [actionError, setActionError] = useState("")

  const [isLoading, setIsLoading] = useState(true)

  const [isSaving, setIsSaving] = useState(false)

  const [selectedSnapshotId, setSelectedSnapshotId] = useState("")

  const [memberId, setMemberId] = useState("")

  const [noteContent, setNoteContent] = useState("")

  const [dueDate, setDueDate] = useState("")

  const reload = useCallback(async () => {
    setIsLoading(true)

    setLoadError("")

    const results = await Promise.allSettled([
      loadReportSnapshots(),

      loadFollowUpNotes(),

      loadAuditEntries(),

      loadReportTargets(),

      loadNoteComments(),

      loadNoteAttachments(),

      getMyRole(),
    ])

    const failed = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    )

    if (failed) {
      console.error("Unable to load report tracking data.", failed.reason)

      setLoadError(
        failed.reason instanceof Error
          ? failed.reason.message
          : "Không thể tải dữ liệu theo dõi.",
      )
    } else {
      setSnapshots(
        (results[0] as PromiseFulfilledResult<ReportSnapshot[]>).value,
      )

      setNotes((results[1] as PromiseFulfilledResult<FollowUpNote[]>).value)

      setAuditEntries(
        (results[2] as PromiseFulfilledResult<AuditEntry[]>).value,
      )

      setTargets((results[3] as PromiseFulfilledResult<ReportTarget[]>).value)

      setComments((results[4] as PromiseFulfilledResult<NoteComment[]>).value)

      setAttachments(
        (results[5] as PromiseFulfilledResult<NoteAttachment[]>).value,
      )

      setUserRole(
        (results[6] as PromiseFulfilledResult<
          "admin" | "manager" | "member"
        >).value,
      )
    }

    setIsLoading(false)
  }, [])

  useEffect(() => {
    void reload()
  }, [reload, refreshToken])

  useEffect(() => {
    if (
      selectedSnapshotId &&
      !snapshots.some((snapshot) => snapshot.id === selectedSnapshotId)
    ) {
      setSelectedSnapshotId("")
    }
  }, [snapshots, selectedSnapshotId])

  useEffect(() => {
    setMemberId("")
  }, [visibleMembers])

  const selectedMember = useMemo(() => {
    if (!memberId) return undefined

    const index = Number(memberId)

    return Number.isInteger(index) ? visibleMembers[index] : undefined
  }, [memberId, visibleMembers])

  const comparedSnapshot = snapshots.find(
    (snapshot) => snapshot.id === selectedSnapshotId,
  )

  const currentTotals = totals(members)

  const comparedTotals = comparedSnapshot
    ? totals(comparedSnapshot.members)
    : null

  const memberDifferences = useMemo(() => {
    if (!comparedSnapshot) return []

    const previousByKey = new Map(
      comparedSnapshot.members.map((member) => [
        memberComparisonKey(member),
        member,
      ]),
    )

    return visibleMembers
      .map((member) => {
        const previous = previousByKey.get(memberComparisonKey(member))
        if (!previous) return null

        const hdvPct = getNumericPct(member.hdv)
        const tdPct = getNumericPct(member.td)
        const previousHdvPct = getNumericPct(previous.hdv)
        const previousTdPct = getNumericPct(previous.td)

        return {
          member,
          hdvDiff: hdvPct - previousHdvPct,
          tdDiff: tdPct - previousTdPct,
          hdvThDiff: member.hdv.th - previous.hdv.th,
          tdThDiff: member.td.th - previous.td.th,
          hdvPct,
          tdPct,
        }
      })
      .filter(
        (
          row,
        ): row is {
          member: Member
          hdvDiff: number
          tdDiff: number
          hdvThDiff: number
          tdThDiff: number
          hdvPct: number
          tdPct: number
        } => row !== null,
      )
      .sort(
        (a, b) =>
          Math.max(Math.abs(b.hdvDiff), Math.abs(b.tdDiff)) -
          Math.max(Math.abs(a.hdvDiff), Math.abs(a.tdDiff)),
      )
  }, [comparedSnapshot, visibleMembers])

  const activeAlerts = useMemo(
    () =>
      visibleMembers

        .flatMap((member) => {
          const pct = getNumericPct(member[metric])

          return pct < 100
            ? [
                {
                  member,
                  pct,
                  gap: Math.max(0, member[metric].kh - member[metric].th),
                },
              ]
            : []
        })

        .sort((a, b) => a.pct - b.pct),

    [visibleMembers, metric],
  )

  const addNote = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()

    if (!selectedMember || !noteContent.trim()) return

    setIsSaving(true)

    setActionError("")

    try {
      await createFollowUpNote({
        member_code: selectedMember.code?.trim() ?? "",

        member_name: selectedMember.fullName || selectedMember.name,

        unit: selectedMember.unit,

        content: noteContent.trim(),

        due_date: dueDate || null,
      })

      setNoteContent("")

      setDueDate("")

      setMemberId("")

      await reload()
    } catch (error) {
      console.error("Unable to create follow-up note.", error)

      setActionError(
        error instanceof Error ? error.message : "Không thể lưu ghi chú.",
      )
    } finally {
      setIsSaving(false)
    }
  }

  const changeNote = async (
    note: FollowUpNote,

    changes: Pick<FollowUpNote, "status" | "content" | "due_date">,
  ) => {
    setActionError("")

    try {
      await updateFollowUpNote(note.id, changes)

      await reload()
    } catch (error) {
      console.error("Unable to update follow-up note.", error)

      setActionError(
        error instanceof Error ? error.message : "Không thể cập nhật ghi chú.",
      )
    }
  }

  const removeNote = async (note: FollowUpNote) => {
    if (!window.confirm(`Xóa ghi chú của ${note.member_name}?`)) return

    setActionError("")

    try {
      await deleteFollowUpNote(note.id)

      await reload()
    } catch (error) {
      console.error("Unable to delete follow-up note.", error)

      setActionError(
        error instanceof Error ? error.message : "Không thể xóa ghi chú.",
      )
    }
  }

  const saveTarget = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!targetPeriod.trim() || !targetScopeName.trim()) return

    const hdvTarget = Number(targetHdv)
    const tdTarget = Number(targetTd)
    if (
      !Number.isFinite(hdvTarget) ||
      !Number.isFinite(tdTarget) ||
      hdvTarget < 0 ||
      tdTarget < 0
    ) {
      setActionError("Mục tiêu HĐV và TD phải là số không âm.")
      return
    }

    const memberCode =
      targetScopeType === "member"
        ? members.find(
            (member) =>
              (member.fullName || member.name) === targetScopeName,
          )?.code?.trim() ?? ""
        : ""

    setIsSaving(true)
    setActionError("")
    try {
      await upsertReportTarget({
        period: targetPeriod,
        scope_type: targetScopeType,
        scope_name: targetScopeName,
        member_code: memberCode,
        hdv_target: hdvTarget,
        td_target: tdTarget,
      })
      await reload()
      setTargetHdv("")
      setTargetTd("")
    } catch (error) {
      console.error("Unable to save report target.", error)
      setActionError(
        error instanceof Error ? error.message : "Không thể lưu mục tiêu.",
      )
    } finally {
      setIsSaving(false)
    }
  }

  const removeTarget = async (target: ReportTarget) => {
    if (
      !window.confirm(
        `Xóa mục tiêu ${target.scope_name} cho kỳ ${target.period}?`,
      )
    ) {
      return
    }
    setActionError("")
    try {
      await deleteReportTarget(target.id)
      await reload()
    } catch (error) {
      console.error("Unable to delete report target.", error)
      setActionError(
        error instanceof Error ? error.message : "Không thể xóa mục tiêu.",
      )
    }
  }

  const addComment = async (noteId: string) => {
    const content = commentDrafts[noteId]?.trim()
    if (!content) return
    setIsSaving(true)
    setActionError("")
    try {
      await createNoteComment(noteId, content)
      setCommentDrafts((drafts) => ({ ...drafts, [noteId]: "" }))
      await reload()
    } catch (error) {
      console.error("Unable to add note comment.", error)
      setActionError(
        error instanceof Error ? error.message : "Không thể thêm bình luận.",
      )
    } finally {
      setIsSaving(false)
    }
  }

  const attachFile = async (
    noteId: string,
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file) return
    setIsSaving(true)
    setActionError("")
    try {
      await uploadNoteAttachment(noteId, file)
      await reload()
    } catch (error) {
      console.error("Unable to upload note attachment.", error)
      setActionError(
        error instanceof Error ? error.message : "Không thể tải tệp đính kèm.",
      )
    } finally {
      setIsSaving(false)
    }
  }

  const openAttachment = async (attachment: NoteAttachment) => {
    setActionError("")
    try {
      const url = await getAttachmentDownloadUrl(attachment.storage_path)
      window.open(url, "_blank", "noopener,noreferrer")
    } catch (error) {
      console.error("Unable to open note attachment.", error)
      setActionError(
        error instanceof Error ? error.message : "Không thể mở tệp đính kèm.",
      )
    }
  }

  return (
    <div style={{ padding: 24, display: "grid", gap: 18 }}>
      <div
        style={{
          display: "flex",

          justifyContent: "space-between",

          alignItems: "center",

          gap: 12,

          flexWrap: "wrap",
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: 21, color: "#0f172a" }}>
            Theo dõi báo cáo
          </h1>
          <p style={{ margin: "5px 0 0", color: "#64748b", fontSize: 13 }}>
            Nguồn hiện tại: {sourceName} · {currentUserEmail}
          </p>
        </div>
        <span
          style={{
            borderRadius: 999,
            padding: "6px 10px",
            background:
              userRole === "admin"
                ? "#fee2e2"
                : userRole === "manager"
                  ? "#e0f2fe"
                  : "#e2e8f0",
            color:
              userRole === "admin"
                ? "#991b1b"
                : userRole === "manager"
                  ? "#075985"
                  : "#334155",
            fontSize: 12,
            fontWeight: 800,
          }}
        >
          {userRole === "admin"
            ? "Quản trị"
            : userRole === "manager"
              ? "Trưởng phòng"
              : "CBKH"}
        </span>
        <button type="button" onClick={() => void reload()} style={buttonStyle}>
          Làm mới dữ liệu
        </button>
      </div>

      <div
        role="tablist"
        aria-label="Chức năng theo dõi"
        style={{ display: "flex", flexWrap: "wrap", gap: 8 }}
      >
        {TABS.map((item) => (
          <button
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            key={item.id}
            onClick={() => setTab(item.id)}
            style={{
              ...buttonStyle,

              background: tab === item.id ? "#006b68" : "#e2e8f0",

              color: tab === item.id ? "#fff" : "#334155",
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loadError && (
        <div
          role="alert"
          style={{
            ...panelStyle,

            borderColor: "#fca5a5",

            background: "#fef2f2",

            color: "#991b1b",

            fontSize: 13,
          }}
        >
          Không thể tải dữ liệu dùng chung: {loadError}. Kiểm tra migration và
          chính sách RLS trong Supabase.
        </div>
      )}
      {actionError && (
        <div role="alert" style={{ color: "#b91c1c", fontSize: 13 }}>
          Thao tác chưa hoàn tất: {actionError}
        </div>
      )}
      {isLoading ? (
        <output style={{ ...panelStyle, display: "block", color: "#64748b" }}>
          Đang tải dữ liệu theo dõi...
        </output>
      ) : (
        <>
          {tab === "history" && (
            <section style={{ display: "grid", gap: 16 }}>
              <div style={panelStyle}>
                <h2 style={{ margin: "0 0 5px", fontSize: 16 }}>
                  So sánh với báo cáo đã lưu
                </h2>
                <p
                  style={{ margin: "0 0 14px", fontSize: 12, color: "#64748b" }}
                >
                  Báo cáo hiện tại so với một kỳ đã nạp trước đó.
                </p>
                <select
                  aria-label="Chọn kỳ báo cáo để so sánh"
                  value={selectedSnapshotId}
                  onChange={(event) =>
                    setSelectedSnapshotId(event.target.value)
                  }
                  style={inputStyle}
                >
                  <option value="">Chọn kỳ báo cáo</option>
                  {snapshots.map((snapshot) => (
                    <option key={snapshot.id} value={snapshot.id}>
                      {dateTime(snapshot.created_at)} · {snapshot.source_name}
                    </option>
                  ))}
                </select>
                {comparedSnapshot && comparedTotals && (
                  <div
                    style={{
                      display: "grid",

                      gridTemplateColumns:
                        "repeat(auto-fit, minmax(190px, 1fr))",

                      gap: 10,

                      marginTop: 16,
                    }}
                  >
                    {([
                      ["HĐV thực hiện", currentTotals.hdv, comparedTotals.hdv],

                      [
                        "HĐV hoàn thành",
                        currentTotals.hdvPct,
                        comparedTotals.hdvPct,
                      ],

                      ["TD thực hiện", currentTotals.td, comparedTotals.td],

                      [
                        "TD hoàn thành",
                        currentTotals.tdPct,
                        comparedTotals.tdPct,
                      ],
                    ] as const)

                      .map(([label, current, previous]) => (
                        <div
                          key={label}
                          style={{
                            padding: 12,

                            borderRadius: 8,

                            background: "#f8fafc",
                          }}
                        >
                          <div style={{ color: "#64748b", fontSize: 12 }}>
                            {label}
                          </div>
                          <strong style={{ display: "block", marginTop: 6 }}>
                            {fmt(current)}
                            {label.includes("hoàn thành") ? "%" : " tỷ"}
                          </strong>
                          <span style={{ color: "#475569", fontSize: 12 }}>
                            Kỳ trước {fmt(previous)}
                            {label.includes("hoàn thành") ? "%" : " tỷ"} · Chênh
                            lệch {current - previous >= 0 ? "+" : ""}
                            {fmt(current - previous)}
                            {label.includes("hoàn thành") ? " điểm %" : " tỷ"}
                          </span>
                        </div>
                      ))}
                  </div>
                )}
                {comparedSnapshot && memberDifferences.length > 0 && (
                  <div style={{ marginTop: 16, overflowX: "auto" }}>
                    <h3
                      style={{
                        margin: "0 0 10px",
                        fontSize: 13,
                        color: "#334155",
                      }}
                    >
                      Thay đổi theo từng CBKH
                    </h3>
                    <table
                      style={{
                        width: "100%",
                        minWidth: 720,
                        borderCollapse: "collapse",
                        textAlign: "left",
                        fontSize: 12,
                      }}
                    >
                      <thead>
                        <tr style={{ color: "#64748b" }}>
                          <th style={{ padding: 9 }}>CBKH</th>
                          <th style={{ padding: 9 }}>Đơn vị</th>
                          <th style={{ padding: 9 }}>HĐV hiện tại</th>
                          <th style={{ padding: 9 }}>HĐV thay đổi</th>
                          <th style={{ padding: 9 }}>TD hiện tại</th>
                          <th style={{ padding: 9 }}>TD thay đổi</th>
                          <th style={{ padding: 9 }}>Thực hiện HĐV</th>
                          <th style={{ padding: 9 }}>Thực hiện TD</th>
                        </tr>
                      </thead>
                      <tbody>
                        {memberDifferences.map(
                          ({
                            member,
                            hdvDiff,
                            tdDiff,
                            hdvThDiff,
                            tdThDiff,
                            hdvPct,
                            tdPct,
                          }) => (
                            <tr
                              key={memberComparisonKey(member)}
                              style={{ borderTop: "1px solid #e2e8f0" }}
                            >
                              <td style={{ padding: 9, fontWeight: 700 }}>
                                {member.fullName || member.name}
                              </td>
                              <td style={{ padding: 9 }}>{member.unit}</td>
                              <td style={{ padding: 9 }}>{hdvPct.toFixed(1)}%</td>
                              <td
                                style={{
                                  padding: 9,
                                  color: hdvDiff >= 0 ? "#047857" : "#b91c1c",
                                  fontWeight: 700,
                                }}
                              >
                                {hdvDiff >= 0 ? "+" : ""}
                                {hdvDiff.toFixed(1)} điểm
                              </td>
                              <td style={{ padding: 9 }}>{tdPct.toFixed(1)}%</td>
                              <td
                                style={{
                                  padding: 9,
                                  color: tdDiff >= 0 ? "#047857" : "#b91c1c",
                                  fontWeight: 700,
                                }}
                              >
                                {tdDiff >= 0 ? "+" : ""}
                                {tdDiff.toFixed(1)} điểm
                              </td>
                              <td
                                style={{
                                  padding: 9,
                                  color:
                                    hdvThDiff >= 0 ? "#047857" : "#b91c1c",
                                }}
                              >
                                {hdvThDiff >= 0 ? "+" : ""}
                                {fmt(hdvThDiff)} tỷ
                              </td>
                              <td
                                style={{
                                  padding: 9,
                                  color:
                                    tdThDiff >= 0 ? "#047857" : "#b91c1c",
                                }}
                              >
                                {tdThDiff >= 0 ? "+" : ""}
                                {fmt(tdThDiff)} tỷ
                              </td>
                            </tr>
                          ),
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
                {comparedSnapshot && memberDifferences.length === 0 && (
                  <p
                    style={{
                      margin: "14px 0 0",
                      color: "#64748b",
                      fontSize: 12,
                    }}
                  >
                    Không tìm thấy CBKH trùng khớp giữa kỳ hiện tại và kỳ đã
                    chọn.
                  </p>
                )}
              </div>

              <div style={{ ...panelStyle, overflowX: "auto" }}>
                <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>
                  Lịch sử nạp Excel ({snapshots.length})
                </h2>
                {snapshots.length === 0 ? (
                  <p style={{ color: "#64748b", fontSize: 13 }}>
                    Chưa có báo cáo được lưu. Sau khi xác nhận nạp Excel, báo
                    cáo sẽ xuất hiện tại đây.
                  </p>
                ) : (
                  <table
                    style={{
                      width: "100%",

                      borderCollapse: "collapse",

                      textAlign: "left",

                      fontSize: 12,
                    }}
                  >
                    <thead>
                      <tr style={{ color: "#64748b" }}>
                        <th style={{ padding: 9 }}>Thời điểm</th>
                        <th style={{ padding: 9 }}>Tệp</th>
                        <th style={{ padding: 9 }}>CBKH</th>
                        <th style={{ padding: 9 }}>Người nạp</th>
                        <th style={{ padding: 9 }}>So sánh</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snapshots.map((snapshot) => (
                        <tr
                          key={snapshot.id}
                          style={{ borderTop: "1px solid #e2e8f0" }}
                        >
                          <td style={{ padding: 9 }}>
                            {dateTime(snapshot.created_at)}
                          </td>
                          <td style={{ padding: 9 }}>{snapshot.source_name}</td>
                          <td style={{ padding: 9 }}>
                            {snapshot.members.length}
                          </td>
                          <td style={{ padding: 9 }}>
                            {auditEntries.find(
                              (entry) =>
                                entry.entity_type === "report" &&
                                entry.entity_id === snapshot.id,
                            )?.actor_email ||
                              snapshot.created_by?.slice(0, 8) ||
                              "—"}
                          </td>
                          <td style={{ padding: 9 }}>
                            <button
                              type="button"
                              onClick={() => setSelectedSnapshotId(snapshot.id)}
                              style={{
                                border: 0,

                                background: "transparent",

                                color: "#006b68",

                                cursor: "pointer",

                                fontWeight: 700,
                              }}
                            >
                              Chọn kỳ
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </section>
          )}

          {tab === "alerts" && (
            <section style={{ display: "grid", gap: 14 }}>
              <div style={panelStyle}>
                <div
                  style={{
                    display: "flex",

                    justifyContent: "space-between",

                    alignItems: "center",

                    gap: 10,

                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <h2 style={{ margin: 0, fontSize: 16 }}>
                      CBKH chưa đạt 100% kế hoạch
                    </h2>
                    <p
                      style={{
                        margin: "5px 0 0",
                        color: "#64748b",
                        fontSize: 12,
                      }}
                    >
                      Sắp xếp từ tỷ lệ hoàn thành thấp nhất; “còn thiếu” tính
                      theo KH trừ TH.
                    </p>
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    {(["hdv", "td"] as const).map((value) => (
                      <button
                        type="button"
                        key={value}
                        onClick={() => setMetric(value)}
                        style={{
                          ...buttonStyle,

                          background: metric === value ? "#006b68" : "#e2e8f0",

                          color: metric === value ? "#fff" : "#334155",
                        }}
                      >
                        {value === "hdv" ? "HĐV" : "Tín dụng"}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div style={{ ...panelStyle, overflowX: "auto" }}>
                {activeAlerts.length ? (
                  <table
                    style={{
                      width: "100%",

                      borderCollapse: "collapse",

                      textAlign: "left",

                      fontSize: 13,
                    }}
                  >
                    <thead>
                      <tr style={{ color: "#64748b" }}>
                        <th style={{ padding: 9 }}>CBKH</th>
                        <th style={{ padding: 9 }}>Đơn vị</th>
                        <th style={{ padding: 9 }}>% hoàn thành</th>
                        <th style={{ padding: 9 }}>Còn thiếu (tỷ)</th>
                        <th style={{ padding: 9 }}>Mức cảnh báo</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeAlerts.map(({ member, pct, gap }, index) => (
                        <tr
                          key={`${member.code ?? member.name}-${index}`}
                          style={{ borderTop: "1px solid #e2e8f0" }}
                        >
                          <td style={{ padding: 9 }}>
                            {member.fullName || member.name}
                          </td>
                          <td style={{ padding: 9 }}>{member.unit}</td>
                          <td style={{ padding: 9, fontWeight: 700 }}>
                            {pct.toFixed(1)}%
                          </td>
                          <td style={{ padding: 9 }}>{fmt(gap)}</td>
                          <td style={{ padding: 9 }}>
                            <span
                              style={{
                                color: pct < 70 ? "#b91c1c" : "#a16207",

                                background: pct < 70 ? "#fef2f2" : "#fffbeb",

                                borderRadius: 999,

                                padding: "4px 8px",

                                fontWeight: 700,
                              }}
                            >
                              {pct < 70 ? "Cần chú ý" : "Chưa đạt kế hoạch"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p style={{ margin: 0, color: "#047857", fontSize: 13 }}>
                    Không có CBKH nào dưới 100% ở chỉ tiêu này.
                  </p>
                )}
              </div>
            </section>
          )}

          {tab === "notes" && (
            <section style={{ display: "grid", gap: 14 }}>
              <form onSubmit={addNote} style={panelStyle}>
                <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>
                  Thêm ghi chú / việc cần làm
                </h2>
                <div
                  style={{
                    display: "grid",

                    gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",

                    gap: 10,
                  }}
                >
                  <select
                    required
                    aria-label="Chọn CBKH"
                    value={memberId}
                    onChange={(event) => setMemberId(event.target.value)}
                    style={inputStyle}
                  >
                    <option value="">Chọn CBKH</option>
                    {visibleMembers.map((member, index) => (
                      <option key={`${member.code}-${index}`} value={index}>
                        {member.fullName || member.name} · {member.unit}
                      </option>
                    ))}
                  </select>
                  <input
                    required
                    aria-label="Nội dung công việc"
                    placeholder="Nội dung cần theo dõi"
                    value={noteContent}
                    onChange={(event) => setNoteContent(event.target.value)}
                    style={inputStyle}
                  />
                  <input
                    aria-label="Hạn hoàn thành"
                    type="date"
                    value={dueDate}
                    onChange={(event) => setDueDate(event.target.value)}
                    style={inputStyle}
                  />
                  <button disabled={isSaving} type="submit" style={buttonStyle}>
                    {isSaving ? "Đang lưu..." : "Thêm ghi chú"}
                  </button>
                </div>
              </form>
              <div style={{ display: "grid", gap: 10 }}>
                {notes.length === 0 ? (
                  <div
                    style={{ ...panelStyle, color: "#64748b", fontSize: 13 }}
                  >
                    Chưa có ghi chú hoặc việc cần làm.
                  </div>
                ) : (
                  notes.map((note) => {
                    const overdue =
                      note.status === "open" &&
                      note.due_date !== null &&
                      note.due_date < localDateKey(new Date())
                    const dueDatePrefix = overdue ? "Quá hạn" : "Hạn"
                    const dueDateText = note.due_date
                      ? `${dueDatePrefix}: ${note.due_date}`
                      : "Chưa đặt hạn"

                    return (
                      <article key={note.id} style={panelStyle}>
                        <div
                          style={{
                            display: "flex",

                            justifyContent: "space-between",

                            gap: 12,

                            flexWrap: "wrap",
                          }}
                        >
                          <div>
                            <strong style={{ color: "#0f172a", fontSize: 14 }}>
                              {note.member_name} · {note.unit}
                            </strong>
                            <p
                              style={{
                                margin: "6px 0",

                                color: "#334155",

                                fontSize: 13,

                                whiteSpace: "pre-wrap",
                              }}
                            >
                              {note.content}
                            </p>
                            <span
                              style={{
                                color: overdue ? "#b91c1c" : "#64748b",
                                fontSize: 11,
                              }}
                            >
                              {dueDateText}
                              {" · Tạo "}
                              {dateTime(note.created_at)}
                            </span>
                          </div>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 8,
                            }}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                void changeNote(note, {
                                  status:
                                    note.status === "open" ? "done" : "open",

                                  content: note.content,

                                  due_date: note.due_date,
                                })
                              }
                              style={{
                                ...buttonStyle,

                                background:
                                  note.status === "done"
                                    ? "#e2e8f0"
                                    : "#059669",

                                color:
                                  note.status === "done" ? "#334155" : "#fff",
                              }}
                            >
                              {note.status === "done"
                                ? "Đã hoàn thành"
                                : "Đánh dấu xong"}
                            </button>
                            <button
                              type="button"
                              onClick={() => void removeNote(note)}
                              style={{
                                ...buttonStyle,

                                background: "#fff1f2",

                                color: "#b91c1c",
                              }}
                            >
                              Xóa
                            </button>
                          </div>
                        </div>
                        <div
                          style={{
                            display: "grid",
                            gap: 8,
                            marginTop: 12,
                            borderTop: "1px solid #e2e8f0",
                            paddingTop: 12,
                          }}
                        >
                          {attachments
                            .filter((attachment) => attachment.note_id === note.id)
                            .map((attachment) => (
                              <button
                                type="button"
                                key={attachment.id}
                                onClick={() => void openAttachment(attachment)}
                                style={{
                                  border: 0,
                                  background: "#f1f5f9",
                                  color: "#0f172a",
                                  borderRadius: 6,
                                  padding: "7px 9px",
                                  textAlign: "left",
                                  cursor: "pointer",
                                  fontSize: 12,
                                }}
                              >
                                Đính kèm: {attachment.file_name}
                              </button>
                            ))}
                          <label
                            style={{
                              width: "fit-content",
                              border: "1px solid #cbd5e1",
                              borderRadius: 7,
                              padding: "7px 9px",
                              background: "#fff",
                              color: "#334155",
                              cursor: "pointer",
                              fontSize: 12,
                              fontWeight: 700,
                            }}
                          >
                            Thêm bằng chứng
                            <input
                              type="file"
                              accept=".pdf,.png,.jpg,.jpeg,.xlsx,.doc,.docx"
                              onChange={(event) => void attachFile(note.id, event)}
                              style={{ display: "none" }}
                            />
                          </label>
                          {comments
                            .filter((comment) => comment.note_id === note.id)
                            .map((comment) => (
                              <div
                                key={comment.id}
                                style={{
                                  borderLeft: "3px solid #bfe3e1",
                                  padding: "4px 9px",
                                  color: "#334155",
                                  fontSize: 12,
                                }}
                              >
                                {comment.content}
                                <div
                                  style={{
                                    marginTop: 3,
                                    color: "#94a3b8",
                                    fontSize: 10,
                                  }}
                                >
                                  {dateTime(comment.created_at)}
                                </div>
                              </div>
                            ))}
                          <div
                            style={{
                              display: "grid",
                              gridTemplateColumns: "minmax(0, 1fr) auto",
                              gap: 8,
                            }}
                          >
                            <input
                              value={commentDrafts[note.id] ?? ""}
                              onChange={(event) =>
                                setCommentDrafts((drafts) => ({
                                  ...drafts,
                                  [note.id]: event.target.value,
                                }))
                              }
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault()
                                  void addComment(note.id)
                                }
                              }}
                              aria-label={`Bình luận về ${note.member_name}`}
                              placeholder="Viết bình luận..."
                              style={inputStyle}
                            />
                            <button
                              type="button"
                              disabled={isSaving}
                              onClick={() => void addComment(note.id)}
                              style={buttonStyle}
                            >
                              Gửi
                            </button>
                          </div>
                        </div>
                      </article>
                    )
                  })
                )}
              </div>
            </section>
          )}

          {tab === "targets" && (
            <section style={{ display: "grid", gap: 16 }}>
              <form
                onSubmit={saveTarget}
                style={{
                  ...panelStyle,
                  display: "grid",
                  gridTemplateColumns:
                    "repeat(auto-fit, minmax(150px, 1fr))",
                  gap: 10,
                  alignItems: "end",
                }}
              >
                <label style={{ display: "grid", gap: 6, fontSize: 12, color: "#475569" }}>
                  Kỳ mục tiêu
                  <input
                    type="month"
                    value={targetPeriod}
                    onChange={(event) => setTargetPeriod(event.target.value)}
                    style={inputStyle}
                    required
                  />
                </label>
                <label style={{ display: "grid", gap: 6, fontSize: 12, color: "#475569" }}>
                  Phạm vi
                  <select
                    value={targetScopeType}
                    onChange={(event) => {
                      setTargetScopeType(
                        event.target.value as "unit" | "member",
                      )
                      setTargetScopeName("")
                    }}
                    style={inputStyle}
                  >
                    <option value="unit">Theo đơn vị</option>
                    <option value="member">Theo CBKH</option>
                  </select>
                </label>
                <label style={{ display: "grid", gap: 6, fontSize: 12, color: "#475569" }}>
                  {targetScopeType === "unit" ? "Đơn vị" : "CBKH"}
                  <select
                    value={targetScopeName}
                    onChange={(event) => setTargetScopeName(event.target.value)}
                    style={inputStyle}
                    required
                  >
                    <option value="">Chọn...</option>
                    {targetScopeType === "unit"
                      ? [...new Set(members.map((member) => member.unit))]
                          .sort((a, b) => a.localeCompare(b, "vi"))
                          .map((unit) => (
                            <option key={unit} value={unit}>
                              {unit}
                            </option>
                          ))
                      : visibleMembers
                          .map((member) => member.fullName || member.name)
                          .filter(
                            (name, index, names) =>
                              names.indexOf(name) === index,
                          )
                          .sort((a, b) => a.localeCompare(b, "vi"))
                          .map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                  </select>
                </label>
                <label style={{ display: "grid", gap: 6, fontSize: 12, color: "#475569" }}>
                  Mục tiêu HĐV (tỷ)
                  <input
                    type="number"
                    min="0"
                    step="0.0001"
                    value={targetHdv}
                    onChange={(event) => setTargetHdv(event.target.value)}
                    placeholder="0"
                    style={inputStyle}
                    required
                  />
                </label>
                <label style={{ display: "grid", gap: 6, fontSize: 12, color: "#475569" }}>
                  Mục tiêu TD (tỷ)
                  <input
                    type="number"
                    min="0"
                    step="0.0001"
                    value={targetTd}
                    onChange={(event) => setTargetTd(event.target.value)}
                    placeholder="0"
                    style={inputStyle}
                    required
                  />
                </label>
                <button
                  type="submit"
                  disabled={isSaving}
                  style={{
                    ...buttonStyle,
                    minHeight: 36,
                    opacity: isSaving ? 0.7 : 1,
                  }}
                >
                  {isSaving ? "Đang lưu..." : "Lưu mục tiêu"}
                </button>
              </form>

              <div style={{ ...panelStyle, overflowX: "auto" }}>
                <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>
                  Danh sách mục tiêu ({targets.length})
                </h2>
                {targets.length === 0 ? (
                  <p style={{ margin: 0, color: "#64748b", fontSize: 13 }}>
                    Chưa có mục tiêu nào. Hãy tạo mục tiêu cho kỳ báo cáo.
                  </p>
                ) : (
                  <table
                    style={{
                      width: "100%",
                      minWidth: 720,
                      borderCollapse: "collapse",
                      textAlign: "left",
                      fontSize: 12,
                    }}
                  >
                    <thead>
                      <tr style={{ color: "#64748b" }}>
                        <th style={{ padding: 9 }}>Kỳ</th>
                        <th style={{ padding: 9 }}>Phạm vi</th>
                        <th style={{ padding: 9 }}>Tên</th>
                        <th style={{ padding: 9 }}>HĐV mục tiêu</th>
                        <th style={{ padding: 9 }}>TD mục tiêu</th>
                        <th style={{ padding: 9 }}>Hành động</th>
                      </tr>
                    </thead>
                    <tbody>
                      {targets.map((target) => (
                        <tr
                          key={target.id}
                          style={{ borderTop: "1px solid #e2e8f0" }}
                        >
                          <td style={{ padding: 9 }}>{target.period}</td>
                          <td style={{ padding: 9 }}>
                            {target.scope_type === "unit" ? "Đơn vị" : "CBKH"}
                          </td>
                          <td style={{ padding: 9, fontWeight: 700 }}>
                            {target.scope_name}
                          </td>
                          <td style={{ padding: 9 }}>
                            {fmt(target.hdv_target)} tỷ
                          </td>
                          <td style={{ padding: 9 }}>
                            {fmt(target.td_target)} tỷ
                          </td>
                          <td style={{ padding: 9 }}>
                            <button
                              type="button"
                              onClick={() => void removeTarget(target)}
                              style={{
                                border: 0,
                                background: "#fef2f2",
                                color: "#b91c1c",
                                borderRadius: 6,
                                padding: "6px 9px",
                                cursor: "pointer",
                                fontWeight: 700,
                              }}
                            >
                              Xóa
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </section>
          )}

          {tab === "audit" && (
            <section style={{ ...panelStyle, overflowX: "auto" }}>
              <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>
                Nhật ký gần đây (100 mục)
              </h2>
              <p style={{ margin: "0 0 12px", color: "#64748b", fontSize: 12 }}>
                Nhật ký được ghi tự động ở cơ sở dữ liệu khi tạo báo cáo hoặc
                thay đổi ghi chú; tài khoản ứng dụng chỉ có quyền xem.
              </p>
              {auditEntries.length === 0 ? (
                <p style={{ color: "#64748b", fontSize: 13 }}>
                  Chưa có hoạt động được ghi nhận.
                </p>
              ) : (
                <table
                  style={{
                    width: "100%",

                    borderCollapse: "collapse",

                    textAlign: "left",

                    fontSize: 12,
                  }}
                >
                  <thead>
                    <tr style={{ color: "#64748b" }}>
                      <th style={{ padding: 9 }}>Thời điểm</th>
                      <th style={{ padding: 9 }}>Tài khoản</th>
                      <th style={{ padding: 9 }}>Hoạt động</th>
                      <th style={{ padding: 9 }}>Đối tượng</th>
                      <th style={{ padding: 9 }}>Chi tiết</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditEntries.map((entry) => (
                      <tr
                        key={entry.id}
                        style={{ borderTop: "1px solid #e2e8f0" }}
                      >
                        <td style={{ padding: 9 }}>
                          {dateTime(entry.created_at)}
                        </td>
                        <td style={{ padding: 9 }}>
                          {entry.actor_email || "—"}
                        </td>
                        <td style={{ padding: 9 }}>{entry.action}</td>
                        <td style={{ padding: 9 }}>{entry.entity_type}</td>
                        <td style={{ padding: 9 }}>
                          {Object.entries(entry.details ?? {})

                            .map(([key, value]) => `${key}: ${String(value)}`)

                            .join(" · ")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}

          {tab === "forecast" && (
            <section style={{ display: "grid", gap: 14 }}>
              <div style={panelStyle}>
                <h2 style={{ margin: "0 0 5px", fontSize: 16 }}>
                  Dự báo hoàn thành
                </h2>
                <p style={{ margin: "0 0 14px", color: "#64748b", fontSize: 12 }}>
                  Dự báo mô phỏng dựa trên biến động giữa kỳ hiện tại và kỳ
                  đã chọn ở mục “Lịch sử & so sánh”.
                </p>
                {comparedTotals ? (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns:
                        "repeat(auto-fit, minmax(220px, 1fr))",
                      gap: 12,
                    }}
                  >
                    {([
                      ["HĐV", currentTotals.hdvPct, comparedTotals.hdvPct],
                      ["Tín dụng", currentTotals.tdPct, comparedTotals.tdPct],
                    ] as const).map(([label, currentPct, previousPct]) => {
                      const trend = currentPct - previousPct
                      const conservative = Math.max(
                        0,
                        Math.min(120, currentPct + trend * 0.5),
                      )
                      const baseline = Math.max(
                        0,
                        Math.min(120, currentPct + trend),
                      )
                      const optimistic = Math.max(
                        0,
                        Math.min(120, currentPct + trend * 1.5),
                      )

                      return (
                        <div
                          key={label}
                          style={{
                            border: "1px solid #dbe4ea",
                            borderRadius: 10,
                            padding: 14,
                            background:
                              baseline >= 100
                                ? "linear-gradient(135deg, #ecfdf5, #fff)"
                                : "linear-gradient(135deg, #fffbeb, #fff)",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "baseline",
                              gap: 8,
                            }}
                          >
                            <strong style={{ color: "#0f172a" }}>{label}</strong>
                            <span
                              style={{
                                color: trend >= 0 ? "#047857" : "#b91c1c",
                                fontSize: 12,
                                fontWeight: 700,
                              }}
                            >
                              {trend >= 0 ? "+" : ""}
                              {trend.toFixed(1)} điểm / kỳ
                            </span>
                          </div>
                          <div
                            style={{
                              marginTop: 12,
                              fontSize: 28,
                              fontWeight: 900,
                              color: baseline >= 100 ? "#047857" : "#b45309",
                            }}
                          >
                            {baseline.toFixed(1)}%
                          </div>
                          <div
                            style={{
                              color: "#64748b",
                              fontSize: 12,
                              marginTop: 4,
                            }}
                          >
                            Dự báo theo xu hướng hiện tại
                          </div>
                          <div
                            style={{
                              display: "grid",
                              gap: 5,
                              marginTop: 12,
                              color: "#475569",
                              fontSize: 12,
                            }}
                          >
                            <span>Thận trọng: {conservative.toFixed(1)}%</span>
                            <span>Cơ sở: {baseline.toFixed(1)}%</span>
                            <span>Tích cực: {optimistic.toFixed(1)}%</span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div
                    style={{
                      padding: 16,
                      borderRadius: 8,
                      background: "#f8fafc",
                      color: "#64748b",
                      fontSize: 13,
                    }}
                  >
                    Chọn một kỳ báo cáo ở mục “Lịch sử & so sánh” để tính
                    xu hướng và dự báo.
                  </div>
                )}
              </div>
            </section>
          )}

          {tab === "summary" && (
            <section style={{ ...panelStyle, display: "grid", gap: 14 }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <div>
                  <h2 style={{ margin: 0, fontSize: 16 }}>
                    Tổng hợp tình hình & kế hoạch hành động
                  </h2>
                  <p
                    style={{
                      margin: "5px 0 0",
                      color: "#64748b",
                      fontSize: 12,
                    }}
                  >
                    Tóm tắt dữ liệu hiện tại để trình lãnh đạo hoặc in báo cáo.
                  </p>
                </div>
                <button type="button" onClick={() => window.print()} style={buttonStyle}>
                  In / lưu PDF
                </button>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns:
                    "repeat(auto-fit, minmax(180px, 1fr))",
                  gap: 10,
                }}
              >
                <div style={{ border: "1px solid #e2e8f0", borderRadius: 8, padding: 12 }}>
                  <div style={{ color: "#64748b", fontSize: 12 }}>HĐV hoàn thành</div>
                  <strong style={{ display: "block", marginTop: 6, color: "#006b68", fontSize: 20 }}>
                    {currentTotals.hdvPct.toFixed(1)}%
                  </strong>
                </div>
                <div style={{ border: "1px solid #e2e8f0", borderRadius: 8, padding: 12 }}>
                  <div style={{ color: "#64748b", fontSize: 12 }}>TD hoàn thành</div>
                  <strong style={{ display: "block", marginTop: 6, color: "#b45309", fontSize: 20 }}>
                    {currentTotals.tdPct.toFixed(1)}%
                  </strong>
                </div>
                <div style={{ border: "1px solid #e2e8f0", borderRadius: 8, padding: 12 }}>
                  <div style={{ color: "#64748b", fontSize: 12 }}>CBKH cần chú ý</div>
                  <strong style={{ display: "block", marginTop: 6, color: "#b91c1c", fontSize: 20 }}>
                    {activeAlerts.length}
                  </strong>
                </div>
                <div style={{ border: "1px solid #e2e8f0", borderRadius: 8, padding: 12 }}>
                  <div style={{ color: "#64748b", fontSize: 12 }}>Việc đang mở</div>
                  <strong style={{ display: "block", marginTop: 6, color: "#1d4ed8", fontSize: 20 }}>
                    {notes.filter((note) => note.status === "open").length}
                  </strong>
                </div>
              </div>

              <div
                style={{
                  borderTop: "1px solid #e2e8f0",
                  paddingTop: 12,
                  color: "#334155",
                  fontSize: 13,
                  lineHeight: 1.7,
                }}
              >
                <strong>Khuyến nghị:</strong>{" "}
                Ưu tiên CBKH có tỷ lệ dưới 70% hoặc chưa cập nhật. Giao việc
                cụ thể, đặt hạn hoàn thành và cập nhật trạng thái sau mỗi đợt
                họp để lãnh đạo theo dõi tiến độ xử lý.
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}

export default TrackingPage
