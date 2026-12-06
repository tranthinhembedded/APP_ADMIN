import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DefaultSidebar,
  Excalidraw,
  FONT_FAMILY,
  MainMenu,
  exportToBlob,
  exportToSvg,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { ExcalidrawImperativeAPI, LibraryItems } from "@excalidraw/excalidraw/types";
import { BOARD_TITLE_MAX, type BoardElement, type BoardInfo, type Issue, type Project } from "@app/shared";
import { can, createBoard, deleteBoard, patchBoard, type LinkState } from "../api";
import { BoardSync, userColor, type BoardFile } from "../board-sync";
import { saveBlobDownload } from "../downloads";
import {
  IconDownload,
  IconEdit,
  IconMaximize,
  IconMinimize,
  IconPlus,
  IconShapes,
  IconStickyNote,
  IconTrash,
  IconWhiteboard,
} from "../icons";
import { avatarStyle, initials } from "../ui";
import {
  BUILTIN_LIB_PREFIX,
  SHAPE_CATEGORIES,
  getLibraryItems,
  makeStickyNote,
  type ShapeCategory,
} from "./whiteboardLibrary";

export interface WhiteboardViewProps {
  project: Project;
  boards: BoardInfo[];
  base: string;
  me: string;
  link: LinkState;
  canEditNow: boolean;
  onBoardsChange: (updater: (prev: BoardInfo[]) => BoardInfo[]) => void;
  onCreateIssue: (title: string) => Promise<Issue | null>;
  onFlash: (msg: string, ok?: boolean) => void;
}

const pageStorageKey = (projectKey: string) => `app-admin.wb.page.${projectKey}`;

const sortBoards = (list: BoardInfo[]) =>
  [...list].sort((a, b) => a.position - b.position || a.id - b.id);

const safeFileName = (title: string) =>
  (title.trim() || "bang-trang")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "_")
    .slice(0, 64);

function downloadBlob(blob: Blob, filename: string) {
  void saveBlobDownload(blob, filename);
}

/** Rút chữ từ hình / ghi chú đang chọn để tạo việc nhanh. */
function extractSelectedText(
  elements: readonly Record<string, unknown>[],
  selectedIds: Readonly<Record<string, boolean>>,
): string {
  const activeIds = Object.keys(selectedIds).filter((id) => selectedIds[id]);
  if (!activeIds.length) return "";

  const byId = new Map<string, Record<string, unknown>>();
  for (const el of elements) {
    if (!el.isDeleted && typeof el.id === "string") byId.set(el.id, el);
  }

  const seenTextIds = new Set<string>();
  const parts: string[] = [];

  const collectText = (el: Record<string, unknown> | undefined) => {
    if (!el || el.isDeleted || el.type !== "text") return;
    const id = String(el.id);
    if (seenTextIds.has(id)) return;
    seenTextIds.add(id);
    const raw = typeof el.originalText === "string" ? el.originalText : typeof el.text === "string" ? el.text : "";
    const cleaned = raw.replace(/\s+/g, " ").trim();
    if (cleaned) parts.push(cleaned);
  };

  for (const id of activeIds) {
    const el = byId.get(id);
    if (!el) continue;
    if (el.type === "text") {
      collectText(el);
    } else if (Array.isArray(el.boundElements)) {
      for (const b of el.boundElements as { id?: string; type?: string }[]) {
        if (b?.type === "text" && b.id) collectText(byId.get(b.id));
      }
    }
  }

  return parts.join(" – ").slice(0, 160).trim();
}

