import { FONT_FAMILY, convertToExcalidrawElements } from "@excalidraw/excalidraw";
import type { ExcalidrawElementSkeleton } from "@excalidraw/excalidraw/data/transform";
import type { LibraryItem } from "@excalidraw/excalidraw/types";

export type ShapeCategory = "all" | "basic" | "flowchart" | "embedded";

export const SHAPE_CATEGORIES: { id: ShapeCategory; label: string }[] = [
  { id: "all", label: "Tất cả" },
  { id: "basic", label: "Cơ bản" },
  { id: "flowchart", label: "Lưu đồ" },
  { id: "embedded", label: "Nhúng" },
];

export const BUILTIN_LIB_PREFIX = "app-lib-";

interface ShapeDef {
  id: string;
  category: Exclude<ShapeCategory, "all">;
  name: string;
  skeletons: ExcalidrawElementSkeleton[];
}

const FONT = FONT_FAMILY.Nunito;

// Màu ghi chú vàng bù sẵn cho bộ lọc dark mode của Excalidraw (invert 93% + hue-rotate 180deg)
// để khi hiện trên nền tối vẫn là vàng ghi chú sáng, chữ đen dễ đọc (không biến thành nâu).
const STICKY_BG = "#524600";
const STICKY_STROKE = "#857000";
const STICKY_TEXT = "#f8f9fa";

const BASE_SHAPE = {
  roughness: 0,
  strokeWidth: 2,
  fillStyle: "solid" as const,
};

