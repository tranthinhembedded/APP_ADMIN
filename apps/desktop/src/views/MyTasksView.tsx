import { useMemo, useState } from "react";
import { ISSUE_STATUSES, STATUS_LABEL, foldVi, type IssueStatus, type MyIssue } from "@app/shared";
import { IconChat, IconClose, IconDocs, IconSearch } from "../icons";
import { STATUS_COLOR, STATUS_PILL, fmtDate, lateDays } from "../ui";

type Tab = "open" | "late" | "all";

/** Màn "Việc của tôi" gom toàn bộ việc được giao trên mọi dự án mà người dùng có quyền truy cập. */
export function MyTasksView({
  me,
  items,
  loading,
  canEdit,
  onOpenIssue,
  onChangeStatus,
}: {
  me: string;
  items: MyIssue[];
  loading: boolean;
  canEdit: boolean;
  onOpenIssue: (projectKey: string, issueId: number) => void;
  onChangeStatus: (issueId: number, status: IssueStatus) => void;
}) {
  const [q, setQ] = useState("");
  const [projFilter, setProjFilter] = useState("");
  const [tab, setTab] = useState<Tab>("open");

  const projectOpts = useMemo(() => {
    const map = new Map<string, string>();
    for (const i of items) if (!map.has(i.projectKey)) map.set(i.projectKey, i.projectName);
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [items]);

  const counts = useMemo(() => ({
    open: items.filter((i) => i.status !== "done").length,
    late: items.filter((i) => lateDays(i) > 0).length,
    all: items.length,
  }), [items]);

  const filtered = useMemo(() => {
    const f = foldVi(q.trim());
    return items.filter((i) => {
      if (tab === "open" && i.status === "done") return false;
      if (tab === "late" && lateDays(i) <= 0) return false;
      if (projFilter && i.projectKey !== projFilter) return false;
      if (f) {
        const hay = foldVi([i.projectKey, i.projectName, i.key, i.title, i.description ?? "", i.tag ?? ""].join(" "));
        if (!hay.includes(f)) return false;
      }
      return true;
    });
  }, [items, q, projFilter, tab]);

  const groups = useMemo(() => {
    const late: MyIssue[] = [];
    const active: MyIssue[] = [];
    const todo: MyIssue[] = [];
    const done: MyIssue[] = [];
    for (const i of filtered) {
      if (i.status === "done") done.push(i);
      else if (lateDays(i) > 0) late.push(i);
      else if (i.status === "doing" || i.status === "review") active.push(i);
      else todo.push(i);
    }
    return [
      { id: "late", label: "Trễ hạn", color: "var(--bad)", list: late },
      { id: "active", label: "Đang làm & Chờ duyệt", color: "var(--warn)", list: active },
      { id: "todo", label: "Cần làm", color: "var(--muted)", list: todo },
      { id: "done", label: "Đã xong", color: "var(--good)", list: done },
    ].filter((g) => g.list.length > 0);
  }, [filtered]);

  return (
    <div className="my-wrap">
      <div className="crumb"><span>CoreDesk</span><span>/</span><b>Việc của tôi</b></div>
      <div className="ph">
        <div>
          <h2>Việc của tôi</h2>
          <div className="muted num">
            {me} · {counts.open} việc chưa xong trên {projectOpts.length || 0} dự án
            {counts.late > 0 && <span style={{ color: "#fca5a5" }}> · {counts.late} trễ hạn</span>}
          </div>
        </div>
        <div className="grow" />
        <div className="seg">
          {([
            ["open", `Chưa xong (${counts.open})`],
            ["late", `Trễ hạn (${counts.late})`],
            ["all", `Tất cả (${counts.all})`],
          ] as const).map(([k, lbl]) => (
            <div key={k} className={`click ${tab === k ? "on" : ""}`} onClick={() => setTab(k)}>{lbl}</div>
          ))}
        </div>
      </div>

      <div className="board-filter" role="search" aria-label="Lọc việc của tôi">
        <div className="bf-search">
          <IconSearch size={13} />
          <input
            value={q}
            placeholder="Tìm việc xuyên mọi dự án…"
            aria-label="Tìm việc của tôi"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") setQ(""); }}
          />
          {q && <button type="button" className="xbtn" aria-label="Xóa từ khóa" onClick={() => setQ("")}><IconClose size={11} /></button>}
        </div>
        {projectOpts.length > 1 && (
          <select className="bf-sel" aria-label="Lọc theo dự án" value={projFilter} onChange={(e) => setProjFilter(e.target.value)}>
            <option value="">Tất cả dự án ({projectOpts.length})</option>
            {projectOpts.map(([k, n]) => <option key={k} value={k}>{k} · {n}</option>)}
          </select>
        )}
        {(q || projFilter) && (
          <button type="button" className="link sm" onClick={() => { setQ(""); setProjFilter(""); }}>Xóa lọc</button>
        )}
      </div>

      <div className="my-body">
        {loading && items.length === 0 ? (
          <div className="empty-row">Đang tải danh sách việc…</div>
        ) : groups.length === 0 ? (
          <div className="empty-row">
            {items.length === 0 ? "Bạn chưa được phân công việc nào." : "Không có việc nào khớp bộ lọc."}
          </div>
        ) : (
          groups.map((g) => (
            <section key={g.id} className="my-grp">
              <div className="my-ghd" style={{ color: g.color }}>
                <span className="dot" style={{ background: g.color }} />
                <b>{g.label}</b>
                <span className="muted sm num">({g.list.length})</span>
              </div>
              <div className="my-list">
                {g.list.map((i) => {
                  const late = lateDays(i);
                  return (
                    <div key={i.id} className={`my-row click ${late ? "late" : ""}`} onClick={() => onOpenIssue(i.projectKey, i.id)}>
                      <span className="my-proj" title={i.projectName}>{i.projectKey}</span>
                      <span className="key">{i.key}</span>
                      <div className="my-title ell grow">
                        <span>{i.title}</span>
                        {i.tag && <span className="tag" style={{ marginLeft: 8 }}>{i.tag}</span>}
                      </div>
                      {i.description?.trim() && <span className="card-meta-ico" title="Có mô tả"><IconDocs size={12} /></span>}
                      {(i.commentCount ?? 0) > 0 && <span className="card-meta-ico num"><IconChat size={12} />{i.commentCount}</span>}
                      {i.checkTotal > 0 && <span className="muted sm num">{i.checkDone}/{i.checkTotal}</span>}
                      {late > 0 ? (
                        <span className="late">Trễ {late} ngày</span>
                      ) : i.dueDate && i.status !== "done" ? (
                        <span className="due">{fmtDate(i.dueDate)}</span>
                      ) : null}
                      <select
                        className="my-stat-sel"
                        style={STATUS_PILL[i.status]}
                        disabled={!canEdit}
                        value={i.status}
                        aria-label={`Đổi trạng thái ${i.key}`}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          e.stopPropagation();
                          onChangeStatus(i.id, e.target.value as IssueStatus);
                        }}
                      >
                        {ISSUE_STATUSES.map((s) => (
                          <option key={s} value={s}>{STATUS_LABEL[s]}</option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
