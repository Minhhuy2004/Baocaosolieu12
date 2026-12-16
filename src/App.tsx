import {
  Component,
  lazy,
  Suspense,
  useState,
  useMemo,
  useRef,
  useEffect,
  useTransition,
  type ErrorInfo,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import type { WorkBook, WorkSheet } from "xlsx"
import initialData from "./initialData.json"
import { isSupabaseConfigured } from "./lib/supabaseConfig"
import { saveReportSnapshot } from "./lib/reportStore"
import { fmtPct, getNumericPct, toNumber } from "./utils/formatters"
import TrackingPage from "./TrackingPage"

const DashboardChart = lazy(() =>
  loadChartRenderer().then((module) => ({ default: module.DashboardChart })),
)
const BieuDoChart = lazy(() =>
  loadChartRenderer().then((module) => ({ default: module.BieuDoChart })),
)

function loadChartRenderer() {
  return import("./chart-renderer").then((module) => {
    const url = new URL(window.location.href)
    if (url.searchParams.has("__asset_reload")) {
      url.searchParams.delete("__asset_reload")
      window.history.replaceState({}, "", url.toString())
    }
    return module
  })
}

// ── TYPES ─────────────────────────────────────────────────────────────────────

export type Metric = {
  dk: number
  kh: number
  giaoTang: number
  th: number
  conTh: number
  soDk: number
  soDauThang: number
  soTuanTruoc: number
  pctHT: number | string | null
}

export type Member = {
  code?: string
  name: string
  fullName: string
  unit: string
  hdv: Metric
  td: Metric
}

export type ReportRow = {
  code?: string
  name: string
  fullName: string
  unit: string
  hdv: Metric
  td: Metric
  kind: "member" | "unit" | "manager" | "total"
}

type Page = "dashboard" | "bieudo" | "solieu" | "xuatpdf" | "theodoi"

type PendingImport = {
  requestId: number
  sourceName: string
  members: Member[]
  rows: ReportRow[]
  warnings: string[]
}

class PageErrorBoundary extends Component<
  { children: ReactNode; pageName: Page },
  { hasError: boolean }
> {
  state = { hasError: false }

  static getDerivedStateFromError() {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(
      `Page rendering failed: ${this.props.pageName}.`,
      error,
      info.componentStack,
    )
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          style={{
            minHeight: 360,
            display: "grid",
            placeItems: "center",
            padding: 32,
            color: "#475569",
            background: "#f8fafc",
            textAlign: "center",
          }}
        >
          <div style={{ maxWidth: 420 }}>
            <div style={{ fontSize: 36, marginBottom: 12 }}>⚠️</div>
            <div
              style={{
                fontSize: 16,
                fontWeight: 700,
                color: "#1e293b",
                marginBottom: 8,
              }}
            >
              Chức năng đang tải lại hoặc gặp sự cố
            </div>
            <div
              style={{
                fontSize: 13,
                color: "#64748b",
                marginBottom: 16,
                lineHeight: 1.5,
              }}
            >
              Hệ thống đã tự động khôi phục. Bạn có thể nhấn thử lại hoặc chọn chức năng khác.
            </div>
            <button
              onClick={() => this.setState({ hasError: false })}
              style={{
                background: "#006b68",
                color: "#fff",
                border: "none",
                borderRadius: 6,
                padding: "8px 20px",
                fontSize: 13,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              Thử lại
            </button>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}

// ── FORMATTERS ────────────────────────────────────────────────────────────────

const fmt1 = (val: number | null | undefined): string => {
  if (val === null || val === undefined || Number.isNaN(val)) return "0.0"
  return val.toLocaleString("en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })
}

const fmt2 = (val: number | null | undefined): string => {
  if (val === null || val === undefined || Number.isNaN(val)) return "0.00"
  return val.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

const pctColor = (p: number) => {
  if (p >= 100) return "#059669"
  if (p >= 70) return "#d97706"
  return "#dc2626"
}
const diffColor = (n: number) => (n >= 0 ? "#059669" : "#dc2626")

const isUnitRow = (name: string) => /^(P\.|PGD\s)/i.test(name.trim())
const isManagerRow = (name: string) => /^(CHỊ\s|A\.CƯỜNG$)/i.test(name.trim())
const isTotalRow = (name: string) => /^TC$/i.test(name.trim())
const getMemberId = (member: Member, index: number) =>
  `${member.code?.trim() || member.fullName}-${index}`

// ── ROBUST EXCEL PARSER ───────────────────────────────────────────────────────

type ExcelHeader = { rowIndex: number; hdvCol: number; tdCol: number }

function findExcelHeader(rows: unknown[][]): ExcelHeader | null {
  for (let index = 0; index < Math.min(rows.length, 10); index++) {
    const row = rows[index]
    if (!Array.isArray(row)) continue
    const hdvCol = row.findIndex((cell) => /h[dđ]v\s*[dđ]k/i.test(String(cell)))
    if (hdvCol < 0) continue
    const foundTdCol = row.findIndex((cell) => /t[dđ]\s*[dđ]k/i.test(String(cell)))
    return { rowIndex: index, hdvCol, tdCol: foundTdCol < 0 ? hdvCol + 9 : foundTdCol }
  }
  return null
}

function parseExcelMetric(row: unknown[], startCol: number): Metric {
  const rawPct = row[startCol + 8]
  let pctHT: Metric["pctHT"] = null
  if (rawPct !== "" && rawPct !== null && rawPct !== undefined) {
    pctHT = typeof rawPct === "string" && rawPct.includes("#")
      ? rawPct.trim()
      : toNumber(rawPct)
  }
  return {
    dk: toNumber(row[startCol]),
    kh: toNumber(row[startCol + 1]),
    giaoTang: toNumber(row[startCol + 2]),
    th: toNumber(row[startCol + 3]),
    conTh: toNumber(row[startCol + 4]),
    soDk: toNumber(row[startCol + 5]),
    soDauThang: toNumber(row[startCol + 6]),
    soTuanTruoc: toNumber(row[startCol + 7]),
    pctHT,
  }
}

function getExcelFullName(row: unknown[], rawName: string): string {
  const fullNameCell = row[22]
  if (typeof fullNameCell === "string" && fullNameCell.trim()) return fullNameCell.trim()
  const lastCell = row.at(-1)
  if (lastCell && typeof lastCell === "string" && lastCell.length > rawName.length) {
    return lastCell.trim()
  }
  return rawName
}

function flushExcelMembers(
  buffer: Member[],
  members: Member[],
  reportRows: ReportRow[],
): void {
  buffer.forEach((member) => {
    members.push(member)
    reportRows.push({ ...member, kind: "member" })
  })
  buffer.length = 0
}

function appendExcelRow(
  rawName: string,
  code: string,
  fullName: string,
  hdv: Metric,
  td: Metric,
  buffer: Member[],
  output: { members: Member[]; reportRows: ReportRow[] },
): void {
  if (isUnitRow(rawName)) {
    buffer.forEach((member) => { member.unit = rawName })
    flushExcelMembers(buffer, output.members, output.reportRows)
    output.reportRows.push({ code, name: rawName, fullName: rawName, unit: rawName, hdv, td, kind: "unit" })
    return
  }
  if (isManagerRow(rawName) || isTotalRow(rawName)) {
    output.reportRows.push({
      code,
      name: rawName,
      fullName: rawName,
      unit: rawName,
      hdv,
      td,
      kind: isManagerRow(rawName) ? "manager" : "total",
    })
    return
  }
  buffer.push({ code, name: rawName, fullName, unit: "", hdv, td })
}

function parseExcelSheet(
  sheet: WorkSheet,
  sheetName: string,
  XLSX: typeof import("xlsx"),
  members: Member[],
  reportRows: ReportRow[],
): void {
  const data = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "" })
  if (!data || data.length < 2) return
  const header = findExcelHeader(data)
  if (!header) return

  const nameCol = header.hdvCol >= 2 ? 1 : 0
  const codeCol = header.hdvCol >= 2 ? 0 : -1
  const buffer: Member[] = []
  const output = { members, reportRows }
  for (let index = header.rowIndex + 1; index < data.length; index++) {
    const row = data[index]
    if (!Array.isArray(row) || !row.length) continue
    const nameValue = row[nameCol]
    const rawName = (typeof nameValue === "string" || typeof nameValue === "number" ? String(nameValue) : "").trim()
    if (!rawName || rawName.toLowerCase() === "tên") continue
    const codeValue = codeCol >= 0 ? row[codeCol] : ""
    const code = typeof codeValue === "string" || typeof codeValue === "number" ? String(codeValue).trim() : ""
    appendExcelRow(
      rawName,
      code,
      getExcelFullName(row, rawName),
      parseExcelMetric(row, header.hdvCol),
      parseExcelMetric(row, header.tdCol),
      buffer,
      output,
    )
  }

  buffer.forEach((member) => {
    if (!member.unit) member.unit = sheetName
  })
  flushExcelMembers(buffer, members, reportRows)
}

export async function parseExcelWorkbook(
  workbook: WorkBook,
): Promise<{ members: Member[]; rows: ReportRow[] }> {
  const XLSX = await import("xlsx")
  const members: Member[] = []
  const rows: ReportRow[] = []

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet) continue
    parseExcelSheet(sheet, sheetName, XLSX, members, rows)
    if (members.length > 0) break
  }
  return { members, rows }
}

function validateImportedMembers(members: Member[]) {
  const warnings: string[] = []
  const codeCounts = new Map<string, number>()

  members.forEach((member) => {
    const code = member.code?.trim()
    if (code) codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1)
  })

  const duplicateCodes = [...codeCounts]
    .filter(([, count]) => count > 1)
    .map(([code]) => code)
  if (duplicateCodes.length) {
    warnings.push(
      `Có ${duplicateCodes.length} mã CBKH bị trùng: ${duplicateCodes.slice(0, 5).join(", ")}${duplicateCodes.length > 5 ? ", ..." : ""}.`,
    )
  }

  const missingUnits = members.filter((member) => !member.unit.trim()).length
  if (missingUnits) {
    warnings.push(`${missingUnits} CBKH chưa được gán đơn vị.`)
  }

  const negativeValues = members.filter((member) =>
    (["hdv", "td"] as const).some((metricName) =>
      (
        [
          "dk",
          "kh",
          "giaoTang",
          "th",
          "conTh",
          "soDk",
          "soDauThang",
          "soTuanTruoc",
        ] as const
      ).some((field) => member[metricName][field] < 0),
    ),
  ).length
  if (negativeValues) {
    warnings.push(
      `${negativeValues} CBKH có chỉ tiêu âm; hãy kiểm tra lại trước khi xác nhận.`,
    )
  }

  return warnings
}

// ── AGGREGATE HELPERS ─────────────────────────────────────────────────────────

const sumMetric = (
  members: Member[],
  type: "hdv" | "td",
  field: keyof Metric,
) =>
  members.reduce((acc, m) => {
    const val = m[type][field]
    return acc + (typeof val === "number" ? val : 0)
  }, 0)

const avgMetricPct = (members: Member[], type: "hdv" | "td") => {
  if (!members.length) return 0
  return (
    members.reduce((acc, m) => acc + getNumericPct(m[type]), 0) / members.length
  )
}

// ── SUB-COMPONENTS ────────────────────────────────────────────────────────────

function KPICard({
  label,
  value,
  sub,
  subColor,
  accent,
}: Readonly<{
  label: string
  value: string
  sub?: string
  subColor?: string
  accent: string
}>) {
  return (
    <div
      style={{
        background: "#fff",
        borderRadius: 10,
        padding: "18px 20px",
        boxShadow: "0 1px 4px rgba(0,0,0,0.07)",
        borderTop: `3px solid ${accent}`,
        display: "flex",
        flexDirection: "column",
        gap: 5,
        minWidth: 0,
      }}
    >
      <div
        style={{
          fontSize: 11,
          fontWeight: 700,
          color: "#9ca3af",
          letterSpacing: 0.8,
          textTransform: "uppercase",
        }}
      >
        {label}
      </div>
      <div
        className="mono"
        style={{
          fontSize: 21,
          fontWeight: 700,
          color: "#111827",
          lineHeight: 1.1,
        }}
      >
        {value}
      </div>
      {sub && (
        <div
          style={{
            fontSize: 12,
            color: subColor || "#6b7280",
            fontWeight: 500,
          }}
        >
          {sub}
        </div>
      )}
    </div>
  )
}

function PctBar({ pct }: { readonly pct: number }) {
  const color = pctColor(pct)
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <div
        style={{
          flex: 1,
          height: 6,
          background: "#e5e7eb",
          borderRadius: 3,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            width: `${Math.min(Math.max(pct, 0), 100)}%`,
            height: "100%",
            background: color,
            borderRadius: 3,
            transition: "width 0.3s",
          }}
        />
      </div>
      <span
        className="mono"
        style={{
          fontSize: 12,
          color,
          fontWeight: 700,
          minWidth: 54,
          textAlign: "right",
        }}
      >
        {pct.toFixed(1)}%
      </span>
    </div>
  )
}

function SectionTitle({ children }: { readonly children: React.ReactNode }) {
  return (
    <div
      style={{
        fontSize: 13,
        fontWeight: 800,
        color: "#1f2937",
        letterSpacing: 0.5,
        marginBottom: 12,
        textTransform: "uppercase",
      }}
    >
      {children}
    </div>
  )
}

