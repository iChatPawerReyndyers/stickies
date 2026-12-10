// utils/tableData.ts
//
// Table notes (contentType === 'table') keep their whole table inside the
// note's existing `content` string as JSON, e.g.
//   {"kind":"table","title":"Groceries","columns":["Item","Qty"],
//    "colWidths":[104,80],"rowHeights":[0],"freezeNames":true,
//    "freezeFirstCol":false,"cells":[["Rice","2"]]}
// Storing it as a string means saving, AsyncStorage persistence, and JSON
// export/import all keep working unchanged — nothing outside the table
// feature has to learn a new content shape.
//
// Every helper here is pure and never throws: unparseable/legacy/empty
// content simply yields a fresh blank table.

import type { TableDefaults } from '../types';

export interface TableData {
  kind: 'table';
  title: string;
  // One editable name per column (same length as every row in `cells`). An
  // empty string means "unnamed" — the editor then shows the column's letter
  // (A, B, C…) as a placeholder. Tables saved before column names existed
  // simply load with every name empty.
  columns: string[];
  // Pixel width of each column (same length as `columns`), clamped to
  // [MIN_COL_WIDTH, MAX_COL_WIDTH]. Defaults to DEFAULT_COL_WIDTH.
  colWidths: number[];
  // Pixel height of each row (same length as `cells`). 0 means "auto" — the
  // row is at least DEFAULT_ROW_HEIGHT and grows with its text; any other
  // value is a fixed height clamped to [MIN_ROW_HEIGHT, MAX_ROW_HEIGHT].
  rowHeights: number[];
  // Keep the column-names row pinned while the table body scrolls vertically.
  freezeNames: boolean;
  // Keep the first column (and the row numbers) pinned while the table body
  // scrolls horizontally.
  freezeFirstCol: boolean;
  // Height in px of the grid's own vertical scroll area. 0 means "auto" (as
  // tall as the room in the sticky allows); otherwise clamped to
  // [MIN_GRID_HEIGHT, MAX_GRID_HEIGHT] and still capped by the available room.
  gridHeight: number;
  // "Fill": the grid stretches to cover the whole sticky (rows share the
  // height), overriding gridHeight. Off by default.
  fillSticky: boolean;
  // Always rectangular: cells.length rows, each with the same column count.
  cells: string[][];
}

export const DEFAULT_TABLE_ROWS = 4;
export const DEFAULT_TABLE_COLS = 3;
export const MIN_TABLE_ROWS = 1;
export const MIN_TABLE_COLS = 1;
export const MAX_TABLE_ROWS = 5000;
export const MAX_TABLE_COLS = 30;

export const DEFAULT_COL_WIDTH = 104;
export const MIN_COL_WIDTH = 60;
export const MAX_COL_WIDTH = 240;
export const DEFAULT_ROW_HEIGHT = 38;
export const MIN_ROW_HEIGHT = 30;
export const MAX_ROW_HEIGHT = 120;
export const MIN_GRID_HEIGHT = 120;
export const MAX_GRID_HEIGHT = 1200;
export const DEFAULT_CUSTOM_GRID_HEIGHT = 240;
export const COL_WIDTH_STEP = 10;
export const ROW_HEIGHT_STEP = 4;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export const DEFAULT_TABLE_DEFAULTS: TableDefaults = {
  rows: DEFAULT_TABLE_ROWS,
  cols: DEFAULT_TABLE_COLS,
  colWidth: DEFAULT_COL_WIDTH,
  rowHeight: 0,
  freezeNames: true,
  freezeFirstCol: false,
};

// Fills gaps and clamps every field, so settings saved by an older build (or
// edited by hand) can never produce a broken table.
export const normalizeTableDefaults = (raw?: Partial<TableDefaults> | null): TableDefaults => {
  const r: any = raw || {};
  const int = (v: unknown, fallback: number) => (typeof v === 'number' && isFinite(v) ? Math.round(v) : fallback);
  const h = int(r.rowHeight, 0);
  return {
    rows: clamp(int(r.rows, DEFAULT_TABLE_ROWS), MIN_TABLE_ROWS, MAX_TABLE_ROWS),
    cols: clamp(int(r.cols, DEFAULT_TABLE_COLS), MIN_TABLE_COLS, MAX_TABLE_COLS),
    colWidth: clamp(int(r.colWidth, DEFAULT_COL_WIDTH), MIN_COL_WIDTH, MAX_COL_WIDTH),
    rowHeight: h > 0 ? clamp(h, MIN_ROW_HEIGHT, MAX_ROW_HEIGHT) : 0,
    freezeNames: r.freezeNames !== false,
    freezeFirstCol: r.freezeFirstCol === true,
  };
};