/** Dựng các bộ hình mẫu kiểu draw.io bằng convertToExcalidrawElements, nhãn tiếng Việt. */
const SHAPE_DEFS: ShapeDef[] = [
  // ---- Cơ bản ----
  {
    id: `${BUILTIN_LIB_PREFIX}basic-rect`,
    category: "basic",
    name: "Khối chữ nhật",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 0, y: 0, width: 160, height: 76,
        strokeColor: "#1e1e1e",
        backgroundColor: "#e7f5ff",
        roundness: null,
        label: { text: "Khối", fontSize: 16, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}basic-round`,
    category: "basic",
    name: "Khối bo góc",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 0, y: 0, width: 160, height: 76,
        strokeColor: "#364fc7",
        backgroundColor: "#dbe4ff",
        roundness: { type: 3 },
        label: { text: "Mô-đun", fontSize: 16, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}basic-ellipse`,
    category: "basic",
    name: "Hình tròn / Elip",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "ellipse",
        x: 0, y: 0, width: 120, height: 84,
        strokeColor: "#0c8599",
        backgroundColor: "#c5f6fa",
        label: { text: "Nút", fontSize: 16, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}basic-sticky`,
    category: "basic",
    name: "Ghi chú vàng",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 0, y: 0, width: 180, height: 140,
        strokeColor: STICKY_STROKE,
        backgroundColor: STICKY_BG,
        strokeWidth: 2,
        roundness: { type: 3 },
        label: { text: "Ghi chú", fontSize: 16, fontFamily: FONT, strokeColor: STICKY_TEXT },
      },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}basic-group`,
    category: "basic",
    name: "Khung vùng nhóm",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 0, y: 0, width: 240, height: 150,
        strokeColor: "#495057",
        backgroundColor: "transparent",
        strokeStyle: "dashed",
        roundness: { type: 3 },
      },
      {
        type: "text",
        x: 12, y: 8,
        text: "Nhóm khối",
        fontSize: 14,
        fontFamily: FONT,
        strokeColor: "#495057",
      },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}basic-pill`,
    category: "basic",
    name: "Nhãn tiêu đề",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 0, y: 0, width: 140, height: 42,
        strokeColor: "#5f3dc4",
        backgroundColor: "#e5dbff",
        roundness: { type: 3 },
        label: { text: "Tiêu đề", fontSize: 15, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
    ],
  },

  // ---- Lưu đồ ----
  {
    id: `${BUILTIN_LIB_PREFIX}flow-start-end`,
    category: "flowchart",
    name: "Bắt đầu / Kết thúc",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "ellipse",
        x: 0, y: 0, width: 168, height: 64,
        strokeColor: "#2b8a3e",
        backgroundColor: "#d3f9d8",
        label: { text: "Bắt đầu / Kết thúc", fontSize: 15, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}flow-process`,
    category: "flowchart",
    name: "Xử lý",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 0, y: 0, width: 168, height: 74,
        strokeColor: "#364fc7",
        backgroundColor: "#dbe4ff",
        roundness: { type: 3 },
        label: { text: "Xử lý", fontSize: 16, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}flow-decision`,
    category: "flowchart",
    name: "Quyết định",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "diamond",
        x: 0, y: 0, width: 156, height: 108,
        strokeColor: "#d9480f",
        backgroundColor: "#ffe8cc",
        label: { text: "Điều kiện?", fontSize: 15, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}flow-data`,
    category: "flowchart",
    name: "Dữ liệu",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 0, y: 0, width: 164, height: 74,
        strokeColor: "#0b7285",
        backgroundColor: "#c5f6fa",
        strokeStyle: "solid",
        roundness: null,
        label: { text: "Dữ liệu / I/O", fontSize: 15, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
      {
        ...BASE_SHAPE,
        type: "line",
        x: 14, y: 0,
        points: [[0, 0], [0, 74]],
        strokeColor: "#0b7285",
        strokeWidth: 1,
      },
      {
        ...BASE_SHAPE,
        type: "line",
        x: 150, y: 0,
        points: [[0, 0], [0, 74]],
        strokeColor: "#0b7285",
        strokeWidth: 1,
      },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}flow-db`,
    category: "flowchart",
    name: "Cơ sở dữ liệu",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 0, y: 14, width: 120, height: 76,
        strokeColor: "#5f3dc4",
        backgroundColor: "#e5dbff",
        roundness: null,
        label: { text: "Lưu trữ", fontSize: 15, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
      {
        ...BASE_SHAPE,
        type: "ellipse",
        x: 0, y: 0, width: 120, height: 28,
        strokeColor: "#5f3dc4",
        backgroundColor: "#d0bfff",
      },
    ],
  },

  // ---- Thiết bị nhúng ----
  {
    id: `${BUILTIN_LIB_PREFIX}emb-mcu`,
    category: "embedded",
    name: "MCU / STM32",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 16, y: 0, width: 144, height: 92,
        strokeColor: "#364fc7",
        backgroundColor: "#dbe4ff",
        roundness: { type: 3 },
        label: { text: "MCU / STM32", fontSize: 15, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
      { ...BASE_SHAPE, type: "line", x: 0, y: 20, points: [[0, 0], [16, 0]], strokeColor: "#364fc7" },
      { ...BASE_SHAPE, type: "line", x: 0, y: 46, points: [[0, 0], [16, 0]], strokeColor: "#364fc7" },
      { ...BASE_SHAPE, type: "line", x: 0, y: 72, points: [[0, 0], [16, 0]], strokeColor: "#364fc7" },
      { ...BASE_SHAPE, type: "line", x: 160, y: 20, points: [[0, 0], [16, 0]], strokeColor: "#364fc7" },
      { ...BASE_SHAPE, type: "line", x: 160, y: 46, points: [[0, 0], [16, 0]], strokeColor: "#364fc7" },
      { ...BASE_SHAPE, type: "line", x: 160, y: 72, points: [[0, 0], [16, 0]], strokeColor: "#364fc7" },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}emb-sensor`,
    category: "embedded",
    name: "Cảm biến",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 0, y: 0, width: 136, height: 68,
        strokeColor: "#0c8599",
        backgroundColor: "#c5f6fa",
        roundness: { type: 3 },
        label: { text: "Cảm biến", fontSize: 15, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
      {
        ...BASE_SHAPE,
        type: "ellipse",
        x: 114, y: 8, width: 14, height: 14,
        strokeColor: "#0c8599",
        backgroundColor: "#22b8cf",
        strokeWidth: 1,
      },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}emb-camera`,
    category: "embedded",
    name: "Camera",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 0, y: 12, width: 132, height: 74,
        strokeColor: "#5f3dc4",
        backgroundColor: "#e5dbff",
        roundness: { type: 3 },
        label: { text: "Camera", fontSize: 15, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 132, y: 28, width: 22, height: 42,
        strokeColor: "#5f3dc4",
        backgroundColor: "#d0bfff",
        roundness: { type: 3 },
      },
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 24, y: 0, width: 42, height: 12,
        strokeColor: "#5f3dc4",
        backgroundColor: "#d0bfff",
      },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}emb-plc`,
    category: "embedded",
    name: "PLC",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 0, y: 0, width: 156, height: 96,
        strokeColor: "#2b8a3e",
        backgroundColor: "#d3f9d8",
        roundness: null,
        label: { text: "PLC", fontSize: 16, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
      {
        ...BASE_SHAPE,
        type: "line",
        x: 0, y: 18,
        points: [[0, 0], [156, 0]],
        strokeColor: "#2b8a3e",
        strokeWidth: 1,
      },
      {
        ...BASE_SHAPE,
        type: "line",
        x: 0, y: 78,
        points: [[0, 0], [156, 0]],
        strokeColor: "#2b8a3e",
        strokeWidth: 1,
      },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}emb-can`,
    category: "embedded",
    name: "Bus CAN",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 0, y: 0, width: 220, height: 42,
        strokeColor: "#e67700",
        backgroundColor: "#fff3bf",
        roundness: { type: 3 },
        label: { text: "Bus CAN (CAN_H / CAN_L)", fontSize: 13, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
    ],
  },
  {
    id: `${BUILTIN_LIB_PREFIX}emb-power`,
    category: "embedded",
    name: "Nguồn 24V / 5V",
    skeletons: [
      {
        ...BASE_SHAPE,
        type: "rectangle",
        x: 0, y: 0, width: 144, height: 72,
        strokeColor: "#c92a2a",
        backgroundColor: "#ffe3e3",
        roundness: { type: 3 },
        label: { text: "Nguồn 24V / 5V", fontSize: 14, fontFamily: FONT, strokeColor: "#1e1e1e" },
      },
    ],
  },
];

let cachedItems: { category: Exclude<ShapeCategory, "all">; item: LibraryItem }[] | null = null;

function ensureBuilt() {
  if (cachedItems) return cachedItems;
  const now = 1700000000000;
  cachedItems = SHAPE_DEFS.map((def, idx) => {
    const elements = convertToExcalidrawElements(def.skeletons, { regenerateIds: true });
    // Gom nhóm nếu hình gồm nhiều phần tử để kéo thả trên bảng đi cùng nhau.
    const grouped = elements.length > 1
      ? elements.map((el) => ({ ...el, groupIds: [...el.groupIds, `grp-${def.id}`] }))
      : elements;
    return {
      category: def.category,
      item: {
        id: def.id,
        status: "published" as const,
        created: now + idx,
        name: def.name,
        elements: grouped,
      },
    };
  });
  return cachedItems;
}

/** Lấy danh sách phần tử thư viện Excalidraw theo nhóm hình. */
export function getLibraryItems(category: ShapeCategory): LibraryItem[] {
  const all = ensureBuilt();
  if (category === "all") return all.map((x) => x.item);
  return all.filter((x) => x.category === category).map((x) => x.item);
}

/** Tạo một ghi chú dán màu vàng tại vị trí (x, y) trên canvas. */
export function makeStickyNote(x: number, y: number, text = "Ghi chú mới") {
  return convertToExcalidrawElements(
    [
      {
        type: "rectangle",
        x,
        y,
        width: 196,
        height: 148,
        strokeColor: STICKY_STROKE,
        backgroundColor: STICKY_BG,
        fillStyle: "solid",
        roughness: 0,
        strokeWidth: 2,
        roundness: { type: 3 },
        label: {
          text,
          fontSize: 16,
          fontFamily: FONT_FAMILY.Nunito,
          strokeColor: STICKY_TEXT,
          textAlign: "left",
          verticalAlign: "top",
        },
      },
    ],
    { regenerateIds: true },
  );
}