function FilterBar({
  selectedDonVi,
  setSelectedDonVi,
  selectedCBKH,
  setSelectedCBKH,
  availableCBKH,
  units,
}: {
  readonly selectedDonVi: string
  readonly setSelectedDonVi: (v: string) => void
  readonly selectedCBKH: string
  readonly setSelectedCBKH: (v: string) => void
  readonly availableCBKH: { id: string; label: string }[]
  readonly units: string[]
}) {
  const sel: React.CSSProperties = {
    border: "1px solid #d1d5db",
    borderRadius: 7,
    padding: "7px 30px 7px 11px",
    fontSize: 13,
    color: "#111827",
    background: "#fff",
    cursor: "pointer",
    fontFamily: '"Times New Roman", Times, serif',
    outline: "none",
    boxShadow: "0 1px 2px rgba(0,0,0,0.05)",
  }
  const lbl: React.CSSProperties = {
    fontSize: 11,
    color: "#6b7280",
    fontWeight: 700,
    letterSpacing: 0.5,
    textTransform: "uppercase",
  }

  return (
    <div
      style={{
        display: "flex",
        gap: 14,
        alignItems: "center",
        flexWrap: "wrap",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
        <span style={lbl}>Đơn vị</span>
        <select
          value={selectedDonVi}
          onChange={(e) => {
            setSelectedDonVi(e.target.value)
            setSelectedCBKH("Tất cả")
          }}
          style={sel}
        >
          <option value="Tất cả">Tất cả đơn vị ({units.length})</option>
          {units.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </select>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
        <span style={lbl}>CBKH</span>
        <select
          value={selectedCBKH}
          onChange={(e) => setSelectedCBKH(e.target.value)}
          style={sel}
        >
          <option value="Tất cả">Tất cả CBKH ({availableCBKH.length})</option>
          {availableCBKH.map((member) => (
            <option key={member.id} value={member.id}>
              {member.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  )
}

function ChartLoadingPlaceholder({ height }: { readonly height: number }) {
  return (
    <output
      aria-label="Đang tải biểu đồ"
      style={{
        height,
        display: "grid",
        placeItems: "center",
        background: "#fff",
        color: "#64748b",
        fontSize: 13,
      }}
    >
      Đang tải biểu đồ...
    </output>
  )
}

// ── DASHBOARD PAGE ────────────────────────────────────────────────────────────

function DashboardPage({ members }: { readonly members: Member[] }) {
  const [tab, setTab] = useState<"hdv" | "td">("hdv")
  const [shouldRenderCharts, setShouldRenderCharts] = useState(false)

  useEffect(() => {
    const timeoutId = window.setTimeout(() => setShouldRenderCharts(true), 250)
    return () => window.clearTimeout(timeoutId)
  }, [])

  const hdvTh = sumMetric(members, "hdv", "th")
  const hdvDk = sumMetric(members, "hdv", "dk")
  const hdvKh = sumMetric(members, "hdv", "kh")
  const hdvConTh = sumMetric(members, "hdv", "conTh")
  const hdvPct = avgMetricPct(members, "hdv")

  const tdTh = sumMetric(members, "td", "th")
  const tdDk = sumMetric(members, "td", "dk")
  const tdKh = sumMetric(members, "td", "kh")
  const tdConTh = sumMetric(members, "td", "conTh")
  const tdPct = avgMetricPct(members, "td")

  const barDataHDV = members.slice(0, 18).map((m) => ({
    name: m.name,
    fullName: m.fullName,
    ĐK: m.hdv.dk,
    KH: m.hdv.kh,
    TH: m.hdv.th,
  }))

  const barDataTD = members.slice(0, 18).map((m) => ({
    name: m.name,
    fullName: m.fullName,
    ĐK: m.td.dk,
    KH: m.td.kh,
    TH: m.td.th,
  }))

  const pctData = useMemo(() => {
    return [...members]
      .sort((a, b) => getNumericPct(b[tab]) - getNumericPct(a[tab]))
      .slice(0, 12)
      .map((m) => ({
        name: m.name,
        fullName: m.fullName,
        pct: getNumericPct(m[tab]),
        th: m[tab].th,
      }))
  }, [members, tab])

  return (
    <div
      style={{
        padding: "22px 26px",
        display: "flex",
        flexDirection: "column",
        gap: 20,
      }}
    >
      {/* KPI Row */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
          gap: 14,
        }}
      >
        <KPICard
          label="HĐV Thực hiện"
          value={`${fmt1(hdvTh)} tỷ`}
          sub={`ĐK: ${fmt1(hdvDk)} · KH: ${fmt1(hdvKh)}`}
          accent="#006b68"
        />
        <KPICard
          label="HĐV % Hoàn thành"
          value={`${hdvPct.toFixed(1)}%`}
          sub="Trung bình CBKH"
          subColor={pctColor(hdvPct)}
          accent="#006b68"
        />
        <KPICard
          label="HĐV Còn lại"
          value={`${fmt1(hdvConTh)} tỷ`}
          sub="Cần thực hiện thêm"
          subColor="#d97706"
          accent="#006b68"
        />
        <KPICard
          label="TD Thực hiện"
          value={`${fmt1(tdTh)} tỷ`}
          sub={`ĐK: ${fmt1(tdDk)} · KH: ${fmt1(tdKh)}`}
          accent="#fdb71a"
        />
        <KPICard
          label="TD % Hoàn thành"
          value={`${tdPct.toFixed(1)}%`}
          sub="Trung bình CBKH"
          subColor={pctColor(tdPct)}
          accent="#fdb71a"
        />
        <KPICard
          label="TD Còn lại"
          value={`${fmt1(tdConTh)} tỷ`}
          sub="Cần thực hiện thêm"
          subColor="#d97706"
          accent="#fdb71a"
        />
      </div>

      {/* Tab Switch */}
      <div
        style={{
          display: "flex",
          gap: 0,
          background: "#e2e8f0",
          borderRadius: 8,
          padding: 3,
          width: "fit-content",
        }}
      >
        {(["hdv", "td"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            style={{
              padding: "8px 24px",
              border: "none",
              borderRadius: 6,
              cursor: "pointer",
              fontSize: 13,
              fontWeight: 700,
              background: tab === t ? "#fff" : "transparent",
              color: tab === t ? "#111827" : "#64748b",
              boxShadow: tab === t ? "0 1px 3px rgba(0,0,0,0.1)" : "none",
              transition: "all 0.15s",
            }}
          >
            {t === "hdv" ? "Huy Động Vốn (HĐV)" : "Tín Dụng (TD)"}
          </button>
        ))}
      </div>

      {/* Charts Row */}
      <div
        style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr", gap: 16 }}
      >
        {/* Bar Chart */}
        <div
          style={{
            background: "#fff",
            borderRadius: 10,
            padding: "20px 16px 16px 8px",
            boxShadow: "0 1px 4px rgba(0,0,0,0.07)",
          }}
        >
          <div style={{ paddingLeft: 12, marginBottom: 14 }}>
            <SectionTitle>
              {tab === "hdv"
                ? "HĐV – So sánh ĐK / KH / TH (CBKH)"
                : "TD – So sánh ĐK / KH / TH (CBKH)"}
            </SectionTitle>
            <div style={{ fontSize: 12, color: "#9ca3af" }}>
              Đơn vị tính: tỷ đồng (hiển thị 18 CBKH đầu)
            </div>
          </div>
          {shouldRenderCharts ? (
            <Suspense fallback={<ChartLoadingPlaceholder height={280} />}>
              <DashboardChart
                data={tab === "hdv" ? barDataHDV : barDataTD}
                actualFill={tab === "hdv" ? "#005855" : "#fdb71a"}
              />
            </Suspense>
          ) : (
            <ChartLoadingPlaceholder height={280} />
          )}
        </div>

        {/* % Hoàn thành Top List */}
        <div
          style={{
            background: "#fff",
            borderRadius: 10,
            padding: "20px 20px 16px",
            boxShadow: "0 1px 4px rgba(0,0,0,0.07)",
            display: "flex",
            flexDirection: "column",
          }}
        >
          <div style={{ marginBottom: 14 }}>
            <SectionTitle>
              {tab === "hdv"
                ? "HĐV – % Hoàn thành dẫn đầu"
                : "TD – % Hoàn thành dẫn đầu"}
            </SectionTitle>
            <div style={{ fontSize: 12, color: "#9ca3af" }}>
              Top CBKH đạt tiến độ cao nhất
            </div>
          </div>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 10,
              overflowY: "auto",
              maxHeight: 280,
            }}
          >
            {pctData.map((d) => (
              <div key={d.fullName}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    marginBottom: 3,
                  }}
                >
                  <span
                    style={{ fontSize: 12, color: "#1e293b", fontWeight: 600 }}
                  >
                    {d.fullName}
                  </span>
                  <span style={{ fontSize: 11, color: "#64748b" }}>
                    TH: {fmt1(d.th)} tỷ
                  </span>
                </div>
                <PctBar pct={d.pct} />
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Summary Table */}
      <div
        style={{
          background: "#fff",
          borderRadius: 10,
          boxShadow: "0 1px 4px rgba(0,0,0,0.07)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            padding: "16px 20px",
            borderBottom: "1px solid #f1f5f9",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <SectionTitle>
            {tab === "hdv"
              ? "Bảng tổng hợp HĐV theo CBKH"
              : "Bảng tổng hợp TD theo CBKH"}
          </SectionTitle>
          <span style={{ fontSize: 12, color: "#94a3b8" }}>
            Tổng cộng {members.length} CBKH
          </span>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ background: "#f8fafc" }}>
                {[
                  "CBKH",
                  "Họ và tên",
                  "Đơn vị",
                  "ĐK",
                  "KH",
                  "Giao tăng",
                  "TH",
                  "Còn TH",
                  "+/- ĐK",
                  "+/- ĐT",
                  "+/- T.Trước",
                  "% HT",
                ].map((h) => (
                  <th
                    key={h}
                    style={{
                      padding: "10px 12px",
                      textAlign:
                        h === "CBKH" || h === "Họ và tên" || h === "Đơn vị"
                          ? "left"
                          : "right",
                      fontSize: 11,
                      fontWeight: 700,
                      color: "#64748b",
                      letterSpacing: 0.3,
                      whiteSpace: "nowrap",
                      borderBottom: "1px solid #e2e8f0",
                    }}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {members.map((m, i) => {
                const d = m[tab]
                const metricValues: [keyof Metric, number][] = [
                  ["dk", d.dk],
                  ["kh", d.kh],
                  ["giaoTang", d.giaoTang],
                  ["th", d.th],
                  ["conTh", d.conTh],
                ]
                const previousValues: [keyof Metric, number][] = [
                  ["soDk", d.soDk],
                  ["soDauThang", d.soDauThang],
                  ["soTuanTruoc", d.soTuanTruoc],
                ]
                return (
                  <tr
                    key={`${m.name}-${i}`}
                    style={{
                      background: i % 2 === 0 ? "#fff" : "#fafafa",
                      transition: "background 0.1s",
                    }}
                  >
                    <td
                      style={{
                        padding: "9px 12px",
                        fontSize: 13,
                        fontWeight: 700,
                        color: "#111827",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {m.name}
                    </td>
                    <td
                      style={{
                        padding: "9px 12px",
                        fontSize: 12,
                        color: "#475569",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {m.fullName}
                    </td>
                    <td
                      style={{
                        padding: "9px 12px",
                        fontSize: 12,
                        color: "#64748b",
                      }}
                    >
                      <span
                        style={{
                          background: "#eff6ff",
                          color: "#1d4ed8",
                          borderRadius: 4,
                          padding: "2px 7px",
                          fontSize: 11,
                          fontWeight: 600,
                        }}
                      >
                        {m.unit}
                      </span>
                    </td>
                    {metricValues.map(([key, v]) => (
                      <td
                        key={key}
                        className="mono"
                        style={{
                          padding: "9px 12px",
                          fontSize: 12,
                          textAlign: "right",
                          color: "#111827",
                        }}
                      >
                        {fmt1(v)}
                      </td>
                    ))}
                    {previousValues.map(([key, v]) => (
                      <td
                        key={key}
                        className="mono"
                        style={{
                          padding: "9px 12px",
                          fontSize: 12,
                          textAlign: "right",
                          color: diffColor(v),
                          fontWeight: 600,
                        }}
                      >
                        {v >= 0 ? "+" : ""}
                        {fmt1(v)}
                      </td>
                    ))}
                    <td style={{ padding: "9px 12px", textAlign: "right" }}>
                      <span
                        className="mono"
                        style={{
                          fontSize: 11,
                          fontWeight: 800,
                          color: pctColor(getNumericPct(d)),
                          background: `${pctColor(getNumericPct(d))}18`,
                          borderRadius: 4,
                          padding: "2px 6px",
                        }}
                      >
                        {fmtPct(d.pctHT)}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr style={{ background: "#0f172a", color: "#fff" }}>
                <td
                  style={{
                    padding: "11px 12px",
                    fontSize: 13,
                    fontWeight: 800,
                  }}
                  colSpan={3}
                >
                  TỔNG CỘNG ({members.length} CBKH)
                </td>
                {getSummaryMetrics(members, tab).map(({ field, value }) => (
                  <td
                    key={field}
                    className="mono"
                    style={{
                      padding: "11px 12px",
                      fontSize: 12,
                      fontWeight: 800,
                      textAlign: "right",
                      color: getSummaryMetricColor(field, value),
                    }}
                  >
                    {field.startsWith("so") && value >= 0 ? "+" : ""}
                    {fmt1(value)}
                  </td>
                ))}
                <td
                  className="mono"
                  style={{
                    padding: "11px 12px",
                    fontSize: 12,
                    fontWeight: 800,
                    textAlign: "right",
                    color: "#6ee7b7",
                  }}
                >
                  {avgMetricPct(members, tab).toFixed(1)}%
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  )
}

// ── BIỂU ĐỒ PAGE ──────────────────────────────────────────────────────────────

type ChartTabId = "compare" | "unit" | "pct" | "conth" | "perday"
type ChartMetric = "hdv" | "td"

function buildCompareData(members: Member[], metric: ChartMetric) {
  return members.slice(0, 20).map((member) => ({
    name: member.name,
    ĐK: member[metric].dk,
    KH: member[metric].kh,
    TH: member[metric].th,
  }))
}

function buildUnitData(members: Member[], units: string[], metric: ChartMetric) {
  return units
    .map((unit) => {
      const unitMembers = members.filter((member) => member.unit === unit)
      return {
        name: unit,
        KH: unitMembers.reduce((sum, member) => sum + member[metric].kh, 0),
        TH: unitMembers.reduce((sum, member) => sum + member[metric].th, 0),
      }
    })
    .filter((data) => data.TH > 0 || data.KH > 0)
}

function buildPctData(members: Member[], metric: ChartMetric) {
  return [...members]
    .sort((a, b) => getNumericPct(b[metric]) - getNumericPct(a[metric]))
    .slice(0, 16)
    .map((member) => ({
      name: member.name,
      fullName: member.fullName,
      "% HT": Number.parseFloat(getNumericPct(member[metric]).toFixed(1)),
    }))
}

function buildConThByMember(members: Member[], metric: ChartMetric) {
  return [...members]
    .sort((a, b) => b[metric].conTh - a[metric].conTh)
    .map((member) => ({
      name: member.name,
      fullName: member.fullName,
      unit: member.unit,
      "Còn TH": Number.parseFloat(member[metric].conTh.toFixed(2)),
    }))
}

function buildConThByUnit(members: Member[], units: string[], metric: ChartMetric) {
  return units
    .map((unit) => {
      const total = members
        .filter((member) => member.unit === unit)
        .reduce((sum, member) => sum + member[metric].conTh, 0)
      return { name: unit, "Còn TH": Number.parseFloat(total.toFixed(2)) }
    })
    .filter((data) => data["Còn TH"] > 0)
    .sort((a, b) => b["Còn TH"] - a["Còn TH"])
}

function buildPerDayByMember(
  members: Member[],
  metric: ChartMetric,
  safeDays: number,
) {
  return [...members]
    .sort((a, b) => b[metric].conTh - a[metric].conTh)
    .map((member) => ({
      name: member.name,
      fullName: member.fullName,
      unit: member.unit,
      "Tỷ/ngày": Number.parseFloat(
        (member[metric].conTh / safeDays).toFixed(4),
      ),
      conTh: member[metric].conTh,
    }))
}

function buildPerDayByUnit(
  members: Member[],
  units: string[],
  metric: ChartMetric,
  safeDays: number,
) {
  return units
    .map((unit) => {
      const total = members
        .filter((member) => member.unit === unit)
        .reduce((sum, member) => sum + member[metric].conTh, 0)
      return {
        name: unit,
        "Tỷ/ngày": Number.parseFloat((total / safeDays).toFixed(4)),
        conTh: total,
      }
    })
    .filter((data) => data.conTh > 0)
    .sort((a, b) => b["Tỷ/ngày"] - a["Tỷ/ngày"])
}

function getChartTitle(chartType: ChartTabId, groupByUnit: boolean) {
  switch (chartType) {
    case "compare":
      return "So sánh ĐK / KH / TH theo CBKH"
    case "unit":
      return "KH và TH theo đơn vị"
    case "pct":
      return "% Hoàn thành kế hoạch (xếp hạng)"
    case "conth":
      return `Số còn thực hiện ${groupByUnit ? "theo đơn vị" : "theo từng CBKH"}`
    case "perday":
      return `Chỉ tiêu phấn đấu mỗi ngày ${groupByUnit ? "theo đơn vị" : "theo CBKH"}`
  }
}

function getRankColor(rank: number) {
  if (rank === 0) return "#dc2626"
  if (rank === 1) return "#d97706"
  return "#374151"
}

function getSummaryMetricColor(field: keyof Metric, value: number) {
  if (field !== "soDk" && field !== "soDauThang" && field !== "soTuanTruoc") {
    return "#fff"
  }
  return value >= 0 ? "#6ee7b7" : "#fca5a5"
}

function getSummaryMetrics(members: Member[], metric: ChartMetric) {
  const fields: (keyof Metric)[] = [
    "dk",
    "kh",
    "giaoTang",
    "th",
    "conTh",
    "soDk",
    "soDauThang",
    "soTuanTruoc",
  ]
  return fields.map((field) => ({
    field,
    value: sumMetric(members, metric, field),
  }))
}

function getReportRowColors(kind: ReportRow["kind"]) {
  if (kind === "total") return { background: "#ffff00", color: "#075b64" }
  if (kind === "manager") return { background: "#088f8f", color: "#ffffff" }
  if (kind === "unit") return { background: "#00b074", color: "#ffffff" }
  return { background: undefined, color: undefined }
}

/** Tính số ngày làm việc (Thứ 2–6) còn lại từ ngày mai đến 31/12 của năm hiện tại. */
function calcWorkingDaysLeft(): number {
  const today = new Date()
  const yearEnd = new Date(today.getFullYear(), 11, 31)
  let count = 0
  const cur = new Date(today)
  cur.setDate(cur.getDate() + 1) // bắt đầu tính từ ngày mai
  while (cur <= yearEnd) {
    const dow = cur.getDay()
    if (dow !== 0 && dow !== 6) count++ // bỏ Chủ nhật (0) và Thứ 7 (6)
    cur.setDate(cur.getDate() + 1)
  }
  return Math.max(count, 1)
}

function BieuDoPage({
  members = [],
  units = [],
}: Readonly<{ members: Member[]; units: string[] }>) {
  const [chartType, setChartType] = useState<ChartTabId>("compare")
  const [metric, setMetric] = useState<ChartMetric>("hdv")
  const [workingDays, setWorkingDays] = useState<number>(calcWorkingDaysLeft)
  const [groupByUnit, setGroupByUnit] = useState<boolean>(false)

  const safeDays = Math.max(workingDays, 1)
  const accentColor = metric === "hdv" ? "#006b68" : "#fdb71a"

  const { compareData, unitData, pctData, conThByMember, conThByUnit, perDayByMember, perDayByUnit } = useMemo(
    () => ({
      compareData: buildCompareData(members, metric),
      unitData: buildUnitData(members, units, metric),
      pctData: buildPctData(members, metric),
      conThByMember: buildConThByMember(members, metric),
      conThByUnit: buildConThByUnit(members, units, metric),
      perDayByMember: buildPerDayByMember(members, metric, safeDays),
      perDayByUnit: buildPerDayByUnit(members, units, metric, safeDays),
    }),
    [members, metric, safeDays, units],
  )

  // ── Active data (dựa vào groupByUnit toggle) ──────────────────────────────
  const activeConTh = groupByUnit ? conThByUnit : conThByMember
  const activePerDay = groupByUnit ? perDayByUnit : perDayByMember

  const totalConTh = conThByMember.reduce((a, d) => a + d["Còn TH"], 0)
  const avgConTh =
    activeConTh.reduce((a, d) => a + d["Còn TH"], 0) /
    Math.max(activeConTh.length, 1)
  const avgPerDay =
    activePerDay.reduce((a, d) => a + d["Tỷ/ngày"], 0) /
    Math.max(activePerDay.length, 1)

  // ── Tab definitions ───────────────────────────────────────────────────────
  const CHART_TABS: { id: ChartTabId; label: string; emoji: string }[] = [
    { id: "compare", label: "ĐK / KH / TH", emoji: "📊" },
    { id: "unit", label: "Theo đơn vị", emoji: "🏢" },
    { id: "pct", label: "% Hoàn thành", emoji: "✅" },
    { id: "conth", label: "Còn thực hiện", emoji: "⏳" },
    { id: "perday", label: "Phấn đấu/ngày", emoji: "🎯" },
  ]

  const isNewTab = chartType === "conth" || chartType === "perday"

  return (
    <div
      style={{
        padding: "22px 26px",
        display: "flex",
        flexDirection: "column",
        gap: 20,
      }}
    >
      {/* ── Header controls ── */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 12,
        }}
      >
        {/* Chart type tabs */}
        <div
          style={{
            display: "flex",
            gap: 0,
            background: "#e2e8f0",
            borderRadius: 8,
            padding: 3,
            flexWrap: "wrap",
          }}
        >
          {CHART_TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setChartType(t.id)}
              style={{
                padding: "8px 14px",
                border: "none",
                borderRadius: 6,
                cursor: "pointer",
                fontSize: 12,
                fontWeight: 700,
                background: chartType === t.id ? "#fff" : "transparent",
                color: chartType === t.id ? "#111827" : "#64748b",
                boxShadow:
                  chartType === t.id ? "0 1px 3px rgba(0,0,0,0.1)" : "none",
                transition: "all 0.15s",
                whiteSpace: "nowrap",
              }}
            >
              {t.emoji} {t.label}
            </button>
          ))}
        </div>

        {/* Right-side controls */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          {/* Working days input — chỉ hiện cho tab Còn TH / Phấn đấu/ngày */}
          {isNewTab && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                background: "#fffbeb",
                border: "1px solid #fbbf24",
                borderRadius: 8,
                padding: "6px 12px",
              }}
            >
              <span style={{ fontSize: 12, color: "#92400e", fontWeight: 600 }}>
                📅 Còn
              </span>
              <input
                type="number"
                min={1}
                max={365}
                value={workingDays}
                onChange={(e) =>
                  setWorkingDays(Math.max(1, Number.parseInt(e.target.value) || 1))
                }
                style={{
                  width: 52,
                  border: "1px solid #fbbf24",
                  borderRadius: 5,
                  padding: "3px 6px",
                  fontSize: 13,
                  fontWeight: 800,
                  color: "#92400e",
                  background: "transparent",
                  textAlign: "center",
                  outline: "none",
                  fontFamily: "'JetBrains Mono', monospace",
                }}
              />
              <span style={{ fontSize: 12, color: "#92400e", fontWeight: 600 }}>
                ngày làm việc
              </span>
            </div>
          )}

          {/* Theo CBKH / Theo đơn vị toggle — chỉ hiện cho tab mới */}
          {isNewTab && (
            <div
              style={{
                display: "flex",
                gap: 0,
                background: "#e2e8f0",
                borderRadius: 8,
                padding: 3,
              }}
            >
              {[
                { val: false, label: "👤 Theo CBKH" },
                { val: true, label: "🏢 Theo đơn vị" },
              ].map((opt) => (
                <button
                  key={String(opt.val)}
                  onClick={() => setGroupByUnit(opt.val)}
                  style={{
                    padding: "6px 12px",
                    border: "none",
                    borderRadius: 6,
                    cursor: "pointer",
                    fontSize: 12,
                    fontWeight: 700,
                    background:
                      groupByUnit === opt.val ? accentColor : "transparent",
                    color: groupByUnit === opt.val ? "#fff" : "#64748b",
                    transition: "all 0.15s",
                    whiteSpace: "nowrap",
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {/* HĐV / TD metric toggle */}
          <div
            style={{
              display: "flex",
              gap: 0,
              background: "#e2e8f0",
              borderRadius: 8,
              padding: 3,
            }}
          >
            {(["hdv", "td"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setMetric(t)}
                style={{
                  padding: "8px 20px",
                  border: "none",
                  borderRadius: 6,
                  cursor: "pointer",
                  fontSize: 13,
                  fontWeight: 700,
                  background:
                    metric === t
                      ? { hdv: "#006b68", td: "#fdb71a" }[t]
                      : "transparent",
                  color:
                    metric === t
                      ? { hdv: "#fff", td: "#1a1a1a" }[t]
                      : "#64748b",
                  transition: "all 0.15s",
                }}
              >
                {t === "hdv" ? "Huy Động Vốn" : "Tín Dụng"}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* ── Main chart card ── */}
      <div
        style={{
          background: "#fff",
          borderRadius: 10,
          padding: "22px 16px 16px 8px",
          boxShadow: "0 1px 4px rgba(0,0,0,0.07)",
        }}
      >
        <div style={{ paddingLeft: 12, marginBottom: 16 }}>
          <SectionTitle>
            {metric === "hdv" ? "HUY ĐỘNG VỐN" : "TÍN DỤNG"} –{" "}
            {getChartTitle(chartType, groupByUnit)}
          </SectionTitle>
          <div style={{ fontSize: 12, color: "#9ca3af" }}>
            {chartType === "compare" && "Đơn vị: tỷ đồng — Top 20 CBKH"}
            {chartType === "unit" && "Đơn vị: tỷ đồng — tổng hợp theo phòng/PGD"}
            {chartType === "pct" && "Xếp hạng từ cao → thấp — Top 16 CBKH"}
            {chartType === "conth" &&
              `Đơn vị: tỷ đồng — 🔴 > 150% TB · 🟡 > TB · 🟢 ≤ TB`}
            {chartType === "perday" &&
              `Tỷ/ngày = Còn TH ÷ ${workingDays} ngày làm việc · 🔴 > 150% TB · 🟡 > TB · 🟢 ≤ TB`}
          </div>
        </div>

        {/* ── Tab: ĐK / KH / TH ── */}
        {chartType === "compare" && (
          <Suspense fallback={<ChartLoadingPlaceholder height={340} />}>
            <BieuDoChart
              kind="compare"
              data={compareData}
              actualFill={metric === "hdv" ? "#005855" : "#fdb71a"}
            />
          </Suspense>
        )}

        {/* ── Tab: Theo đơn vị ── */}
        {chartType === "unit" && (
          <Suspense fallback={<ChartLoadingPlaceholder height={340} />}>
            <BieuDoChart
              kind="unit"
              data={unitData}
              actualFill={metric === "hdv" ? "#005855" : "#fdb71a"}
            />
          </Suspense>
        )}

        {/* ── Tab: % Hoàn thành ── */}
        {chartType === "pct" && (
          <div
            style={{
              padding: "0 14px",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            {pctData.map((d, i) => (
              <div key={`${d.name}-${i}`}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    marginBottom: 4,
                  }}
                >
                  <span
                    style={{ fontSize: 13, color: "#1e293b", fontWeight: 600 }}
                  >
                    {d.fullName} ({d.name})
                  </span>
                  <span
                    className="mono"
                    style={{
                      fontSize: 12,
                      color: pctColor(d["% HT"]),
                      fontWeight: 800,
                    }}
                  >
                    {d["% HT"]}%
                  </span>
                </div>
                <div
                  style={{
                    height: 8,
                    background: "#e2e8f0",
                    borderRadius: 4,
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      width: `${Math.min(Math.max(d["% HT"], 0), 100)}%`,
                      height: "100%",
                      borderRadius: 4,
                      background: pctColor(d["% HT"]),
                      transition: "width 0.4s",
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── Tab: Còn thực hiện (horizontal bar) ── */}
        {chartType === "conth" && (
          <Suspense
            fallback={
              <ChartLoadingPlaceholder
                height={Math.max(320, activeConTh.length * 26)}
              />
            }
          >
            <BieuDoChart
              kind="conth"
              data={activeConTh}
              groupByUnit={groupByUnit}
              average={avgConTh}
            />
          </Suspense>
        )}

        {/* ── Tab: Phấn đấu/ngày (horizontal bar) ── */}
        {chartType === "perday" && (
          <Suspense
            fallback={
              <ChartLoadingPlaceholder
                height={Math.max(320, activePerDay.length * 26)}
              />
            }
          >
            <BieuDoChart
              kind="perday"
              data={activePerDay}
              groupByUnit={groupByUnit}
              average={avgPerDay}
            />
          </Suspense>
        )}
      </div>

      {/* ── Summary strip (chỉ hiện khi tab mới) ── */}
      {isNewTab && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
            gap: 14,
          }}
        >
          {/* Tổng còn TH */}
          <div
            style={{
              background: "#fff",
              borderRadius: 10,
              padding: "16px 20px",
              boxShadow: "0 1px 4px rgba(0,0,0,0.07)",
              borderTop: `3px solid ${accentColor}`,
            }}
          >
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                color: "#9ca3af",
                letterSpacing: 0.8,
                textTransform: "uppercase",
              }}
            >
              Tổng còn thực hiện
            </div>
            <div
              className="mono"
              style={{ fontSize: 22, fontWeight: 800, color: "#111827", marginTop: 4 }}
            >
              {fmt1(totalConTh)} tỷ
            </div>
            <div style={{ fontSize: 12, color: "#64748b", marginTop: 3 }}>
              {metric === "hdv" ? "HĐV" : "Tín dụng"} — toàn chi nhánh
            </div>
          </div>

          {/* Ngày còn lại */}
          <div
            style={{
              background: "#fff",
              borderRadius: 10,
              padding: "16px 20px",
              boxShadow: "0 1px 4px rgba(0,0,0,0.07)",
              borderTop: "3px solid #f59e0b",
            }}
          >
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                color: "#9ca3af",
                letterSpacing: 0.8,
                textTransform: "uppercase",
              }}
            >
              Ngày làm việc còn lại
            </div>
            <div
              className="mono"
              style={{ fontSize: 22, fontWeight: 800, color: "#92400e", marginTop: 4 }}
            >
              {workingDays} ngày
            </div>
            <div style={{ fontSize: 12, color: "#64748b", marginTop: 3 }}>
              Từ hôm nay → 31/12/{new Date().getFullYear()} (T2–T6)
            </div>
          </div>

          {/* TB/ngày toàn CN */}
          <div
            style={{
              background: "#fff",
              borderRadius: 10,
              padding: "16px 20px",
              boxShadow: "0 1px 4px rgba(0,0,0,0.07)",
              borderTop: "3px solid #dc2626",
            }}
          >
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                color: "#9ca3af",
                letterSpacing: 0.8,
                textTransform: "uppercase",
              }}
            >
              Phấn đấu TB toàn CN/ngày
            </div>
            <div
              className="mono"
              style={{ fontSize: 22, fontWeight: 800, color: "#dc2626", marginTop: 4 }}
            >
              {(totalConTh / safeDays).toFixed(3)} tỷ/ngày
            </div>
            <div style={{ fontSize: 12, color: "#64748b", marginTop: 3 }}>
              {fmt1(totalConTh)} tỷ ÷ {workingDays} ngày
            </div>
          </div>

          {/* Top 3 áp lực */}
          <div
            style={{
              background: "#fff",
              borderRadius: 10,
              padding: "16px 20px",
              boxShadow: "0 1px 4px rgba(0,0,0,0.07)",
              borderTop: "3px solid #7c3aed",
            }}
          >
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                color: "#9ca3af",
                letterSpacing: 0.8,
                textTransform: "uppercase",
                marginBottom: 6,
              }}
            >
              Top 3 CBKH còn nhiều nhất
            </div>
            {conThByMember.slice(0, 3).map((d, i) => (
              <div
                key={`${d.name}-${i}`}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginTop: i === 0 ? 0 : 5,
                }}
              >
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 700,
                    color: getRankColor(i),
                  }}
                >
                  {i + 1}. {d.name}
                </span>
                <span
                  className="mono"
                  style={{
                    fontSize: 12,
                    color: i === 0 ? "#dc2626" : "#64748b",
                    fontWeight: 700,
                  }}
                >
                  {fmt1(d["Còn TH"])} tỷ
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}


// ── SỐ LIỆU PAGE ──────────────────────────────────────────────────────────────

function SoLieuPage({
  members,
  units,
}: Readonly<{ members: Member[]; units: string[] }>) {
  const [tab, setTab] = useState<"hdv" | "td">("hdv")

  return (
    <div
      style={{
        padding: "22px 26px",
        display: "flex",
        flexDirection: "column",
        gap: 20,
      }}
    >
      <div
        style={{
          display: "flex",
          gap: 0,
          background: "#e2e8f0",
          borderRadius: 8,
          padding: 3,
          width: "fit-content",
        }}
      >
        {(["hdv", "td"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            style={{
              padding: "8px 24px",
              border: "none",
              borderRadius: 6,
              cursor: "pointer",
              fontSize: 13,
              fontWeight: 700,
              background: tab === t ? "#fff" : "transparent",
              color: tab === t ? "#111827" : "#64748b",
              boxShadow: tab === t ? "0 1px 3px rgba(0,0,0,0.1)" : "none",
              transition: "all 0.15s",
            }}
          >
            {t === "hdv" ? "Huy Động Vốn" : "Tín Dụng"}
          </button>
        ))}
      </div>

      <div
        style={{
          background: "#fff",
          borderRadius: 10,
          boxShadow: "0 1px 4px rgba(0,0,0,0.07)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            padding: "16px 20px",
            borderBottom: "1px solid #f1f5f9",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <SectionTitle>
            Bảng số liệu chi tiết phân bổ theo đơn vị –{" "}
            {tab === "hdv" ? "Huy Động Vốn" : "Tín Dụng"}
          </SectionTitle>
          <span style={{ fontSize: 12, color: "#94a3b8" }}>
            Đơn vị: tỷ đồng · {members.length} CBKH
          </span>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ background: "#f8fafc" }}>
                <th
                  style={{
                    padding: "10px 12px",
                    textAlign: "left",
                    fontSize: 11,
                    fontWeight: 700,
                    color: "#64748b",
                    letterSpacing: 0.3,
                    borderBottom: "1px solid #e2e8f0",
                    whiteSpace: "nowrap",
                  }}
                >
                  CBKH
                </th>
                <th
                  style={{
                    padding: "10px 12px",
                    textAlign: "left",
                    fontSize: 11,
                    fontWeight: 700,
                    color: "#64748b",
                    letterSpacing: 0.3,
                    borderBottom: "1px solid #e2e8f0",
                  }}
                >
                  HỌ VÀ TÊN
                </th>
                <th
                  style={{
                    padding: "10px 12px",
                    textAlign: "left",
                    fontSize: 11,
                    fontWeight: 700,
                    color: "#64748b",
                    letterSpacing: 0.3,
                    borderBottom: "1px solid #e2e8f0",
                  }}
                >
                  ĐƠN VỊ
                </th>
                {[
                  "ĐK",
                  "KH",
                  "GIAO TĂNG",
                  "TH",
                  "CÒN TH",
                  "+/- ĐK",
                  "+/- ĐẦU THÁNG",
                  "+/- TUẦN TRƯỚC",
                  "% HT",
                ].map((h) => (
                  <th
                    key={h}
                    style={{
                      padding: "10px 12px",
                      textAlign: "right",
                      fontSize: 11,
                      fontWeight: 700,
                      color: "#64748b",
                      letterSpacing: 0.3,
                      borderBottom: "1px solid #e2e8f0",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {units.flatMap((unit) => {
                const ums = members.filter((m) => m.unit === unit)
                if (!ums.length) return []
                const unitRow = (
                  <tr
                    key={`unit-${unit}`}
                    style={{ background: "#006b68", color: "#fff" }}
                  >
                    <td
                      colSpan={3}
                      style={{
                        padding: "8px 12px",
                        fontSize: 12,
                        fontWeight: 800,
                        letterSpacing: 0.8,
                      }}
                    >
                      {unit}
                    </td>
                    {getSummaryMetrics(ums, tab).map(({ field, value }) => (
                      <td
                        key={field}
                        className="mono"
                        style={{
                          padding: "8px 12px",
                          fontSize: 12,
                          fontWeight: 800,
                          textAlign: "right",
                          color: getSummaryMetricColor(field, value),
                        }}
                      >
                        {field.startsWith("so") && value >= 0 ? "+" : ""}
                        {fmt1(value)}
                      </td>
                    ))}
                    <td
                      className="mono"
                      style={{
                        padding: "8px 12px",
                        fontSize: 12,
                        fontWeight: 800,
                        textAlign: "right",
                        color: "#6ee7b7",
                      }}
                    >
                      {avgMetricPct(ums, tab).toFixed(1)}%
                    </td>
                  </tr>
                )

                const memberRows = ums.map((m, i) => {
                  const d = m[tab]
                  const memberKey = m.code?.trim() || `${m.name}-${m.fullName}`
                  return (
                    <tr
                      key={`${unit}-${memberKey}`}
                      style={{ background: i % 2 === 0 ? "#fff" : "#fafafa" }}
                    >
                      <td
                        style={{
                          padding: "9px 12px",
                          fontSize: 13,
                          fontWeight: 700,
                          color: "#111827",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {m.name}
                      </td>
                      <td
                        style={{
                          padding: "9px 12px",
                          fontSize: 12,
                          color: "#475569",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {m.fullName}
                      </td>
                      <td
                        style={{
                          padding: "9px 12px",
                          fontSize: 11,
                          color: "#64748b",
                        }}
                      >
                        {m.unit}
                      </td>
                      {(
                        [
                          ["dk", d.dk],
                          ["kh", d.kh],
                          ["giaoTang", d.giaoTang],
                          ["th", d.th],
                          ["conTh", d.conTh],
                        ] as [keyof Metric, number][]
                      ).map(([field, value]) => (
                        <td
                          key={field}
                          className="mono"
                          style={{
                            padding: "9px 12px",
                            fontSize: 12,
                            textAlign: "right",
                            color: "#111827",
                          }}
                        >
                          {fmt1(value)}
                        </td>
                      ))}
                      {(
                        [
                          ["soDk", d.soDk],
                          ["soDauThang", d.soDauThang],
                          ["soTuanTruoc", d.soTuanTruoc],
                        ] as [keyof Metric, number][]
                      ).map(([field, value]) => (
                        <td
                          key={field}
                          className="mono"
                          style={{
                            padding: "9px 12px",
                            fontSize: 12,
                            textAlign: "right",
                            color: diffColor(value),
                            fontWeight: 600,
                          }}
                        >
                          {value >= 0 ? "+" : ""}
                          {fmt1(value)}
                        </td>
                      ))}
                      <td style={{ padding: "9px 12px", textAlign: "right" }}>
                        <span
                          className="mono"
                          style={{
                            fontSize: 11,
                            fontWeight: 800,
                            color: pctColor(getNumericPct(d)),
                            background: `${pctColor(getNumericPct(d))}18`,
                            borderRadius: 4,
                            padding: "2px 6px",
                          }}
                        >
                          {fmtPct(d.pctHT)}
                        </span>
                      </td>
                    </tr>
                  )
                })

                return [unitRow, ...memberRows]
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

// ── EXACT PDF REPORT TABLE (MATCHING PDF SAMPLE 100%) ─────────────────────────

function SingleReportTable({
  rows,
  pageTitle,
  isPortrait = true,
}: Readonly<{
  rows: ReportRow[]
  pageTitle?: string
  isPortrait?: boolean
}>) {
  const border = "1px solid #000000"
  const baseCell: React.CSSProperties = {
    border,
    padding: isPortrait ? "2px 1px" : "2px 1.5px",
    textAlign: "right",
    fontSize: isPortrait ? 7.2 : 8.5,
    lineHeight: 1.15,
    whiteSpace: "nowrap",
    verticalAlign: "middle",
    letterSpacing: isPortrait ? "-0.2px" : "normal",
  }
  const nameCellLeft: React.CSSProperties = {
    ...baseCell,
    textAlign: "left",
    fontWeight: 600,
    fontSize: isPortrait ? 7.2 : 8.5,
    paddingLeft: isPortrait ? 2 : 3,
  }
  const nameCellRight: React.CSSProperties = {
    ...baseCell,
    textAlign: "right",
    fontWeight: 600,
    fontSize: isPortrait ? 7.2 : 8.5,
    paddingRight: isPortrait ? 2 : 3,
  }

  const headers = [
    { id: "hdv-name", label: "Tên", width: "5.8%", align: "center" as const },
    { id: "hdv-dk", label: "HDV ĐK", width: "4.95%", align: "center" as const },
    { id: "hdv-kh", label: "HDV KH", width: "4.95%", align: "center" as const },
    {
      id: "hdv-growth",
      label: "Giao\ntăng (*)",
      width: "4.95%",
      align: "center" as const,
      color: "#d90099",
    },
    { id: "hdv-actual", label: "HĐV TH", width: "4.95%", align: "center" as const },
    { id: "hdv-remaining", label: "Còn TH\nHĐV", width: "4.95%", align: "center" as const },
    { id: "hdv-vs-plan", label: "'+/- so\nĐK", width: "4.95%", align: "center" as const },
    { id: "hdv-vs-month", label: "'+/- so\nĐầu\ntháng", width: "4.95%", align: "center" as const },
    {
      id: "hdv-vs-week",
      label: "'+/- so\ntuần\ntrước",
      width: "4.95%",
      align: "center" as const,
      bg: "#ffff00",
    },
    { id: "hdv-pct", label: "% HT", width: "4.4%", align: "center" as const },
    { id: "td-dk", label: "TD ĐK", width: "4.95%", align: "center" as const },
    { id: "td-kh", label: "TD KH", width: "4.95%", align: "center" as const },
    {
      id: "td-growth",
      label: "Giao\ntăng (*)",
      width: "4.95%",
      align: "center" as const,
      color: "#d90099",
    },
    { id: "td-actual", label: "TD TH", width: "4.95%", align: "center" as const, bg: "#ffff00" },
    { id: "td-remaining", label: "Còn\nTHTD", width: "4.95%", align: "center" as const },
    { id: "td-vs-plan", label: "'+/- so\nĐK", width: "4.95%", align: "center" as const },
    { id: "td-vs-month", label: "'+/- so\nĐầu\ntháng", width: "4.95%", align: "center" as const },
    {
      id: "td-vs-week",
      label: "'+/- so\ntuần\ntrước",
      width: "4.95%",
      align: "center" as const,
      bg: "#ffff00",
    },
    { id: "td-pct", label: "% HT", width: "4.4%", align: "center" as const },
    { id: "td-name", label: "Tên", width: "5.8%", align: "center" as const },
  ]

  const renderMetric = (m: Metric, prefix: string, kind: ReportRow["kind"]) => {
    const isUnit = kind === "unit"
    const isMgr = kind === "manager"
    const isTot = kind === "total"
    const isSummary = isUnit || isMgr || isTot

    const rowColors = getReportRowColors(kind)
    const rowBg = rowColors.background
    const rowColor = rowColors.color

    // Values: 0:dk, 1:kh, 2:giaoTang, 3:th, 4:conTh, 5:soDk, 6:soDauThang, 7:soTuanTruoc
    const vals = [
      m.dk,
      m.kh,
      m.giaoTang,
      m.th,
      m.conTh,
      m.soDk,
      m.soDauThang,
      m.soTuanTruoc,
    ]

    return [
      ...vals.map((val, idx) => {
        let cellBg = rowBg
        let cellColor = rowColor
        let cellWeight = isSummary ? 800 : 400

        if (!isSummary) {
          // Member row specific styles:
          if (idx === 2) {
            // Giao tăng (*)
            cellColor = "#d90099"
          } else if (idx === 4) {
            // Còn TH
            cellBg = "#48c774"
            cellColor = "#ffffff"
          } else if (idx === 5) {
            // +/- so ĐK: amber if > 0
            if (val > 0) cellBg = "#fec84e"
          } else if (idx === 7) {
            // +/- so tuần trước: yellow
            cellBg = "#ffff00"
          }
        }

        return (
          <td
            key={`${prefix}-${idx}`}
            className="mono"
            style={{
              ...baseCell,
              background: cellBg,
              color: cellColor,
              fontWeight: cellWeight,
            }}
          >
            {fmt1(val)}
          </td>
        )
      }),
      // % HT column
      <td
        key={`${prefix}-pct`}
        className="mono"
        style={{
          ...baseCell,
          background: rowBg,
          color: isSummary ? rowColor : "#008000",
          fontWeight: 800,
        }}
      >
        {fmtPct(m.pctHT)}
      </td>,
    ]
  }

  return (
    <div
      className="report-table-wrapper"
      style={{ width: "100%", overflowX: "auto" }}
    >
      <table
        className="report-table"
        style={{
          width: "100%",
          borderCollapse: "collapse",
          tableLayout: "fixed",
          fontFamily: "Arial, sans-serif",
          background: "#fff",
        }}
      >
        <colgroup>
          {headers.map((h) => (
            <col key={h.id} style={{ width: h.width }} />
          ))}
        </colgroup>
        <thead>
          <tr style={{ background: "#ffffff" }}>
            {headers.map((h) => (
              <th
                key={h.id}
                style={{
                  ...baseCell,
                  textAlign: "center",
                  fontSize: isPortrait ? 6.8 : 7.8,
                  fontWeight: 800,
                  height: isPortrait ? 30 : 28,
                  padding: isPortrait ? "1px 0.5px" : "1px 1px",
                  lineHeight: 1.05,
                  whiteSpace: "pre-line",
                  background: h.bg || "#ffffff",
                  color: h.color || "#000000",
                }}
              >
                {h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rIdx) => {
            const isUnit = row.kind === "unit"
            const isMgr = row.kind === "manager"
            const isTot = row.kind === "total"
            const isSummary = isUnit || isMgr || isTot

            const rowColors = getReportRowColors(row.kind)
            const rowBg = rowColors.background
            const rowColor = rowColors.color

            return (
              <tr
                key={`${row.kind}-${row.code?.trim() || row.name}-${row.unit}-${row.fullName}`}
                style={rowBg ? { background: rowBg } : undefined}
              >
                <td
                  style={{
                    ...nameCellLeft,
                    background: rowBg,
                    color: rowColor,
                    fontWeight: isSummary ? 800 : 600,
                  }}
                >
                  {row.name}
                </td>
                {renderMetric(row.hdv, `hdv-${rIdx}`, row.kind)}
                {renderMetric(row.td, `td-${rIdx}`, row.kind)}
                <td
                  style={{
                    ...nameCellRight,
                    background: rowBg,
                    color: rowColor,
                    fontWeight: isSummary ? 800 : 600,
                  }}
                >
                  {row.name}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

// ── SPLIT ROWS BY PAGES (EXACTLY 3 PAGES MATCHING THE MASTER SAMPLE) ─────────

function splitPages(
  rows: ReportRow[],
): { page1: ReportRow[]; page2: ReportRow[]; page3: ReportRow[] } {
  const p1: ReportRow[] = []
  const p2: ReportRow[] = []
  const p3: ReportRow[] = []
  let curPage = 1

  for (const r of rows) {
    if (curPage === 1) {
      p1.push(r)
      if (r.kind === "manager" && /CHỊ\s*THẢO/i.test(r.name)) {
        curPage = 2
      }
    } else if (curPage === 2) {
      p2.push(r)
      if (r.kind === "manager" && /CHỊ\s*HOA/i.test(r.name)) {
        curPage = 3
      }
    } else {
      p3.push(r)
    }
  }

  if (curPage === 1 && p1.length > 30) {
    const third = Math.ceil(p1.length / 3)
    return {
      page1: p1.slice(0, third),
      page2: p1.slice(third, third * 2),
      page3: p1.slice(third * 2),
    }
  }

  return { page1: p1, page2: p2, page3: p3 }
}

function getPrintButtonLabel(
  printScope: "all" | "current",
  orientation: "portrait" | "landscape",
) {
  if (printScope === "all") {
    return orientation === "portrait"
      ? "In khổ dọc (3 trang)"
      : "In khổ ngang (3 trang)"
  }
  return orientation === "portrait"
    ? "In trang đang xem (Khổ dọc)"
    : "In trang đang xem (Khổ ngang)"
}

// ── XUẤT PDF PAGE ─────────────────────────────────────────────────────────────

function XuatPDFPage({
  rows,
  sourceName,
  onUploadExcel,
}: Readonly<{
  rows: ReportRow[]
  sourceName: string
  onUploadExcel: (e: React.ChangeEvent<HTMLInputElement>) => void
}>) {
  const [pageView, setPageView] = useState<"all" | "page1" | "page2" | "page3">(
    "all",
  )
  const [printScope, setPrintScope] = useState<"all" | "current">("all")
  const [orientation, setOrientation] = useState<"portrait" | "landscape">("portrait")
  const [zoom, setZoom] = useState<number>(100)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    previewRef.current?.scrollTo({ top: 0, left: 0, behavior: "auto" })
  }, [pageView, orientation, printScope, zoom])

  const { page1, page2, page3 } = useMemo(() => splitPages(rows), [rows])

  const handlePrint = () => {
    window.print()
  }

  const pagesToRenderScreen = useMemo(() => {
    if (pageView === "page1")
      return [
        {
          num: 1,
          title: "Trang 1: Khối Chị Thảo (P.KHDN, PGD TM, PGD TB)",
          rows: page1,
        },
      ]
    if (pageView === "page2")
      return [
        {
          num: 2,
          title: "Trang 2: Khối Chị Hoa (P.KHCN, PGD HN, PGD LTK)",
          rows: page2,
        },
      ]
    if (pageView === "page3")
      return [
        {
          num: 3,
          title: "Trang 3: Khối Anh Cường (PGD TN, PGD MT, PGD TH) & Tổng cộng",
          rows: page3,
        },
      ]
    return [
      {
        num: 1,
        title: "Trang 1/3: Khối Chị Thảo (P.KHDN, PGD TM, PGD TB)",
        rows: page1,
      },
      {
        num: 2,
        title: "Trang 2/3: Khối Chị Hoa (P.KHCN, PGD HN, PGD LTK)",
        rows: page2,
      },
      {
        num: 3,
        title: "Trang 3/3: Khối Anh Cường (PGD TN, PGD MT, PGD TH) & Tổng cộng",
        rows: page3,
      },
    ]
  }, [pageView, page1, page2, page3])

  // Dedicated pages for print output: either ALL 3 pages (default) or current page
  const pagesToPrint = useMemo(() => {
    if (printScope === "current") {
      return pagesToRenderScreen
    }
    return [
      {
        num: 1,
        title: "Trang 1: Khối Chị Thảo (P.KHDN, PGD TM, PGD TB)",
        rows: page1,
      },
      {
        num: 2,
        title: "Trang 2: Khối Chị Hoa (P.KHCN, PGD HN, PGD LTK)",
        rows: page2,
      },
      {
        num: 3,
        title: "Trang 3: Khối Anh Cường (PGD TN, PGD MT, PGD TH) & Tổng cộng",
        rows: page3,
      },
    ]
  }, [printScope, pagesToRenderScreen, page1, page2, page3])
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        overflow: "auto",
      }}
    >
      {/* Dynamic page orientation style injection */}
      <style>{`
        @page {
          size: ${orientation === "portrait" ? "A4 portrait" : "A4 landscape"};
          margin: ${orientation === "portrait" ? "3mm" : "4mm"};
        }
        @page :left {
          size: ${orientation === "portrait" ? "A4 portrait" : "A4 landscape"};
        }
        @page :right {
          size: ${orientation === "portrait" ? "A4 portrait" : "A4 landscape"};
        }
      `}</style>

      {/* ── DEDICATED PRINT PORTAL ── Render toàn bộ trang in ngoài #root ── */}
      {typeof document !== "undefined" &&
        createPortal(
          <div className="print-portal">
            {pagesToPrint.map((p, idx) => (
              <div
                key={`print-${p.num}`}
                className="pdf-page-sheet"
                style={{
                  pageBreakAfter: idx === pagesToPrint.length - 1 ? "auto" : "always",
                  breakAfter: idx === pagesToPrint.length - 1 ? "auto" : "page",
                }}
              >
                <SingleReportTable
                  rows={p.rows}
                  pageTitle={p.title}
                  isPortrait={orientation === "portrait"}
                />
              </div>
            ))}
          </div>,
          document.body,
        )}

      {/* ── Control Bar (Hidden when printing) ── */}

      <div
        className="no-print"
        style={{
          background: "#ffffff",
          borderBottom: "1px solid #e2e8f0",
          padding: "10px 24px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 12,
          boxShadow: "0 1px 3px rgba(0,0,0,0.05)",
          zIndex: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div>
            <div
              style={{
                fontSize: 16,
                fontWeight: 800,
                color: "#0f172a",
                display: "flex",
                alignItems: "center",
                gap: 8,
              }}
            >
              <span>Xem trước & Xuất PDF</span>
              <span
                style={{
                  fontSize: 11,
                  background: orientation === "portrait" ? "#006b68" : "#005855",
                  color: "#ffffff",
                  padding: "2px 8px",
                  borderRadius: 12,
                  fontWeight: 800,
                }}
              >
                {orientation === "portrait"
                  ? "Khổ dọc A4 (3 trang - 70 dòng)"
                  : "Khổ ngang A4 (3 trang - 70 dòng)"}
              </span>
            </div>
            <div style={{ fontSize: 12, color: "#64748b", marginTop: 2 }}>
              Đầy đủ 57 CBKH · 9 Đơn vị · 3 Khối Quản lý · 1 Tổng cộng (
              {sourceName})
            </div>
          </div>
        </div>

        {/* Action Controls */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          {/* Orientation switch tabs */}
          <div
            style={{
              display: "flex",
              background: "#f1f5f9",
              borderRadius: 8,
              padding: 3,
            }}
          >
            {[
              { id: "portrait" as const, label: "📄 Khổ dọc" },
              { id: "landscape" as const, label: "📑 Khổ ngang" },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setOrientation(tab.id)}
                style={{
                  padding: "6px 12px",
                  border: "none",
                  borderRadius: 6,
                  cursor: "pointer",
                  fontSize: 12,
                  fontWeight: 700,
                  background: orientation === tab.id ? "#006b68" : "transparent",
                  color: orientation === tab.id ? "#ffffff" : "#64748b",
                  boxShadow:
                    orientation === tab.id ? "0 1px 2px rgba(0,0,0,0.12)" : "none",
                  transition: "all 0.15s",
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Page switch tabs */}
          <div
            style={{
              display: "flex",
              background: "#f1f5f9",
              borderRadius: 8,
              padding: 3,
            }}
          >
            {[
              { id: "all" as const, label: "Tất cả 3 trang" },
              { id: "page1" as const, label: "Trang 1 (Chị Thảo)" },
              { id: "page2" as const, label: "Trang 2 (Chị Hoa)" },
              { id: "page3" as const, label: "Trang 3 (A.Cường & TC)" },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setPageView(tab.id)}
                style={{
                  padding: "6px 12px",
                  border: "none",
                  borderRadius: 6,
                  cursor: "pointer",
                  fontSize: 12,
                  fontWeight: 700,
                  background: pageView === tab.id ? "#ffffff" : "transparent",
                  color: pageView === tab.id ? "#0f172a" : "#64748b",
                  boxShadow:
                    pageView === tab.id ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                  transition: "all 0.15s",
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Print Scope Selector */}
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <select
              value={printScope}
              onChange={(e) =>
                setPrintScope(e.target.value as "all" | "current")
              }
              style={{
                border: "1px solid #cbd5e1",
                borderRadius: 7,
                padding: "6px 28px 6px 10px",
                fontSize: 12,
                fontWeight: 700,
                color: "#004040",
                background: "#f8fafc",
                cursor: "pointer",
              }}
            >
              <option value="all">In toàn bộ số liệu (3 trang)</option>
              <option value="current">Chỉ in trang đang xem</option>
            </select>
          </div>

          {/* Zoom buttons */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 4,
              background: "#f1f5f9",
              borderRadius: 8,
              padding: "3px 8px",
            }}
          >
            <span
              style={{
                fontSize: 11,
                color: "#64748b",
                fontWeight: 600,
                marginRight: 2,
              }}
            >
              Thu phóng:
            </span>
            {[80, 90, 100, 110].map((z) => (
              <button
                key={z}
                onClick={() => setZoom(z)}
                style={{
                  padding: "4px 8px",
                  border: "none",
                  borderRadius: 4,
                  cursor: "pointer",
                  fontSize: 11,
                  fontWeight: 700,
                  background: zoom === z ? "#ffffff" : "transparent",
                  color: zoom === z ? "#005855" : "#64748b",
                  boxShadow: zoom === z ? "0 1px 2px rgba(0,0,0,0.08)" : "none",
                }}
              >
                {z}%
              </button>
            ))}
          </div>

          {/* Nạp Excel Button */}
          <button
            onClick={() => fileInputRef.current?.click()}
            style={{
              background: "#006b68",
              color: "#ffffff",
              border: "none",
              borderRadius: 8,
              padding: "7px 12px",
              fontSize: 12,
              fontWeight: 700,
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              gap: 6,
              boxShadow: "0 1px 2px rgba(0,0,0,0.05)",
            }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            Nạp Excel mới
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls"
            onChange={onUploadExcel}
            style={{ display: "none" }}
          />

          {/* Print / Export Button */}
          <button
            onClick={handlePrint}
            style={{
              background: "#006b68",
              color: "#ffffff",
              border: "none",
              borderRadius: 8,
              padding: "8px 18px",
              fontSize: 13,
              fontWeight: 800,
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              gap: 8,
              boxShadow: "0 2px 5px rgba(0,107,104,0.35)",
              transition: "background 0.15s",
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "#004d4b")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "#006b68")}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <polyline points="6 9 6 2 18 2 18 9" />
              <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
              <rect x="6" y="14" width="12" height="8" />
            </svg>
            {getPrintButtonLabel(printScope, orientation)}
          </button>
        </div>
      </div>

      {/* ── Screen Document Viewport ── */}
      <div
        ref={previewRef}
        className="pdf-preview-container"
        style={{
          flex: 1,
          overflowY: "auto",
          background: "#eef2f7",
          padding: "24px 20px 40px",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 24,
          minHeight: 0,
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: orientation === "portrait" ? 1000 : 1400,
            display: "flex",
            flexDirection: "column",
            gap: 0,
            transition: "max-width 0.25s ease",
            transformOrigin: "top center",
            transform: zoom === 100 ? "none" : `scale(${zoom / 100})`,
          }}
        >
          {pagesToRenderScreen.map((page) => (
            <div
              key={page.num}
              className="pdf-page-sheet"
              style={{
                background: "#ffffff",
                border: "none",
                borderRadius: 0,
                boxShadow: "none",
                padding: 0,
                width: "100%",
                boxSizing: "border-box",
                display: "flex",
                flexDirection: "column",
                gap: 0,
                minHeight: orientation === "portrait" ? 1120 : 760,
              }}
            >
              {/* The exact report table matching the reference PDF sample */}
              <SingleReportTable
                rows={page.rows}
                pageTitle={page.title}
                isPortrait={orientation === "portrait"}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

// ── SIDEBAR ───────────────────────────────────────────────────────────────────

const NAV: { id: Page; label: string; icon: React.ReactElement }[] = [
  {
    id: "dashboard",
    label: "Tổng quan",
    icon: (
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="14" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
      </svg>
    ),
  },
  {
    id: "bieudo",
    label: "Biểu đồ",
    icon: (
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <line x1="18" y1="20" x2="18" y2="10" />
        <line x1="12" y1="20" x2="12" y2="4" />
        <line x1="6" y1="20" x2="6" y2="14" />
        <line x1="2" y1="20" x2="22" y2="20" />
      </svg>
    ),
  },
  {
    id: "solieu",
    label: "Số liệu chi tiết",
    icon: (
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <path d="M9 3H5a2 2 0 00-2 2v4m6-6h10a2 2 0 012 2v4M9 3v18m0 0h10a2 2 0 002-2V9M9 21H5a2 2 0 01-2-2V9m0 0h18" />
      </svg>
    ),
  },
  {
    id: "theodoi",
    label: "Theo dõi",
    icon: (
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <path d="M4 19V5m0 14h17" />
        <path d="m7 15 4-4 3 2 6-7" />
        <circle cx="20" cy="6" r="1" />
      </svg>
    ),
  },
  {
    id: "xuatpdf",
    label: "Xuất PDF",
    icon: (
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="16" y1="13" x2="8" y2="13" />
        <line x1="16" y1="17" x2="8" y2="17" />
        <polyline points="10 9 9 9 8 9" />
      </svg>
    ),
  },
]

function Sidebar({
  page,
  setPage,
}: Readonly<{ page: Page; setPage: (p: Page) => void }>) {
  return (
    <aside
      className="app-sidebar no-print"
      style={{
        width: 225,
        background: "#004845",
        display: "flex",
        flexDirection: "column",
        flexShrink: 0,
        height: "100vh",
        position: "sticky",
        top: 0,
        borderRight: "1px solid rgba(0,0,0,0.1)",
      }}
    >
      {/* ── PHẦN TRÊN: Logo BIDV ── */}
      <div
        style={{
          padding: "14px 14px",
          borderBottom: "1px solid rgba(255,255,255,0.10)",
        }}
      >
        {/* Logo BIDV + tên hệ thống */}
        <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 12 }}>
          <img
            src={`${import.meta.env.BASE_URL}bidv-flower.png`}
            alt="BIDV"
            style={{ width: 28, height: 28, objectFit: "contain", flexShrink: 0 }}
          />
          <div>
            <div style={{ fontSize: 13, fontWeight: 900, letterSpacing: 2, color: "#fdb71a", lineHeight: 1 }}>
              BIDV
            </div>
            <div style={{ fontSize: 10, color: "#bfe3e1", fontWeight: 500, lineHeight: 1.3, marginTop: 2 }}>
              Hệ thống Báo cáo Số liệu
            </div>
          </div>
        </div>
      </div>

      {/* ── PHẦN GIỮA: khoảng đệm đẩy nav xuống đáy ── */}
      <div style={{ flex: 1 }} />

      {/* ── PHẦN DƯỚI: Menu + footer ── */}
      <div>
        <nav style={{ padding: "10px 0" }}>
          {NAV.map((item) => {
            const isActive = page === item.id
            return (
              <button
                key={item.id}
                onClick={() => setPage(item.id)}
                aria-current={isActive ? "page" : undefined}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  width: "100%",
                  padding: "11px 18px",
                  border: "none",
                  cursor: "pointer",
                  textAlign: "left",
                  background: isActive ? "rgba(253,183,26,0.15)" : "transparent",
                  borderLeft: isActive
                    ? "3.5px solid #fdb71a"
                    : "3.5px solid transparent",
                  color: isActive ? "#fdb71a" : "#b2d6d4",
                  fontSize: 13,
                  fontWeight: isActive ? 700 : 500,
                  transition: "all 0.18s ease",
                  fontFamily: '"Times New Roman", Times, serif',
                }}
                onMouseEnter={(e) => {
                  if (!isActive) {
                    e.currentTarget.style.color = "#ffffff"
                    e.currentTarget.style.background = "rgba(255,255,255,0.06)"
                  }
                }}
                onMouseLeave={(e) => {
                  if (!isActive) {
                    e.currentTarget.style.color = "#b2d6d4"
                    e.currentTarget.style.background = "transparent"
                  }
                }}
              >
                <span style={{ opacity: isActive ? 1 : 0.75 }}>
                  {item.icon}
                </span>
                {" "}{item.label}
              </button>
            )
          })}
        </nav>

        <div
          style={{
            padding: "10px 18px",
            borderTop: "1px solid rgba(255,255,255,0.08)",
            color: "#80b8b5",
            fontSize: 11,
            fontWeight: 600,
          }}
        >
          Báo cáo HĐV &amp; TD chuẩn
        </div>
      </div>
    </aside>
  )
}

// ── MAIN APPLICATION ──────────────────────────────────────────────────────────

function LoginScreen({
  onLogin,
  backendConfigured,
}: Readonly<{
  onLogin: (
    email: string,
    password: string,
    remember: boolean,
  ) => Promise<string | null>
  backendConfigured: boolean
}>) {
  const [showPassword, setShowPassword] = useState(false)
  const [message, setMessage] = useState("")
  const [isSubmitting, setIsSubmitting] = useState(false)

  const handleSubmit = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    const emailValue = formData.get("email")
    const passwordValue = formData.get("password")
    const email =
      typeof emailValue === "string" ? emailValue.trim().toLowerCase() : ""
    const password = typeof passwordValue === "string" ? passwordValue : ""
    const remember = formData.get("remember") === "on"

    if (!password) {
      setMessage("Vui lòng nhập mật khẩu để đăng nhập.")
      return
    }

    setIsSubmitting(true)
    setMessage("")
    try {
      const errorMessage = await onLogin(email, password, remember)
      if (errorMessage) setMessage(errorMessage)
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="login-screen">
      <section className="login-showcase" aria-label="Giới thiệu hệ thống">
        <div className="login-showcase__glow login-showcase__glow--one" />
        <div className="login-showcase__glow login-showcase__glow--two" />
        <div className="login-brand">
          <img
            src={`${import.meta.env.BASE_URL}bidv-flower.png`}
            alt=""
            className="login-brand__flower"
          />
          <span className="login-brand__name">BIDV</span>
          <span className="login-brand__divider" />
          <span className="login-brand__unit">NGÂN HÀNG BÁN LẺ</span>
        </div>

        <div className="login-showcase__content">
          <span className="login-eyebrow">
            <span className="login-eyebrow__dot" />
            <span>KHÔNG GIAN LÀM VIỆC SỐ</span>
          </span>
          <h1>
            Số liệu rõ ràng.
            <br />
            <span>Quyết định vững vàng.</span>
          </h1>
          <p>
            Theo dõi, phân tích và quản lý báo cáo huy động vốn, tín dụng khách
            hàng trên cùng một nền tảng.
          </p>

          <div className="login-preview" aria-label="Minh họa báo cáo">
            <div className="login-preview__top">
              <div>
                <span className="login-preview__caption">TỔNG QUAN BÁO CÁO</span>
                <strong>Kết quả kinh doanh</strong>
              </div>
              <span className="login-preview__period">Tháng 10</span>
            </div>
            <div className="login-preview__metrics">
              <div className="login-preview__metric">
                <span>HUY ĐỘNG VỐN</span>
                <strong>128,6 <small>tỷ</small></strong>
                <em>↗ 12,8% <span>so với kế hoạch</span></em>
              </div>
              <div className="login-preview__metric">
                <span>TÍN DỤNG</span>
                <strong>96,2 <small>tỷ</small></strong>
                <em>↗ 8,4% <span>so với kế hoạch</span></em>
              </div>
            </div>
            <div className="login-preview__chart">
              <div className="login-preview__chart-label">
                <span>Tiến độ thực hiện</span>
                <strong>82%</strong>
              </div>
              <div className="login-preview__chart-track">
                <span />
              </div>
              <div className="login-preview__chart-months">
                <span>T.07</span><span>T.08</span><span>T.09</span><span>T.10</span>
              </div>
            </div>
          </div>
        </div>

        <div className="login-showcase__footer">
          <span>© BIDV · Hệ thống báo cáo số liệu CBKH</span>
          <span className="login-secure">
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M10 2.5 4 5v4.2c0 4 2.6 6.8 6 8.3 3.4-1.5 6-4.3 6-8.3V5l-6-2.5Z" />
              <path d="m7.5 10 1.7 1.7 3.5-3.5" />
            </svg>
            Kết nối an toàn
          </span>
        </div>
      </section>

      <section className="login-panel" aria-labelledby="login-title">
        <div className="login-panel__mobile-brand">
          <img src={`${import.meta.env.BASE_URL}bidv-flower.png`} alt="" />
          <strong>BIDV</strong>
        </div>
        <div className="login-form-wrap">
          <div className="login-form-heading">
            <span className="login-form-heading__icon" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M12 3 4 6.5v5.2c0 4.4 3.4 7.8 8 9.3 4.6-1.5 8-4.9 8-9.3V6.5L12 3Z" />
                <path d="m9 12 2 2 4-4" />
              </svg>
            </span>
            <span>CHÀO MỪNG BẠN</span>
          </div>
          <h2 id="login-title">Đăng nhập</h2>
          <p className="login-form-subtitle">
            Đăng nhập để truy cập hệ thống báo cáo số liệu.
          </p>

          <form
            className="login-form"
            onSubmit={handleSubmit}
            autoComplete="off"
          >
            <label htmlFor="login-email">Email BIDV</label>
            <div className="login-input-wrap">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="8" r="3.5" />
                <path d="M5 20v-1.5a7 7 0 0 1 14 0V20Z" />
              </svg>
              <input
                id="login-email"
                name="email"
                type="email"
                autoComplete="off"
                placeholder="tenso@bidv.com.vn"
                required
              />
            </div>

            <div className="login-password-label">
              <label htmlFor="login-password">Mật khẩu</label>
              <button
                type="button"
                className="login-forgot"
                onClick={() =>
                  setMessage(
                    "Vui lòng liên hệ quản trị viên để được hỗ trợ khôi phục mật khẩu.",
                  )
                }
              >
                Quên mật khẩu?
              </button>
            </div>
            <div className="login-input-wrap">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="5" y="10" width="14" height="11" rx="2" />
                <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2" />
              </svg>
              <input
                id="login-password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                placeholder="Nhập mật khẩu"
                required
              />
              <button
                type="button"
                className="login-input-action"
                aria-label={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                onClick={() => setShowPassword((visible) => !visible)}
              >
                {showPassword ? (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m3 3 18 18M10.6 10.6a2 2 0 0 0 2.8 2.8" />
                    <path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c5 0 8.5 5 8.5 7s-1.2 3.5-3.1 4.9M6.2 6.2C3.8 7.6 2.5 10 2.5 12c0 2 3.5 7 9.5 7 1.2 0 2.3-.2 3.3-.6" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M2.5 12s3.5-7 9.5-7 9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7Z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>

            <label className="login-remember">
              <input type="checkbox" name="remember" />
              <span className="login-remember__box" aria-hidden="true">
                <svg viewBox="0 0 16 16"><path d="m3 8 3.2 3.2L13 4.5" /></svg>
              </span>
              <span>Ghi nhớ đăng nhập</span>
            </label>

            {message && (
              <output className="login-message">
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <circle cx="10" cy="10" r="7.5" />
                  <path d="M10 6v4m0 3h.01" />
                </svg>
                {message}
              </output>
            )}

            {!backendConfigured && (
              <p className="login-message" role="alert">
                Backend Supabase chưa được cấu hình. Hãy thêm URL và anon key
                của dự án Supabase trước khi đăng nhập.
              </p>
            )}

            <button
              type="submit"
              className="login-submit"
              disabled={!backendConfigured || isSubmitting}
            >
              {isSubmitting ? "Đang xác thực..." : "Đăng nhập"}
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M4 10h12m-5-5 5 5-5 5" />
              </svg>
            </button>
          </form>

          <div className="login-help">
            <span className="login-help__icon" aria-hidden="true">?</span>
            <p>
              Cần hỗ trợ truy cập?
              <br />
              <span>Liên hệ quản trị viên hệ thống.</span>
            </p>
          </div>
        </div>

        <div className="login-panel__footer">
          <span>Hệ thống Báo cáo Số liệu CBKH</span>
          <span>Phiên bản 1.0</span>
        </div>
      </section>
    </main>
  )
}

export default function App() {
  const [page, setPage] = useState<Page>("dashboard")
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false)
  const [isPagePending, startPageTransition] = useTransition()
  const mainContentRef = useRef<HTMLElement>(null)
  const [selectedDonVi, setSelectedDonVi] = useState("Tất cả")
  const [selectedCBKH, setSelectedCBKH] = useState("Tất cả")
  const [searchQuery, setSearchQuery] = useState("")
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [storageWarning, setStorageWarning] = useState("")
  const [isCheckingSession, setIsCheckingSession] =
    useState(isSupabaseConfigured)
  const [currentUserEmail, setCurrentUserEmail] = useState("")
  const [isAuthenticated, setIsAuthenticated] = useState(false)

  useEffect(() => {
    let isActive = true
    let unsubscribe: (() => void) | undefined

    const initializeAuth = async () => {
      try {
        const { supabase } = await import("./lib/supabase")
        if (!isActive) return
        if (!supabase) {
          setIsCheckingSession(false)
          return
        }

        const {
          data: { subscription },
        } = supabase.auth.onAuthStateChange((_event, session) => {
          if (!isActive) return
          setCurrentUserEmail(session?.user.email ?? "")
          setIsAuthenticated(Boolean(session?.user))
          setIsCheckingSession(false)
        })
        unsubscribe = () => subscription.unsubscribe()

        const { data, error } = await supabase.auth.getSession()
        if (!isActive) return
        if (error) {
          console.error("Unable to restore the Supabase session.", error)
          setStorageWarning(
            "Không thể khôi phục phiên đăng nhập. Vui lòng đăng nhập lại.",
          )
        }
        setCurrentUserEmail(data.session?.user.email ?? "")
        setIsAuthenticated(Boolean(data.session?.user))
        setIsCheckingSession(false)
      } catch (error) {
        if (!isActive) return
        console.error("Unable to check the Supabase session.", error)
        setStorageWarning(
          "Không thể kết nối dịch vụ xác thực. Vui lòng kiểm tra kết nối mạng và thử lại.",
        )
        setIsCheckingSession(false)
      }
    }

    if (isSupabaseConfigured) void initializeAuth()

    return () => {
      isActive = false
      unsubscribe?.()
    }
  }, [])

  const handleLogin = async (
    email: string,
    password: string,
    remember: boolean,
  ): Promise<string | null> => {
    const normalizedEmail = email.trim().toLowerCase()
    try {
      const {
        consumeAuthStorageWarning,
        setAuthRememberPreference,
        supabase,
      } = await import("./lib/supabase")
      if (!supabase) {
        return "Backend Supabase chưa được cấu hình. Hãy thêm URL và anon key của dự án trước khi đăng nhập."
      }

      setAuthRememberPreference(remember)
      const { error } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password,
      })
      if (error) {
        if (error.message.includes("Invalid login credentials")) {
          return "Email hoặc mật khẩu không đúng. Vui lòng kiểm tra lại thông tin."
        }
        if (error.message.includes("Email not confirmed")) {
          return "Email chưa được xác nhận. Vui lòng kiểm tra hộp thư của bạn."
        }
        if (error.message.toLowerCase().includes("too many requests")) {
          return "Bạn đã thử đăng nhập nhiều lần. Vui lòng đợi một lúc rồi thử lại."
        }
        console.error("Supabase sign-in failed.", error)
        return "Đăng nhập chưa thành công. Vui lòng thử lại hoặc liên hệ quản trị viên."
      }

      setStorageWarning(
        consumeAuthStorageWarning()
          ? "Trình duyệt đang chặn lưu phiên. Bạn vẫn dùng được trong tab này, nhưng sẽ cần đăng nhập lại khi tải lại trang."
          : "",
      )
      return null
    } catch (error) {
      console.error("Unable to reach Supabase Auth.", error)
      return "Không thể kết nối dịch vụ đăng nhập. Hãy kiểm tra mạng và thử lại."
    }
  }

  const handleLogout = async () => {
    try {
      const { supabase } = await import("./lib/supabase")
      if (!supabase) return

      const { error } = await supabase.auth.signOut()
      if (error) {
        console.error("Supabase sign-out failed.", error)
        setStorageWarning("Không thể đăng xuất. Vui lòng thử lại.")
        return
      }
      setStorageWarning("")
    } catch (error) {
      console.error("Unable to reach Supabase Auth while signing out.", error)
      setStorageWarning("Không thể kết nối để đăng xuất. Vui lòng thử lại.")
    }
  }

  useEffect(() => {
    if (typeof window === "undefined") return

    const params = new URLSearchParams(window.location.search)

    if (isAuthenticated) {
      params.set("view", "reports")
      const nextUrl = `${window.location.pathname}?${params.toString()}`
      if (window.location.href !== `${window.location.origin}${nextUrl}`) {
        window.history.replaceState({}, "", nextUrl)
      }
      return
    }

    params.delete("view")
    const nextUrl = params.toString()
      ? `${window.location.pathname}?${params.toString()}`
      : window.location.pathname
    window.history.replaceState({}, "", nextUrl)
  }, [isAuthenticated])

  // Load verified authentic initial data directly matching the master Excel/PDF
  const [members, setMembers] = useState<Member[]>(
    initialData.members as Member[],
  )
  const [sourceRows, setSourceRows] = useState<ReportRow[]>(
    initialData.rows as ReportRow[],
  )
  const [sourceName, setSourceName] = useState(
    "Dữ liệu báo cáo chuẩn (SO LIEU.xlsx)",
  )
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null)
  const [isConfirmingImport, setIsConfirmingImport] = useState(false)
  const [trackingRefreshToken, setTrackingRefreshToken] = useState(0)
  const [importError, setImportError] = useState("")
  const [importSuccess, setImportSuccess] = useState("")
  const importNoticeTimeoutRef = useRef<number | null>(null)
  const importRequestIdRef = useRef(0)

  useEffect(
    () => () => {
      importRequestIdRef.current += 1
      if (importNoticeTimeoutRef.current !== null) {
        window.clearTimeout(importNoticeTimeoutRef.current)
      }
    },
    [],
  )

  const units = useMemo(
    () => [...new Set(members.map((member) => member.unit))],
    [members],
  )

  const handleExcelUpload = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file) return

    const requestId = ++importRequestIdRef.current
    if (importNoticeTimeoutRef.current !== null) {
      window.clearTimeout(importNoticeTimeoutRef.current)
      importNoticeTimeoutRef.current = null
    }
    setImportError("")
    setImportSuccess("")
    setPendingImport(null)

    try {
      const XLSX = await import("xlsx")
      const buffer = await file.arrayBuffer()
      const workbook = XLSX.read(buffer, { type: "array" })
      const parsed = await parseExcelWorkbook(workbook)

      if (!parsed.members.length) {
        throw new Error(
          "Không thể tìm thấy cấu trúc bảng hợp lệ (cột HDV ĐK, TD ĐK).",
        )
      }

      if (requestId !== importRequestIdRef.current) return
      setPendingImport({
        requestId,
        sourceName: file.name,
        members: parsed.members,
        rows: parsed.rows,
        warnings: validateImportedMembers(parsed.members),
      })
    } catch (error) {
      if (requestId !== importRequestIdRef.current) return
      setImportError(
        error instanceof Error ? error.message : "Không thể đọc file Excel.",
      )
      importNoticeTimeoutRef.current = window.setTimeout(() => {
        if (requestId !== importRequestIdRef.current) return
        setImportError("")
        importNoticeTimeoutRef.current = null
      }, 6000)
    }
  }

  const confirmExcelImport = async () => {
    const pending = pendingImport
    if (
      !pending ||
      isConfirmingImport ||
      pending.requestId !== importRequestIdRef.current
    ) {
      return
    }

    setIsConfirmingImport(true)
    let historyWarning = ""
    try {
      await saveReportSnapshot(
        pending.sourceName,
        pending.members,
        pending.rows,
      )
      setTrackingRefreshToken((token) => token + 1)
    } catch (error) {
      console.error(
        "Excel was parsed but its shared history could not be saved.",
        error,
      )
      historyWarning =
        " Không lưu được lịch sử dùng chung; hãy kiểm tra migration Supabase. Chi tiết: " +
        (error instanceof Error ? error.message : "lỗi không xác định.")
    } finally {
      setIsConfirmingImport(false)
    }

    if (pending.requestId !== importRequestIdRef.current) return
    setMembers(pending.members)
    setSourceRows(pending.rows)
    setSelectedDonVi("Tất cả")
    setSelectedCBKH("Tất cả")
    setSourceName(pending.sourceName)
    setPendingImport(null)
    setImportSuccess(
      `Đã nạp ${pending.members.length} CBKH và ${pending.rows.length} dòng báo cáo từ ${pending.sourceName}.`,
    )
    setImportError(historyWarning)
    importNoticeTimeoutRef.current = window.setTimeout(() => {
      if (pending.requestId !== importRequestIdRef.current) return
      setImportSuccess("")
      setImportError("")
      importNoticeTimeoutRef.current = null
    }, 10000)
  }

  const availableCBKH = useMemo(() => {
    const source = members
      .map((member, index) => ({ member, index }))
      .filter(
        ({ member }) =>
          selectedDonVi === "Tất cả" || member.unit === selectedDonVi,
      )
    const nameCounts = new Map<string, number>()
    source.forEach(({ member }) => {
      nameCounts.set(member.name, (nameCounts.get(member.name) ?? 0) + 1)
    })
    return source.map(({ member, index }) => {
      const codeSuffix = member.code ? ` (${member.code})` : ""
      const label =
        (nameCounts.get(member.name) ?? 0) > 1
          ? `${member.name} — ${member.fullName}${codeSuffix}`
          : member.name
      return { id: getMemberId(member, index), label }
    })
  }, [members, selectedDonVi])

  const filteredMembers = useMemo(() => {
    const normalizedSearch = searchQuery.trim().toLocaleLowerCase("vi")
    return members.filter((m, index) => {
      const unitOk = selectedDonVi === "Tất cả" || m.unit === selectedDonVi
      const cbkhOk =
        selectedCBKH === "Tất cả" || getMemberId(m, index) === selectedCBKH
      const searchOk =
        !normalizedSearch ||
        [m.code, m.name, m.fullName, m.unit]
          .filter(Boolean)
          .some((value) =>
            String(value).toLocaleLowerCase("vi").includes(normalizedSearch),
          )
      return unitOk && cbkhOk && searchOk
    })
  }, [members, selectedDonVi, selectedCBKH, searchQuery])

  const handleExportExcel = async () => {
    if (filteredMembers.length === 0) {
      setImportError("Không có dữ liệu đang lọc để xuất Excel.")
      return
    }

    try {
      const XLSX = await import("xlsx")
      const rows: (string | number | null)[][] = [
        [
          "Mã",
          "Tên ngắn",
          "Họ tên",
          "Đơn vị",
          "HĐV ĐK",
          "HĐV KH",
          "HĐV Giao tăng",
          "HĐV TH",
          "HĐV Còn TH",
          "HĐV Số ĐK",
          "HĐV Đầu tháng",
          "HĐV Tuần trước",
          "% HĐV",
          "TD ĐK",
          "TD KH",
          "TD Giao tăng",
          "TD TH",
          "TD Còn TH",
          "TD Số ĐK",
          "TD Đầu tháng",
          "TD Tuần trước",
          "% TD",
        ],
        ...filteredMembers.map((member) => [
          member.code ?? "",
          member.name,
          member.fullName,
          member.unit,
          member.hdv.dk,
          member.hdv.kh,
          member.hdv.giaoTang,
          member.hdv.th,
          member.hdv.conTh,
          member.hdv.soDk,
          member.hdv.soDauThang,
          member.hdv.soTuanTruoc,
          typeof member.hdv.pctHT === "number" ? member.hdv.pctHT : getNumericPct(member.hdv),
          member.td.dk,
          member.td.kh,
          member.td.giaoTang,
          member.td.th,
          member.td.conTh,
          member.td.soDk,
          member.td.soDauThang,
          member.td.soTuanTruoc,
          typeof member.td.pctHT === "number" ? member.td.pctHT : getNumericPct(member.td),
        ]),
      ]

      const worksheet = XLSX.utils.aoa_to_sheet(rows)
      worksheet["!cols"] = rows[0].map((_, columnIndex) =>
        ({
          wch: columnIndex === 2 ? 24 : columnIndex === 3 ? 18 : 14,
        }),
      )
      worksheet["!freeze"] = { xSplit: 4, ySplit: 1 }
      const workbook = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(workbook, worksheet, "Bao cao")
      const date = new Date().toISOString().slice(0, 10)
      XLSX.writeFile(workbook, `Bao-cao-so-lieu-${date}.xlsx`)
      setImportError("")
      setImportSuccess(`Đã xuất ${filteredMembers.length} CBKH ra Excel.`)
      if (importNoticeTimeoutRef.current !== null) {
        window.clearTimeout(importNoticeTimeoutRef.current)
      }
      importNoticeTimeoutRef.current = window.setTimeout(() => {
        setImportSuccess("")
        setImportError("")
        importNoticeTimeoutRef.current = null
      }, 10000)
    } catch (error) {
      console.error("Unable to export filtered report data.", error)
      setImportError(
        error instanceof Error
          ? error.message
          : "Không thể xuất dữ liệu ra Excel.",
      )
    }
  }

  const alertCount = useMemo(
    () =>
      filteredMembers.filter(
        (member) =>
          getNumericPct(member.hdv) < 100 || getNumericPct(member.td) < 100,
      ).length,
    [filteredMembers],
  )

  useEffect(() => {
    const handleSearchShortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        event.key === "/" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        target?.tagName !== "INPUT" &&
        target?.tagName !== "TEXTAREA"
      ) {
        event.preventDefault()
        searchInputRef.current?.focus()
      }
    }
    window.addEventListener("keydown", handleSearchShortcut)
    return () => window.removeEventListener("keydown", handleSearchShortcut)
  }, [])

  const navigateToPage = (nextPage: Page) => {
    if (nextPage !== page) {
      startPageTransition(() => setPage(nextPage))
    }
  }

  useEffect(() => {
    if (mainContentRef.current) {
      mainContentRef.current.scrollTop = 0
    }
  }, [page])

  if (isCheckingSession) {
    return (
      <main
        style={{
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          color: "#475569",
          background: "#eef2f7",
          fontSize: 14,
        }}
      >
        Đang kiểm tra phiên đăng nhập...
      </main>
    )
  }

  if (!isAuthenticated) {
    return (
      <LoginScreen
        onLogin={handleLogin}
        backendConfigured={isSupabaseConfigured}
      />
    )
  }

  return (
    <div
      className="app-shell"
      style={{ display: "flex", height: "100vh", overflow: "hidden" }}
    >
      {/* Sidebar nhận diện thương hiệu BIDV */}
      <Sidebar page={page} setPage={navigateToPage} />

      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Header (Hidden when printing) */}
        <header
          className="no-print"
          style={{
            background: "#fff",
            borderBottom: "1px solid #e2e8f0",
            padding: "10px 24px",
            display: "flex",
            flexDirection: "column",
            alignItems: "stretch",
            flexShrink: 0,
            gap: 10,
          }}
        >
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 12 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                minWidth: 220,
                maxWidth: 320,
                flex: "1 1 220px",
                marginRight: "auto",
                position: "relative",
              }}
            >
              <svg
                aria-hidden="true"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="#64748b"
                strokeWidth="2"
                style={{ position: "absolute", left: 11, pointerEvents: "none" }}
              >
                <circle cx="11" cy="11" r="7" />
                <line x1="16.5" y1="16.5" x2="21" y2="21" />
              </svg>
              <input
                ref={searchInputRef}
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Tìm CBKH, mã hoặc đơn vị"
                aria-label="Tìm CBKH, mã hoặc đơn vị"
                style={{
                  width: "100%",
                  height: 36,
                  border: "1px solid #dbe3ea",
                  borderRadius: 8,
                  padding: "7px 58px 7px 34px",
                  color: "#0f172a",
                  background: "#fff",
                  font: "inherit",
                  fontSize: 12,
                  outline: "none",
                  boxShadow: "0 1px 2px rgba(15,23,42,0.04)",
                }}
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("")
                    searchInputRef.current?.focus()
                  }}
                  aria-label="Xóa tìm kiếm"
                  style={{
                    position: "absolute",
                    right: 28,
                    border: 0,
                    background: "transparent",
                    color: "#64748b",
                    cursor: "pointer",
                    fontSize: 16,
                    lineHeight: 1,
                  }}
                >
                  ×
                </button>
              ) : null}
              <kbd
                aria-hidden="true"
                style={{
                  position: "absolute",
                  right: 8,
                  border: "1px solid #dbe3ea",
                  borderBottomWidth: 2,
                  borderRadius: 4,
                  padding: "1px 5px",
                  color: "#94a3b8",
                  background: "#f8fafc",
                  fontSize: 10,
                  lineHeight: "14px",
                }}
              >
                /
              </kbd>
            </div>
            {alertCount > 0 && (
              <button
                type="button"
                onClick={() => navigateToPage("theodoi")}
                aria-label={`Xem ${alertCount} cảnh báo tiến độ`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 7,
                  border: "1px solid #fecaca",
                  borderRadius: 999,
                  padding: "6px 10px",
                  background: "#fff1f2",
                  color: "#b91c1c",
                  cursor: "pointer",
                  fontSize: 12,
                  fontWeight: 800,
                }}
              >
                <span aria-hidden="true">●</span>
                {alertCount} cảnh báo
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleExportExcel()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
                border: "1px solid #a7ccc7",
                borderRadius: 7,
                padding: "7px 10px",
                background: "#f0fdfa",
                color: "#006b68",
                cursor: "pointer",
                fontSize: 12,
                fontWeight: 800,
              }}
            >
              <svg
                aria-hidden="true"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
              >
                <path d="M12 3v12" />
                <polyline points="7 10 12 15 17 10" />
                <path d="M5 21h14" />
              </svg>
              Xuất Excel
            </button>
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                background: "#f8fafc",
                border: "1px solid #e2e8f0",
                borderRadius: 999,
                padding: "6px 10px",
                color: "#0f172a",
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              <span
                style={{
                  width: 24,
                  height: 24,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: "50%",
                  background: "#dbeafe",
                  color: "#1d4ed8",
                  fontSize: 11,
                }}
              >
                {currentUserEmail ? currentUserEmail.charAt(0).toUpperCase() : "U"}
              </span>
              <span>{currentUserEmail || "Tài khoản"}</span>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                border: "1px solid #fecaca",
                background: "#fff1f2",
                color: "#b91c1c",
                borderRadius: 7,
                padding: "7px 12px",
                cursor: "pointer",
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
              >
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <path d="M16 17l5-5-5-5" />
                <path d="M21 12H9" />
              </svg>
              Đăng xuất
            </button>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div className="page-heading">
              <button
                type="button"
                className="mobile-nav-toggle"
                aria-expanded={isMobileNavOpen}
                aria-controls="mobile-function-list"
                aria-label={
                  isMobileNavOpen
                    ? "Đóng danh sách chức năng"
                    : "Mở danh sách chức năng"
                }
                onClick={() => setIsMobileNavOpen((open) => !open)}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  fill="currentColor"
                >
                  <circle cx="5" cy="5" r="2" />
                  <circle cx="12" cy="5" r="2" />
                  <circle cx="19" cy="5" r="2" />
                  <circle cx="5" cy="12" r="2" />
                  <circle cx="12" cy="12" r="2" />
                  <circle cx="19" cy="12" r="2" />
                  <circle cx="5" cy="19" r="2" />
                  <circle cx="12" cy="19" r="2" />
                  <circle cx="19" cy="19" r="2" />
                </svg>
                <span>Chức năng</span>
              </button>
              <div style={{ fontSize: 16, fontWeight: 800, color: "#0f172a" }}>
                {page === "dashboard" && "Tổng quan số liệu"}
                {page === "bieudo" && "Biểu đồ phân tích"}
                {page === "solieu" && "Bảng số liệu chi tiết"}
                {page === "theodoi" && "Theo dõi báo cáo"}
                {page === "xuatpdf" && "Mẫu xuất báo cáo PDF"}
              </div>
              <div style={{ fontSize: 12, color: "#64748b", marginTop: 1 }}>
                {filteredMembers.length} CBKH ·{" "}
                {selectedDonVi !== "Tất cả" ? selectedDonVi : "Tất cả đơn vị"} ·{" "}
                {sourceName}
              </div>
            </div>
            {importSuccess && (
              <span
                style={{
                  color: "#059669",
                  fontSize: 12,
                  fontWeight: 600,
                  background: "#ecfdf5",
                  padding: "4px 10px",
                  borderRadius: 6,
                }}
              >
                ✓ {importSuccess}
              </span>
            )}
            {importError && (
              <span
                style={{
                  color: "#dc2626",
                  fontSize: 12,
                  fontWeight: 600,
                  background: "#fef2f2",
                  padding: "4px 10px",
                  borderRadius: 6,
                }}
              >
                ✕ {importError}
              </span>
            )}

            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                background: "#006b68",
                color: "#fff",
                borderRadius: 7,
                padding: "7px 14px",
                cursor: "pointer",
                fontSize: 12,
                fontWeight: 700,
                boxShadow: "0 1px 2px rgba(0,0,0,0.05)",
                transition: "background 0.15s",
                marginRight: 4,
              }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "#005553")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "#006b68")}
            >
              <svg
                aria-hidden="true"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              <input
                type="file"
                accept=".xlsx,.xls"
                onChange={handleExcelUpload}
                style={{ display: "none" }}
              />
              <span>Nạp Excel</span>
            </label>

            <FilterBar
              selectedDonVi={selectedDonVi}
              setSelectedDonVi={setSelectedDonVi}
              selectedCBKH={selectedCBKH}
              setSelectedCBKH={setSelectedCBKH}
              availableCBKH={availableCBKH}
              units={units}
            />
          </div>

          <nav
            id="mobile-function-list"
            className={`mobile-nav-list${isMobileNavOpen ? " is-open" : ""}`}
            aria-label="Chức năng"
          >
            {NAV.map((item) => {
              const isActive = page === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`mobile-nav-item${isActive ? " is-active" : ""}`}
                  aria-current={isActive ? "page" : undefined}
                  onClick={() => {
                    navigateToPage(item.id)
                    setIsMobileNavOpen(false)
                  }}
                >
                  <span aria-hidden="true">{item.icon}</span>
                  {item.label}
                </button>
              )
            })}
          </nav>
        </header>

        {storageWarning && (
          <output
            style={{
              display: "block",
              padding: "10px 24px",
              color: "#854d0e",
              background: "#fefce8",
              borderBottom: "1px solid #fde68a",
              fontSize: 13,
            }}
          >
            {storageWarning}
          </output>
        )}

        {/* Main Content Area */}
        <main
          ref={mainContentRef}
          aria-busy={isPagePending}
          style={{
            flex: 1,
            overflowY: "auto",
            background: page === "xuatpdf" ? "#f8fafc" : "#f1f5f9",
            position: "relative",
          }}
        >
          {isPagePending && (
            <div className="page-transition-indicator" aria-hidden="true" />
          )}
          <PageErrorBoundary key={page} pageName={page}>
            <div
              style={{
                minHeight: "100%",
                background: page === "xuatpdf" ? "#f8fafc" : "#f1f5f9",
              }}
            >
              {page === "dashboard" && (
                <DashboardPage members={filteredMembers} />
              )}
              {page === "bieudo" && (
                <BieuDoPage members={filteredMembers} units={units} />
              )}
              {page === "solieu" && (
                <SoLieuPage members={filteredMembers} units={units} />
              )}
              {page === "theodoi" && (
                <TrackingPage
                  members={members}
                  visibleMembers={filteredMembers}
                  sourceName={sourceName}
                  currentUserEmail={currentUserEmail}
                  refreshToken={trackingRefreshToken}
                />
              )}
              {page === "xuatpdf" && (
                <XuatPDFPage
                  rows={sourceRows}
                  sourceName={sourceName}
                  onUploadExcel={handleExcelUpload}
                />
              )}
            </div>
          </PageErrorBoundary>
        </main>
      </div>
      {pendingImport && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1000,
            display: "grid",
            placeItems: "center",
            padding: 20,
            background: "rgba(15, 23, 42, 0.55)",
          }}
        >
          <dialog
            open
            aria-modal="true"
            aria-labelledby="excel-preview-title"
            style={{
              position: "relative",
              margin: 0,
              width: "min(540px, 100%)",
              maxHeight: "min(85vh, 700px)",
              overflowY: "auto",
              border: 0,
              borderRadius: 14,
              padding: 24,
              background: "#fff",
              boxShadow: "0 20px 60px rgba(15, 23, 42, 0.25)",
            }}
          >
            <h2
              id="excel-preview-title"
              style={{ margin: "0 0 6px", fontSize: 19, color: "#0f172a" }}
            >
              Kiểm tra dữ liệu trước khi nạp
            </h2>
            <p style={{ margin: "0 0 16px", color: "#64748b", fontSize: 13 }}>
              {pendingImport.sourceName}
            </p>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                gap: 10,
              }}
            >
              {[
                ["CBKH", pendingImport.members.length],
                ["Dòng báo cáo", pendingImport.rows.length],
              ].map(([label, count]) => (
                <div
                  key={label}
                  style={{ borderRadius: 8, padding: 12, background: "#f1f5f9" }}
                >
                  <div style={{ color: "#64748b", fontSize: 12 }}>{label}</div>
                  <strong
                    style={{ display: "block", marginTop: 4, fontSize: 18 }}
                  >
                    {count}
                  </strong>
                </div>
              ))}
            </div>
            <div
              style={{
                marginTop: 16,
                borderRadius: 8,
                padding: 14,
                background: pendingImport.warnings.length ? "#fffbeb" : "#ecfdf5",
                color: pendingImport.warnings.length ? "#92400e" : "#047857",
              }}
            >
              <strong style={{ fontSize: 13 }}>
                {pendingImport.warnings.length
                  ? `Cần kiểm tra (${pendingImport.warnings.length} cảnh báo)`
                  : "Kiểm tra cơ bản không phát hiện vấn đề"}
              </strong>
              {pendingImport.warnings.length > 0 && (
                <ul
                  style={{
                    margin: "8px 0 0",
                    paddingLeft: 19,
                    fontSize: 12,
                    lineHeight: 1.6,
                  }}
                >
                  {pendingImport.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              )}
            </div>
            <p
              style={{
                margin: "14px 0 18px",
                color: "#64748b",
                fontSize: 12,
                lineHeight: 1.5,
              }}
            >
              Xác nhận sẽ thay số liệu đang xem và lưu một bản lịch sử dùng chung
              trên Supabase.
            </p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 9 }}>
              <button
                type="button"
                onClick={() => setPendingImport(null)}
                disabled={isConfirmingImport}
                style={{
                  border: "1px solid #cbd5e1",
                  borderRadius: 7,
                  padding: "8px 13px",
                  background: "#fff",
                  color: "#334155",
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => void confirmExcelImport()}
                disabled={isConfirmingImport}
                style={{
                  border: 0,
                  borderRadius: 7,
                  padding: "8px 13px",
                  background: "#006b68",
                  color: "#fff",
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                {isConfirmingImport ? "Đang lưu và nạp..." : "Xác nhận nạp"}
              </button>
            </div>
          </dialog>
        </div>
      )}
    </div>
  )
}