export default function WhiteboardView({
  project,
  boards,
  base,
  me,
  link,
  canEditNow,
  onBoardsChange,
  onCreateIssue,
  onFlash,
}: WhiteboardViewProps) {
  const ordered = useMemo(() => sortBoards(boards), [boards]);
  const [selId, setSelId] = useState<number | null>(() => {
    const saved = Number(localStorage.getItem(pageStorageKey(project.key)));
    if (saved && ordered.some((b) => b.id === saved)) return saved;
    return ordered[0]?.id ?? null;
  });
  const [newTitle, setNewTitle] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [confirmDelId, setConfirmDelId] = useState<number | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: number; pos: "before" | "after" } | null>(null);
  const [liveCounts, setLiveCounts] = useState<Record<number, number>>({});

  // Đồng bộ trang đang chọn khi đổi dự án hoặc khi danh sách trang thay đổi realtime.
  useEffect(() => {
    const saved = Number(localStorage.getItem(pageStorageKey(project.key)));
    setSelId((cur) => {
      if (cur != null && ordered.some((b) => b.id === cur)) return cur;
      if (saved && ordered.some((b) => b.id === saved)) return saved;
      return ordered[0]?.id ?? null;
    });
  }, [project.key, ordered]);

  const selectBoard = useCallback(
    (id: number) => {
      setSelId(id);
      localStorage.setItem(pageStorageKey(project.key), String(id));
    },
    [project.key],
  );

  const activeBoard = useMemo(
    () => ordered.find((b) => b.id === selId) ?? null,
    [ordered, selId],
  );

  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    if (!activeBoard && fullscreen) setFullscreen(false);
  }, [activeBoard, fullscreen]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
    const t = window.setTimeout(() => window.dispatchEvent(new Event("resize")), 80);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t);
    };
  }, [fullscreen]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || el?.isContentEditable) return;
      e.preventDefault();
      e.stopPropagation();
      setFullscreen(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [fullscreen]);

  const handleCreate = async () => {
    const t = newTitle?.trim();
    if (!t || creating) return;
    if (!canEditNow) {
      onFlash("Đang mất kết nối trạm chủ – chưa tạo trang được");
      return;
    }
    setCreating(true);
    try {
      const created = await createBoard(base, project.key, t.slice(0, BOARD_TITLE_MAX));
      onBoardsChange((prev) => sortBoards(prev.some((x) => x.id === created.id) ? prev.map((x) => (x.id === created.id ? created : x)) : [...prev, created]));
      setNewTitle(null);
      selectBoard(created.id);
    } catch (e) {
      onFlash(`Không tạo được trang: ${(e as Error).message}`);
    } finally {
      setCreating(false);
    }
  };

  const startRename = (b: BoardInfo) => {
    if (!canEditNow) {
      onFlash("Đang mất kết nối trạm chủ – chưa đổi tên được");
      return;
    }
    setConfirmDelId(null);
    setEditingId(b.id);
    setEditTitle(b.title);
  };

  const commitRename = async (b: BoardInfo) => {
    const next = editTitle.trim().slice(0, BOARD_TITLE_MAX);
    setEditingId(null);
    if (!next || next === b.title) return;
    if (!canEditNow) return;
    try {
      const updated = await patchBoard(base, b.id, { title: next });
      onBoardsChange((prev) => sortBoards(prev.map((x) => (x.id === updated.id ? updated : x))));
    } catch (e) {
      onFlash(`Không đổi tên được: ${(e as Error).message}`);
    }
  };

  const handleDelete = async (id: number) => {
    if (!canEditNow) {
      onFlash("Đang mất kết nối trạm chủ – chưa xóa được");
      return;
    }
    setConfirmDelId(null);
    try {
      await deleteBoard(base, id);
      const rest = ordered.filter((x) => x.id !== id);
      onBoardsChange((prev) => prev.filter((x) => x.id !== id));
      if (selId === id) {
        const next = rest[0]?.id ?? null;
        setSelId(next);
        if (next != null) localStorage.setItem(pageStorageKey(project.key), String(next));
        else localStorage.removeItem(pageStorageKey(project.key));
      }
      onFlash("Đã xóa trang bảng trắng", true);
    } catch (e) {
      onFlash(`Không xóa được trang: ${(e as Error).message}`);
    }
  };

  const handleDrop = async (targetId: number, pos: "before" | "after", fallbackFromId?: number | null) => {
    const fromId = dragId ?? fallbackFromId ?? null;
    setDragId(null);
    setDropTarget(null);
    if (fromId == null || fromId === targetId || !canEditNow) return;

    const fromIdx = ordered.findIndex((b) => b.id === fromId);
    const toIdx0 = ordered.findIndex((b) => b.id === targetId);
    if (fromIdx < 0 || toIdx0 < 0) return;

    const nextList = [...ordered];
    const [moved] = nextList.splice(fromIdx, 1);
    const insertBase = nextList.findIndex((b) => b.id === targetId);
    const insertIdx = pos === "before" ? insertBase : insertBase + 1;
    nextList.splice(insertIdx, 0, moved);

    const changed: { id: number; position: number }[] = [];
    const reindexed = nextList.map((b, idx) => {
      if (b.position !== idx) changed.push({ id: b.id, position: idx });
      return { ...b, position: idx };
    });
    if (!changed.length) return;

    onBoardsChange(() => reindexed);
    try {
      await Promise.all(changed.map((c) => patchBoard(base, c.id, { position: c.position })));
    } catch (e) {
      onFlash(`Không đổi thứ tự được: ${(e as Error).message}`);
    }
  };

  const handleLiveCount = useCallback((boardId: number, count: number) => {
    setLiveCounts((prev) => (prev[boardId] === count ? prev : { ...prev, [boardId]: count }));
  }, []);

  return (
    <div className="wb-root">
      <aside className="wb-pages" aria-label="Danh sách trang bảng trắng">
        <div className="wb-pages-hd">
          <div className="row" style={{ gap: 6, minWidth: 0 }}>
            <IconWhiteboard size={15} className="wb-hd-ico" />
            <b className="ell">Trang</b>
            <span className="wb-cnt num">{ordered.length}</span>
          </div>
          <button
            className="wb-addbtn"
            onClick={() => {
              if (!canEditNow) {
                onFlash("Đang mất kết nối trạm chủ – chưa tạo trang được");
                return;
              }
              setNewTitle("");
            }}
            title="Thêm trang bảng trắng mới"
            disabled={!can("doc.edit")}
          >
            <IconPlus size={13} />
            <span>Trang mới</span>
          </button>
        </div>

        {newTitle !== null && (
          <div className="wb-newbox">
            <input
              className="inp wb-newinp"
              autoFocus
              maxLength={BOARD_TITLE_MAX}
              value={newTitle}
              placeholder="VD: Sơ đồ mạch, Lưu đồ…"
              onChange={(e) => setNewTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleCreate();
                if (e.key === "Escape") setNewTitle(null);
              }}
            />
            <div className="row" style={{ gap: 6 }}>
              <button className="btnp wb-smbtn grow" disabled={!newTitle.trim() || creating} onClick={() => void handleCreate()}>
                {creating ? "Đang tạo…" : "Tạo trang"}
              </button>
              <button className="btn2 wb-smbtn" onClick={() => setNewTitle(null)}>Hủy</button>
            </div>
          </div>
        )}

        <div className="wb-pagelist">
          {ordered.map((b) => {
            const isSel = b.id === selId;
            const isEditing = editingId === b.id;
            const isConfirming = confirmDelId === b.id;
            const isOverBefore = dropTarget?.id === b.id && dropTarget.pos === "before" && dragId !== b.id;
            const isOverAfter = dropTarget?.id === b.id && dropTarget.pos === "after" && dragId !== b.id;
            const count = isSel && b.id in liveCounts ? liveCounts[b.id] : b.elementCount;

            return (
              <div
                key={b.id}
                className={`wb-page click ${isSel ? "on" : ""} ${dragId === b.id ? "dragging" : ""} ${isOverBefore ? "drop-before" : ""} ${isOverAfter ? "drop-after" : ""}`}
                draggable={canEditNow && !isEditing && !isConfirming}
                onClick={() => { if (!isEditing) selectBoard(b.id); }}
                onDoubleClick={() => startRename(b)}
                onDragStart={(e) => {
                  setDragId(b.id);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", String(b.id));
                }}
                onDragOver={(e) => {
                  if (dragId == null || dragId === b.id) return;
                  e.preventDefault();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const pos = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
                  setDropTarget((cur) => (cur?.id === b.id && cur.pos === pos ? cur : { id: b.id, pos }));
                }}
                onDragLeave={() => {
                  setDropTarget((cur) => (cur?.id === b.id ? null : cur));
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const pos = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
                  const from = Number(e.dataTransfer.getData("text/plain")) || null;
                  void handleDrop(b.id, pos, from);
                }}
                onDragEnd={() => {
                  setDragId(null);
                  setDropTarget(null);
                }}
              >
                {isEditing ? (
                  <input
                    className="inp wb-renameinp"
                    autoFocus
                    maxLength={BOARD_TITLE_MAX}
                    value={editTitle}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setEditTitle(e.target.value)}
                    onBlur={() => void commitRename(b)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void commitRename(b);
                      if (e.key === "Escape") setEditingId(null);
                    }}
                  />
                ) : (
                  <>
                    <div className="wb-page-top">
                      <span className="wb-page-title ell" title={b.title}>{b.title}</span>
                      <div className="wb-page-acts" onClick={(e) => e.stopPropagation()}>
                        <button
                          className="wb-ico-btn"
                          title="Đổi tên trang"
                          aria-label={`Đổi tên ${b.title}`}
                          onClick={() => startRename(b)}
                        >
                          <IconEdit size={12} />
                        </button>
                        <button
                          className="wb-ico-btn bad"
                          title="Xóa trang"
                          disabled={!can("doc.delete")}
                          aria-label={`Xóa ${b.title}`}
                          onClick={() => setConfirmDelId(isConfirming ? null : b.id)}
                        >
                          <IconTrash size={12} />
                        </button>
                      </div>
                    </div>
                    <div className="wb-page-meta num">
                      <span>{count} hình</span>
                      {b.updatedBy && <span className="ell">· {b.updatedBy}</span>}
                    </div>
                  </>
                )}
                {isConfirming && (
                  <div className="wb-delbar" onClick={(e) => e.stopPropagation()}>
                    <span>Xóa trang này?</span>
                    <button className="btnbad wb-xsbtn" onClick={() => void handleDelete(b.id)}>Xóa</button>
                    <button className="btn2 wb-xsbtn" onClick={() => setConfirmDelId(null)}>Hủy</button>
                  </div>
                )}
              </div>
            );
          })}

          {!ordered.length && newTitle === null && (
            <div className="wb-empty-list">
              <p>Chưa có trang nào</p>
              <button className="btnp wb-smbtn" onClick={() => setNewTitle("")}>
                <IconPlus size={13} />Tạo trang đầu tiên
              </button>
            </div>
          )}
        </div>
      </aside>

      <section className={`wb-stage ${fullscreen ? "full" : ""}`}>
        {activeBoard ? (
          <WhiteboardCanvas
            key={activeBoard.id}
            board={activeBoard}
            project={project}
            base={base}
            me={me}
            link={link}
            canEditNow={canEditNow}
            fullscreen={fullscreen}
            onToggleFullscreen={() => setFullscreen((v) => !v)}
            onLiveCount={handleLiveCount}
            onCreateIssue={onCreateIssue}
            onFlash={onFlash}
            onRequestRename={() => startRename(activeBoard)}
          />
        ) : (
          <div className="wb-blank">
            <IconWhiteboard size={36} />
            <div className="wb-blank-title">Chọn hoặc tạo một trang bảng trắng</div>
            <button className="btnp" disabled={!can("doc.edit")} onClick={() => setNewTitle("")}>
              <IconPlus size={15} />Trang mới
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

interface WhiteboardCanvasProps {
  board: BoardInfo;
  project: Project;
  base: string;
  me: string;
  link: LinkState;
  canEditNow: boolean;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onLiveCount: (boardId: number, count: number) => void;
  onCreateIssue: (title: string) => Promise<Issue | null>;
  onFlash: (msg: string, ok?: boolean) => void;
  onRequestRename: () => void;
}

function WhiteboardCanvas({
  board,
  project,
  base,
  me,
  link: _link,
  canEditNow,
  fullscreen,
  onToggleFullscreen,
  onLiveCount,
  onCreateIssue,
  onFlash,
  onRequestRename,
}: WhiteboardCanvasProps) {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const syncRef = useRef<BoardSync | null>(null);
  const pendingElementsRef = useRef<BoardElement[] | null>(null);
  const pendingFilesRef = useRef<BoardFile[]>([]);
  const stickySeqRef = useRef(0);
  const noticeTimerRef = useRef<number | undefined>(undefined);

  const [initialElements, setInitialElements] = useState<BoardElement[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [viewers, setViewers] = useState<string[]>([me]);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedText, setSelectedText] = useState("");
  const [creatingIssue, setCreatingIssue] = useState(false);
  const [libOpen, setLibOpen] = useState(false);
  const [shapeCat, setShapeCat] = useState<ShapeCategory>("all");
  const [userLibItems, setUserLibItems] = useState<LibraryItems>([]);
  const [exporting, setExporting] = useState<"png" | "svg" | null>(null);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 4000);
  }, []);

  useEffect(() => () => window.clearTimeout(noticeTimerRef.current), []);

  // Khởi động BoardSync cho trang hiện tại; cleanup khi rời trang hoặc đổi trang.
  useEffect(() => {
    let cancelled = false;
    setInitialElements(null);
    setLoadErr(null);
    setViewers([me]);
    setSelectedText("");
    pendingElementsRef.current = null;
    pendingFilesRef.current = [];

    const sync = new BoardSync(base, board.id, me, {
      onElements: (els) => {
        if (cancelled) return;
        const visibleCount = els.reduce((n, e) => n + (e.isDeleted ? 0 : 1), 0);
        onLiveCount(board.id, visibleCount);
        if (apiRef.current) {
          apiRef.current.updateScene({ elements: els as never });
        } else {
          pendingElementsRef.current = els;
        }
      },
      onFiles: (files) => {
        if (cancelled) return;
        if (apiRef.current) {
          apiRef.current.addFiles(files as never);
        } else {
          pendingFilesRef.current.push(...files);
        }
      },
      onCollaborators: (c) => {
        if (cancelled) return;
        apiRef.current?.updateScene({ collaborators: c as never });
      },
      onViewers: (users) => {
        if (!cancelled) setViewers(users.length ? users : [me]);
      },
      onRejected: (reason) => {
        if (!cancelled) showNotice(reason);
      },
    });
    syncRef.current = sync;

    sync
      .start()
      .then(({ elements }) => {
        if (cancelled) return;
        const visibleCount = elements.reduce((n, e) => n + (e.isDeleted ? 0 : 1), 0);
        onLiveCount(board.id, visibleCount);
        setInitialElements(elements);
      })
      .catch((e) => {
        if (!cancelled) setLoadErr((e as Error).message || "Không tải được trang bảng trắng");
      });

    return () => {
      cancelled = true;
      sync.stop();
      if (syncRef.current === sync) syncRef.current = null;
      apiRef.current = null;
    };
  }, [base, board.id, me, onLiveCount, showNotice]);

  const handleApi = useCallback((api: ExcalidrawImperativeAPI) => {
    apiRef.current = api;
    if (pendingElementsRef.current) {
      api.updateScene({ elements: pendingElementsRef.current as never });
      pendingElementsRef.current = null;
    }
    if (pendingFilesRef.current.length) {
      api.addFiles(pendingFilesRef.current as never);
      pendingFilesRef.current = [];
    }
  }, []);

  const handleChange = useCallback(
    (elements: readonly Record<string, unknown>[], appState: { selectedElementIds: Readonly<Record<string, boolean>>; openSidebar: { name: string; tab?: string } | null }, files: Record<string, unknown>) => {
      syncRef.current?.local(elements as never, files as never);

      const visibleCount = elements.reduce((n, e) => n + (e.isDeleted ? 0 : 1), 0);
      onLiveCount(board.id, visibleCount);

      const isLib = appState.openSidebar?.name === "default" && appState.openSidebar?.tab === "library";
      setLibOpen((prev) => (prev === isLib ? prev : isLib));

      const txt = extractSelectedText(elements, appState.selectedElementIds);
      setSelectedText((prev) => (prev === txt ? prev : txt));
    },
    [board.id, onLiveCount],
  );

  const handleLibraryChange = useCallback((items: LibraryItems) => {
    const custom = items.filter((it) => !it.id.startsWith(BUILTIN_LIB_PREFIX));
    setUserLibItems(custom);
  }, []);

  const handleSwitchCategory = useCallback(
    (cat: ShapeCategory) => {
      setShapeCat(cat);
      const api = apiRef.current;
      if (!api) return;
      void api.updateLibrary({
        libraryItems: [...getLibraryItems(cat), ...userLibItems],
        merge: false,
      });
    },
    [userLibItems],
  );

  const handleToggleShapes = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    void api.toggleSidebar({ name: "default", tab: "library" });
  }, []);

  const handleAddSticky = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const s = api.getAppState();
    const zoom = s.zoom.value || 1;
    const cx = -s.scrollX + s.width / (2 * zoom) - 98;
    const cy = -s.scrollY + s.height / (2 * zoom) - 74;
    const offset = (stickySeqRef.current++ % 6) * 20;
    const noteEls = makeStickyNote(Math.round(cx + offset), Math.round(cy + offset));
    const all = [...api.getSceneElementsIncludingDeleted(), ...noteEls];
    const container = noteEls[0];
    api.updateScene({
      elements: all as never,
      appState: { selectedElementIds: { [container.id]: true } },
    });
    api.setActiveTool({ type: "selection" });
    syncRef.current?.local(all as never, api.getFiles() as never);
  }, []);

  const handleCreateTask = useCallback(async () => {
    const title = selectedText.trim();
    if (!title || creatingIssue) return;
    if (!canEditNow) {
      onFlash("Đang mất kết nối trạm chủ – chưa tạo việc được");
      return;
    }
    setCreatingIssue(true);
    try {
      await onCreateIssue(title);
    } finally {
      setCreatingIssue(false);
    }
  }, [selectedText, creatingIssue, canEditNow, onCreateIssue, onFlash]);

  const handleExport = useCallback(
    async (fmt: "png" | "svg") => {
      const api = apiRef.current;
      if (!api || exporting) return;
      const els = api.getSceneElements().filter((e) => !e.isDeleted);
      if (!els.length) {
        onFlash("Trang đang trống, chưa có hình để xuất");
        return;
      }
      setExporting(fmt);
      try {
        const appState = {
          ...api.getAppState(),
          exportWithDarkMode: true,
          exportBackground: true,
        };
        const files = api.getFiles();
        const baseName = safeFileName(`${project.key}-${board.title}`);
        if (fmt === "png") {
          const blob = await exportToBlob({
            elements: els,
            appState,
            files,
            mimeType: "image/png",
          });
          downloadBlob(blob, `${baseName}.png`);
          onFlash(`Đã xuất ${baseName}.png`, true);
        } else {
          const svg = await exportToSvg({
            elements: els,
            appState,
            files,
          });
          const xml = new XMLSerializer().serializeToString(svg);
          const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
          downloadBlob(blob, `${baseName}.svg`);
          onFlash(`Đã xuất ${baseName}.svg`, true);
        }
      } catch (e) {
        onFlash(`Không xuất được ảnh: ${(e as Error).message}`);
      } finally {
        setExporting(null);
      }
    },
    [board.title, project.key, exporting, onFlash],
  );

  const initialData = useMemo(() => {
    if (!initialElements) return null;
    return {
      elements: initialElements as never,
      appState: {
        theme: "dark" as const,
        currentItemRoughness: 0,
        currentItemFontFamily: FONT_FAMILY.Nunito,
        currentItemStrokeWidth: 2,
        viewBackgroundColor: "#e1f5ff",
      },
      libraryItems: getLibraryItems("all"),
    };
  }, [initialElements]);

  const uiOptions = useMemo(
    () => ({
      canvasActions: {
        changeViewBackgroundColor: true,
        clearCanvas: true,
        export: false as const,
        loadScene: false,
        saveToActiveFile: false,
        toggleTheme: false,
        saveAsImage: false,
      },
      tools: { image: true },
    }),
    [],
  );

  const shownViewers = viewers.slice(0, 5);
  const extraViewers = Math.max(0, viewers.length - shownViewers.length);

  return (
    <>
      <div className="wb-bar">
        <div className="wb-bar-left">
          <span className="wb-crumb-proj ell">{project.key}</span>
          <span className="wb-crumb-sep">/</span>
          <button
            className="wb-title-btn ell"
            onDoubleClick={onRequestRename}
            title={`${board.title} (nhấn đúp để đổi tên)`}
          >
            {board.title}
          </button>
        </div>

        <div className="wb-bar-mid">
          <button className="wb-tbtn" onClick={handleAddSticky} title="Thêm ghi chú dán màu vàng">
            <IconStickyNote size={14} />
            <span>Ghi chú</span>
          </button>
          <button
            className={`wb-tbtn ${libOpen ? "on" : ""}`}
            onClick={handleToggleShapes}
            title="Mở thư viện hình (Cơ bản, Lưu đồ, Thiết bị nhúng)"
          >
            <IconShapes size={14} />
            <span>Hình</span>
          </button>

          {selectedText && (
            <button
              className="wb-tbtn wb-taskbtn"
              disabled={creatingIssue}
              onClick={() => void handleCreateTask()}
              title={`Tạo việc: "${selectedText}"`}
            >
              <span>{creatingIssue ? "Đang tạo…" : "→ Tạo việc"}</span>
            </button>
          )}
        </div>

        <div className="wb-bar-right">
          <div className="wb-expgrp">
            <button
              className="wb-tbtn compact"
              disabled={exporting !== null}
              onClick={() => void handleExport("png")}
              title="Xuất trang hiện tại ra file PNG"
            >
              <IconDownload size={13} />
              <span>PNG</span>
            </button>
            <button
              className="wb-tbtn compact"
              disabled={exporting !== null}
              onClick={() => void handleExport("svg")}
              title="Xuất trang hiện tại ra file SVG"
            >
              <span>SVG</span>
            </button>
          </div>

          <button
            type="button"
            className={`wb-tbtn compact wb-fsbtn ${fullscreen ? "on" : ""}`}
            aria-label={fullscreen ? "Thu nhỏ bảng trắng" : "Phóng to bảng trắng"}
            title={fullscreen ? "Thu nhỏ (Esc)" : "Phóng to toàn màn hình"}
            onClick={onToggleFullscreen}
          >
            {fullscreen ? <IconMinimize size={13} /> : <IconMaximize size={13} />}
            <span>{fullscreen ? "Thu nhỏ" : "Phóng to"}</span>
          </button>

          <div
            className="wb-viewers"
            title={`Đang mở trang (${viewers.length}): ${viewers.join(", ")}`}
            aria-label={`Đang mở trang: ${viewers.join(", ")}`}
          >
            {shownViewers.map((u) => (
              <span
                key={u}
                className="av sm wb-vav"
                style={{
                  ...avatarStyle(u),
                  boxShadow: `0 0 0 2px #0b1c30, 0 0 0 3.5px ${userColor(u).background}`,
                }}
                title={u === me ? `${u} (bạn)` : u}
              >
                {initials(u)}
              </span>
            ))}
            {extraViewers > 0 && <span className="wb-vmore num">+{extraViewers}</span>}
          </div>
        </div>
      </div>

      <div className="wb-canvas">
        {notice && (
          <div className="wb-notice" role="alert">
            {notice}
          </div>
        )}

        {loadErr ? (
          <div className="wb-blank">
            <div className="wb-blank-title">Không mở được bảng trắng</div>
            <div className="muted">{loadErr}</div>
          </div>
        ) : !initialData ? (
          <div className="wb-blank">
            <div className="muted">Đang tải trang…</div>
          </div>
        ) : (
          <Excalidraw
            excalidrawAPI={handleApi}
            initialData={initialData}
            theme="dark"
            langCode="vi-VN"
            viewModeEnabled={!can("doc.edit")}
            isCollaborating
            aiEnabled={false}
            validateEmbeddable={false}
            UIOptions={uiOptions}
            renderTopRightUI={() => null}
            onChange={(els, st, fs) => handleChange(els as never, st as never, fs as never)}
            onPointerUpdate={(p) => syncRef.current?.pointer(p.pointer.x, p.pointer.y, p.button)}
            onLibraryChange={handleLibraryChange}
          >
            <MainMenu>
              <MainMenu.Item icon={<IconDownload size={15} />} onSelect={() => void handleExport("png")}>
                Xuất ảnh PNG
              </MainMenu.Item>
              <MainMenu.Item icon={<IconDownload size={15} />} onSelect={() => void handleExport("svg")}>
                Xuất vector SVG
              </MainMenu.Item>
              <MainMenu.Separator />
              <MainMenu.DefaultItems.ClearCanvas />
              <MainMenu.DefaultItems.ChangeCanvasBackground />
            </MainMenu>

            <DefaultSidebar>
              <div className="wb-lib-cats" role="tablist" aria-label="Bộ hình mẫu">
                {SHAPE_CATEGORIES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="tab"
                    aria-selected={shapeCat === c.id}
                    className={`wb-lib-cat ${shapeCat === c.id ? "on" : ""}`}
                    onClick={() => handleSwitchCategory(c.id)}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </DefaultSidebar>
          </Excalidraw>
        )}
      </div>
    </>
  );
}