// A blank table. With no arguments it's the built-in 4 × 3; pass the user's
// table defaults to start from their preferred shape and settings. Explicit
// rows/cols override the defaults' counts.
export const createEmptyTable = (
  rows?: number,
  cols?: number,
  defaults?: Partial<TableDefaults> | null,
): TableData => {
  const d = normalizeTableDefaults(defaults);
  const r = clamp(rows ?? d.rows, MIN_TABLE_ROWS, MAX_TABLE_ROWS);
  const c = clamp(cols ?? d.cols, MIN_TABLE_COLS, MAX_TABLE_COLS);
  return {
    kind: 'table',
    title: '',
    columns: Array.from({ length: c }, () => ''),
    colWidths: Array.from({ length: c }, () => d.colWidth),
    rowHeights: Array.from({ length: r }, () => d.rowHeight),
    freezeNames: d.freezeNames,
    freezeFirstCol: d.freezeFirstCol,
    gridHeight: 0,
    fillSticky: false,
    cells: Array.from({ length: r }, () => Array.from({ length: c }, () => '')),
  };
};

// A stored height is either 0 (auto) or a real height inside the allowed range.
const normalizeRowHeight = (v: unknown): number =>
  typeof v === 'number' && isFinite(v) && v > 0 ? clamp(Math.round(v), MIN_ROW_HEIGHT, MAX_ROW_HEIGHT) : 0;

const normalizeGridHeight = (v: unknown): number =>
  typeof v === 'number' && isFinite(v) && v > 0 ? clamp(Math.round(v), MIN_GRID_HEIGHT, MAX_GRID_HEIGHT) : 0;

const normalizeColWidth = (v: unknown): number =>
  typeof v === 'number' && isFinite(v) ? clamp(Math.round(v), MIN_COL_WIDTH, MAX_COL_WIDTH) : DEFAULT_COL_WIDTH;

// True when `content` is a serialized table (cheap prefix check — the
// serializer below always writes "kind" first).
export const isTableContent = (content: unknown): content is string =>
  typeof content === 'string' && content.trimStart().startsWith('{"kind":"table"');

export const serializeTable = (table: TableData): string => JSON.stringify(table);

export const parseTable = (content: unknown, defaults?: Partial<TableDefaults> | null): TableData => {
  if (!isTableContent(content)) return createEmptyTable(undefined, undefined, defaults);
  try {
    const raw = JSON.parse(content as string);
    const rawCells: unknown[] = Array.isArray(raw.cells) ? raw.cells : [];
    const rows = clamp(rawCells.length || DEFAULT_TABLE_ROWS, MIN_TABLE_ROWS, MAX_TABLE_ROWS);
    const widest = rawCells.reduce<number>(
      (m, row) => Math.max(m, Array.isArray(row) ? row.length : 0),
      0,
    );
    const cols = clamp(widest || DEFAULT_TABLE_COLS, MIN_TABLE_COLS, MAX_TABLE_COLS);
    const cells: string[][] = Array.from({ length: rows }, (_, r) => {
      const rawRow = Array.isArray(rawCells[r]) ? (rawCells[r] as unknown[]) : [];
      return Array.from({ length: cols }, (_, c) => (typeof rawRow[c] === 'string' ? (rawRow[c] as string) : ''));
    });
    const rawColumns: unknown[] = Array.isArray(raw.columns) ? raw.columns : [];
    const columns: string[] = Array.from({ length: cols }, (_, c) =>
      typeof rawColumns[c] === 'string' ? (rawColumns[c] as string) : '',
    );
    const rawWidths: unknown[] = Array.isArray(raw.colWidths) ? raw.colWidths : [];
    const rawHeights: unknown[] = Array.isArray(raw.rowHeights) ? raw.rowHeights : [];
    return {
      kind: 'table',
      title: typeof raw.title === 'string' ? raw.title : '',
      columns,
      colWidths: Array.from({ length: cols }, (_, c) => normalizeColWidth(rawWidths[c])),
      rowHeights: Array.from({ length: rows }, (_, r) => normalizeRowHeight(rawHeights[r])),
      // Tables saved before these existed: names frozen (matches the new-table
      // default), first column not. (A short-lived "freezeFirstRow" setting
      // from an earlier build is simply ignored.)
      freezeNames: raw.freezeNames !== false,
      freezeFirstCol: raw.freezeFirstCol === true,
      gridHeight: normalizeGridHeight(raw.gridHeight),
      fillSticky: raw.fillSticky === true,
      cells,
    };
  } catch {
    return createEmptyTable(undefined, undefined, defaults);
  }
};

