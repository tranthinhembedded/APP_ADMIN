import { useState } from "react";
import { SEVERITY_LABEL, STATUS_LABEL, type Activity, type ErrorSeverity, type IssueStatus, type Project } from "@app/shared";
import { avatarStyle, dayLabel, fmtTime, initials } from "../ui";

const FIELD_LABEL: Record<string, string> = {
  title: "tiêu đề", description: "mô tả", assignee: "người làm", tag: "nhãn", dueDate: "hạn", startDate: "ngày bắt đầu",
  symptom: "hiện tượng", cause: "nguyên nhân", fix: "cách xử lý", severity: "mức độ", issueKey: "việc liên quan",
};

const when = (iso?: string) => (iso ? `lúc ${fmtTime(iso)} ${dayLabel(iso).toLowerCase()}` : "");

/** Câu mô tả một dòng nhật ký, không gồm tên người làm. */
export function activityText(a: Activity): string {
  const k = a.targetKey ?? "";
  const fields = (a.detail.fields ?? []).map((f) => FIELD_LABEL[f] ?? f).join(", ");
  switch (a.action) {
    case "issue.created": return `tạo việc ${k}`;
    case "issue.moved": return `chuyển ${k} từ ${STATUS_LABEL[a.detail.from as IssueStatus] ?? a.detail.from} sang ${STATUS_LABEL[a.detail.to as IssueStatus] ?? a.detail.to}`;
    case "issue.updated": return `sửa ${k} (${fields})`;
    case "issue.deleted": return `xóa việc ${k}`;
    case "error.created": return `ghi lỗi ${k}, mức ${SEVERITY_LABEL[a.detail.to as ErrorSeverity] ?? ""}`;
    case "error.fixed": return `đánh dấu ${k} đã xử lý`;
    case "error.reopened": return `mở lại lỗi ${k}`;
    case "error.updated": return `cập nhật lỗi ${k} (${fields})`;
    case "check.added": return `thêm việc con vào ${k}: ${a.detail.item ?? ""}`;
    case "check.done": return `xong việc con của ${k}: ${a.detail.item ?? ""}`;
    case "check.undone": return `bỏ đánh dấu việc con của ${k}: ${a.detail.item ?? ""}`;
    case "check.removed": return `xóa việc con của ${k}: ${a.detail.item ?? ""}`;
    case "project.created": return `tạo dự án ${k}`;
    case "doc.created": return "tạo tài liệu";
    case "doc.updated": return "sửa tài liệu";
    case "doc.deleted": return "xóa tài liệu";
    case "file.uploaded": return "tải file lên";
    case "file.deleted": return "xóa file";
    case "link.added": return "lưu liên kết";
    case "link.deleted": return "xóa liên kết";
    case "meeting.created": return `lên lịch họp ${when(a.detail.to)}`;
    case "meeting.updated": return `đổi lịch họp ${when(a.detail.to)}`;
    case "meeting.deleted": return "hủy cuộc họp";
    case "repo.created": return `tạo repo ${a.detail.title ?? k}`;
    case "repo.pushed":
      if (!a.detail.from) return `tạo ${a.detail.item} trong repo ${a.detail.title ?? k}`;
      if (!a.detail.to) return `xóa ${a.detail.item} trong repo ${a.detail.title ?? k}`;
      return `push ${a.detail.count ?? 0} commit lên ${a.detail.item} (${a.detail.title ?? k})`;
    case "board.created": return "tạo trang bảng trắng";
    case "board.renamed": return `đổi tên trang bảng trắng "${a.detail.from ?? ""}" thành`;
    case "board.deleted": return "xóa trang bảng trắng";
    case "board.edited": return "vẽ trên bảng trắng";
    case "report.sent": return `gửi báo cáo tới ${a.detail.count ?? 0} người`;
  }
}

const KIND_COLOR = (a: Activity) =>
  a.action === "error.fixed" || a.action === "check.done" || a.action.startsWith("report") ? "var(--good)" : a.action.startsWith("error") || a.action === "issue.deleted" ? "var(--bad)"
  : a.action.startsWith("repo") ? "var(--tech)"
  : a.action.startsWith("board") ? "var(--warn)"
  : /^(doc|file|meeting|project)/.test(a.action) ? "var(--lav)" : a.action === "issue.moved" && a.detail.to === "done" ? "var(--good)" : "var(--acc)";

type Kind = "all" | "issue" | "error" | "code" | "board" | "report" | "other";

export function ActivityView({ project, activity }: { project: Project; activity: Activity[] }) {
  const [kind, setKind] = useState<Kind>("all");
  const group = (a: Activity): Kind =>
    a.action.startsWith("issue") || a.action.startsWith("check") ? "issue"
    : a.action.startsWith("error") ? "error"
    : a.action.startsWith("repo") ? "code"
    : a.action.startsWith("board") ? "board"
    : a.action.startsWith("report") ? "report"
    : "other";
  const list = activity.filter((a) => kind === "all" || group(a) === kind);
  const groups: [string, Activity[]][] = [];
  for (const a of list) {
    const day = dayLabel(a.createdAt);
    const g = groups.at(-1);
    if (g && g[0] === day) g[1].push(a); else groups.push([day, [a]]);
  }
  return (
    <>
      <div className="crumb"><span>{project.name}</span><span>/</span><b>Nhật ký</b></div>
      <div className="ph">
        <div><h2>Nhật ký hoạt động</h2><div className="muted num">{activity.length} hoạt động</div></div>
        <div className="grow" />
        <div className="seg">
          {([["all", "Tất cả"], ["issue", "Việc"], ["error", "Lỗi"], ["code", "Mã nguồn"], ["board", "Bảng trắng"], ["report", "Báo cáo"], ["other", "Tài liệu, file, họp"]] as const).map(([k, l]) => (
            <div key={k} className={`click ${kind === k ? "on" : ""}`} onClick={() => setKind(k)}>{l}</div>
          ))}
        </div>
      </div>
      <div className="feed">
        {groups.map(([day, items]) => (
          <section key={day}>
            <div className="fday">{day}</div>
            {items.map((a) => (
              <div key={a.id} className="frow">
                <span className="ftime">{fmtTime(a.createdAt)}</span>
                <i className="dot" style={{ background: KIND_COLOR(a) }} />
                <span className="av sm" style={avatarStyle(a.actor)}>{initials(a.actor)}</span>
                <span className="grow wrap"><b>{a.actor}</b> {activityText(a)}{a.detail.title && !a.action.startsWith("repo") && <span className="muted"> · {a.detail.title}</span>}</span>
              </div>
            ))}
          </section>
        ))}
        {!list.length && <div className="empty">Chưa có hoạt động nào</div>}
      </div>
    </>
  );
}