export const setTableColumnName = (t: TableData, c: number, value: string): TableData => ({
  ...t,
  columns: t.columns.map((name, ci) => (ci === c ? value : name)),
});

export const setColWidth = (t: TableData, c: number, width: number): TableData => ({
  ...t,
  colWidths: t.colWidths.map((w, ci) => (ci === c ? normalizeColWidth(width) : w)),
});

// height 0 = auto
export const setRowHeight = (t: TableData, r: number, height: number): TableData => ({
  ...t,
  rowHeights: t.rowHeights.map((h, ri) => (ri === r ? normalizeRowHeight(height) : h)),
});

// height 0 = auto
export const setGridHeight = (t: TableData, height: number): TableData => ({
  ...t,
  gridHeight: normalizeGridHeight(height),
});

// The three "Table height" choices. Auto and Custom turn Fill off; Custom keeps
// the last typed height (or starts at DEFAULT_CUSTOM_GRID_HEIGHT); Fill keeps
// the stored height so switching back to Custom restores it.
export const setGridMode = (t: TableData, mode: 'auto' | 'custom' | 'fill'): TableData => {
  if (mode === 'auto') return { ...t, fillSticky: false, gridHeight: 0 };
  if (mode === 'custom') {
    return { ...t, fillSticky: false, gridHeight: t.gridHeight > 0 ? t.gridHeight : DEFAULT_CUSTOM_GRID_HEIGHT };
  }
  return { ...t, fillSticky: true };
};

// True when at least one column has a name — drives whether read-only views
// and the card preview show a header row at all.
export const hasColumnNames = (t: TableData): boolean => t.columns.some(name => name.trim() !== '');

export const tableRowCount = (t: TableData) => t.cells.length;
export const tableColCount = (t: TableData) => (t.cells[0] ? t.cells[0].length : 0);

// ── Structure edits (each returns a new TableData) ───────────────────────────

export const setTableCell = (t: TableData, r: number, c: number, value: string): TableData => ({
  ...t,
  cells: t.cells.map((row, ri) => (ri === r ? row.map((cell, ci) => (ci === c ? value : cell)) : row)),
});

export const insertTableRow = (t: TableData, index: number): TableData => {
  if (tableRowCount(t) >= MAX_TABLE_ROWS) return t;
  const blank = Array.from({ length: tableColCount(t) }, () => '');
  const at = clamp(index, 0, t.cells.length);
  const cells = [...t.cells];
  cells.splice(at, 0, blank);
  const rowHeights = [...t.rowHeights];
  rowHeights.splice(at, 0, 0);
  return { ...t, cells, rowHeights };
};

export const insertTableCol = (t: TableData, index: number): TableData => {
  if (tableColCount(t) >= MAX_TABLE_COLS) return t;
  const at = clamp(index, 0, t.columns.length);
  const columns = [...t.columns];
  columns.splice(at, 0, '');
  const colWidths = [...t.colWidths];
  colWidths.splice(at, 0, DEFAULT_COL_WIDTH);
  return {
    ...t,
    columns,
    colWidths,
    cells: t.cells.map(row => {
      const next = [...row];
      next.splice(at, 0, '');
      return next;
    }),
  };
};

export const deleteTableRow = (t: TableData, index: number): TableData => {
  if (tableRowCount(t) <= MIN_TABLE_ROWS) return t;
  return {
    ...t,
    cells: t.cells.filter((_, i) => i !== index),
    rowHeights: t.rowHeights.filter((_, i) => i !== index),
  };
};

export const deleteTableCol = (t: TableData, index: number): TableData => {
  if (tableColCount(t) <= MIN_TABLE_COLS) return t;
  return {
    ...t,
    columns: t.columns.filter((_, i) => i !== index),
    colWidths: t.colWidths.filter((_, i) => i !== index),
    cells: t.cells.map(row => row.filter((_, i) => i !== index)),
  };
};

export const rowHasContent = (t: TableData, index: number): boolean =>
  (t.cells[index] || []).some(cell => cell.trim() !== '');

export const colHasContent = (t: TableData, index: number): boolean =>
  (t.columns[index] || '').trim() !== '' || t.cells.some(row => (row[index] || '').trim() !== '');

// True when the table has a title or any non-empty cell — used to block
// saving a completely blank table.
export const tableHasContent = (t: TableData): boolean =>
  t.title.trim() !== '' || hasColumnNames(t) || t.cells.some(row => row.some(cell => cell.trim() !== ''));

// Grow or shrink to exactly rows × cols (clamped to the limits). New rows and
// columns are blank/default; shrinking drops rows from the bottom and columns
// from the right.
export const resizeTable = (t: TableData, rows: number, cols: number): TableData => {
  const R = clamp(Math.round(rows) || MIN_TABLE_ROWS, MIN_TABLE_ROWS, MAX_TABLE_ROWS);
  const C = clamp(Math.round(cols) || MIN_TABLE_COLS, MIN_TABLE_COLS, MAX_TABLE_COLS);
  const curC = tableColCount(t);
  const cell = (r: number, c: number) => (t.cells[r] && t.cells[r][c] !== undefined ? t.cells[r][c] : '');
  return {
    ...t,
    columns: Array.from({ length: C }, (_, c) => (c < curC ? t.columns[c] ?? '' : '')),
    colWidths: Array.from({ length: C }, (_, c) => (c < curC ? t.colWidths[c] ?? DEFAULT_COL_WIDTH : DEFAULT_COL_WIDTH)),
    rowHeights: Array.from({ length: R }, (_, r) => (r < t.rowHeights.length ? t.rowHeights[r] : 0)),
    cells: Array.from({ length: R }, (_, r) => Array.from({ length: C }, (_, c) => (c < curC ? cell(r, c) : ''))),
  };
};

// True when shrinking to rows × cols would discard any text.
export const resizeLosesContent = (t: TableData, rows: number, cols: number): boolean => {
  const R = clamp(Math.round(rows) || MIN_TABLE_ROWS, MIN_TABLE_ROWS, MAX_TABLE_ROWS);
  const C = clamp(Math.round(cols) || MIN_TABLE_COLS, MIN_TABLE_COLS, MAX_TABLE_COLS);
  for (let c = C; c < tableColCount(t); c++) if (colHasContent(t, c)) return true;
  for (let r = R; r < tableRowCount(t); r++) if (rowHasContent(t, r)) return true;
  return false;
};

// ── Conversions to/from the other content types ──────────────────────────────

// Text lines (or checklist item texts) → table. The first entry becomes the
// title (mirroring how a text note's first line becomes a checklist's
// title); the remaining entries fill the first column, top to bottom.
export const tableFromLines = (lines: string[], defaults?: Partial<TableDefaults> | null): TableData => {
  const [title = '', ...rest] = lines;
  const d = normalizeTableDefaults(defaults);
  const rows = clamp(Math.max(rest.length, d.rows), MIN_TABLE_ROWS, MAX_TABLE_ROWS);
  const table = createEmptyTable(rows, d.cols, d);
  table.title = title;
  rest.slice(0, rows).forEach((line, r) => {
    table.cells[r][0] = line;
  });
  return table;
};

// Table → plain lines: title first, then the column names (if any are set),
// then each non-empty row's cells joined with " | ".
export const tableToLines = (t: TableData): string[] => {
  const nameLine = hasColumnNames(t)
    ? t.columns.map(name => name.replace(/\n+/g, ' ')).join(' | ').replace(/(\s*\|\s*)+$/, '').trim()
    : '';
  const rows = [...(nameLine ? [nameLine] : []), ...t.cells
    .filter(row => row.some(cell => cell.trim() !== ''))
    .map(row => row.map(cell => cell.replace(/\n+/g, ' ')).join(' | ').replace(/(\s*\|\s*)+$/, '').trim())];
  return t.title.trim() ? [t.title, ...rows] : rows;
};