// components/TableEditor.tsx
//
// Editor/viewer for a 'table' note.
//
//   • The grid lives in its own scroll area (capped at gridMaxHeight), so the
//     sticky itself never has to change size no matter how many rows or
//     columns the table has.
//   • Rows / Columns steppers set an exact size; "+ Add row" (under the grid)
//     and the dashed "+" at the end of the header row append one in a tap.
//   • Each column has an editable name in its header (empty → the column's
//     letter A, B, C… shows faintly as a placeholder).
//   • "Freeze column names" pins the names row at the top while the body
//     scrolls vertically; "Freeze first column" pins the row numbers and the
//     first column at the left while the rest scrolls horizontally. Both can
//     be on at once (the top-left corner stays pinned in both directions).
//   • Column widths and row heights are customizable: drag the grip on a
//     column header's right edge or a row number's bottom edge, or select the
//     column/row (⋮ / row number) and use the Width/Height − + buttons.
//     Row height "Auto" grows with the text.
//   • The ⋮ button on a column header, or a row's number, selects it and
//     shows its size controls plus Insert and Delete.
//
// Layout: one horizontal scroll area wrapping one vertical one; the names row
// is a sticky child of the vertical one. With "Freeze first column" on, the
// row numbers + first column of every row (including the names row) are
// translated by the horizontal scroll offset (native-driven Animated value),
// so they stay at the left while the rest scrolls beneath them — no second
// scroller, so the header can never drift out of line with its columns.
//
// readOnly renders the same grid without any editing affordances (still
// scrollable and still honoring the freeze/size settings) for View Only /
// Archived / Trash / preview use.

import React, { useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  ScrollView,
  TouchableOpacity,
  Alert,
  Animated,
  Dimensions,
  PanResponder,
  StyleSheet,
} from 'react-native';
import RichText from './RichText';
import CheckboxIcon from './CheckboxIcon';
import { NEU_ACCENT, NEU_DANGER } from '../theme/neumorphic';
import {
  TableData,
  MAX_TABLE_ROWS,
  MAX_TABLE_COLS,
  MIN_TABLE_ROWS,
  MIN_TABLE_COLS,
  DEFAULT_COL_WIDTH,
  MIN_COL_WIDTH,
  MAX_COL_WIDTH,
  DEFAULT_ROW_HEIGHT,
  MIN_ROW_HEIGHT,
  MAX_ROW_HEIGHT,
  COL_WIDTH_STEP,
  ROW_HEIGHT_STEP,
  tableRowCount,
  tableColCount,
  setTableCell,
  setTableColumnName,
  setColWidth,
  setRowHeight,
  setGridHeight,
  resizeTable,
  resizeLosesContent,
  DEFAULT_CUSTOM_GRID_HEIGHT,
  hasColumnNames,
  insertTableRow,
  insertTableCol,
  deleteTableRow,
  deleteTableCol,
  rowHasContent,
  colHasContent,
} from '../utils/tableData';

const HANDLE_SIZE = 26;
const MIN_COL_HEADER_HEIGHT = 30;
const COL_MENU_SIZE = 24;
const GAP = 4;
const ADD_COL_WIDTH = 30;
const ADD_ROW_HEIGHT = 30;
const GRIP_THICKNESS = 12;
const PANE_BORDER = 1;

// '#RRGGBB' + alpha → '#RRGGBBAA'; falls back to a neutral translucent dark
// for any color string that isn't plain 6-digit hex.
const withAlpha = (color: string, alphaHex: string): string =>
  /^#[0-9a-fA-F]{6}$/.test(color) ? `${color}${alphaHex}` : 'rgba(0,0,0,0.25)';

// Spreadsheet-style letters: A…Z, then AA, AB, …
const columnLabel = (index: number): string => {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
};

const range = (from: number, to: number): number[] =>
  Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);

// ── Resize grip ──────────────────────────────────────────────────────────────
//
// A thin drag target on a column header's right edge (axis 'col') or a row
// number's bottom edge (axis 'row'). While dragging it only reports live
// sizes to the parent (which shows them without touching the note's content);
// the size is committed once, when the finger lifts — so one drag is one undo
// step, not hundreds.

type ResizeGripProps = {
  axis: 'col' | 'row';
  // Current effective size in px — read at the moment a drag starts.
  size: number;
  min: number;
  max: number;
  color: string;
  onLive: (next: number) => void;
  onCommit: (next: number) => void;
  style?: any;
  accessibilityLabel?: string;
};

const ResizeGrip = ({ axis, size, min, max, color, onLive, onCommit, style, accessibilityLabel }: ResizeGripProps) => {
  // PanResponder.create() runs once (useRef initializer), so its callbacks
  // would otherwise close over the first render's props — mirror the latest
  // values into a ref and read from that (same pattern as SwipeToAction).
  const latest = useRef({ size, min, max, onLive, onCommit });
  latest.current = { size, min, max, onLive, onCommit };
  const startSize = useRef(size);
  const lastValue = useRef(size);

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // Don't let the surrounding scroll views steal the drag.
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        startSize.current = latest.current.size;
        lastValue.current = latest.current.size;
      },
      onPanResponderMove: (_, g) => {
        const { min: lo, max: hi, onLive: live } = latest.current;
        const delta = axis === 'col' ? g.dx : g.dy;
        const next = Math.min(hi, Math.max(lo, Math.round(startSize.current + delta)));
        lastValue.current = next;
        live(next);
      },
      onPanResponderRelease: () => latest.current.onCommit(lastValue.current),
      onPanResponderTerminate: () => latest.current.onCommit(lastValue.current),
    }),
  ).current;

  return (
    <View
      {...pan.panHandlers}
      accessible
      accessibilityLabel={accessibilityLabel}
      style={[axis === 'col' ? styles.gripCol : styles.gripRow, style]}
    >
      <View style={[axis === 'col' ? styles.gripBarCol : styles.gripBarRow, { backgroundColor: withAlpha(color, '88') }]} />
    </View>
  );
};

// ── Typeable number field ───────────────────────────────────────────────────
//
// Shows `shown` (e.g. "104" or "Auto"). While focused the user types freely;
// on submit/blur the text goes to `onSubmit`, which clamps/validates it. The
// field then snaps back to whatever the table actually holds.

type NumFieldProps = {
  shown: string;
  onSubmit: (text: string) => void;
  color: string;
  borderColor: string;
  width?: number;
  accessibilityLabel: string;
};

const NumField = ({ shown, onSubmit, color, borderColor, width = 54, accessibilityLabel }: NumFieldProps) => {
  const [text, setText] = useState<string | null>(null);
  const finish = () => {
    if (text !== null) onSubmit(text);
    setText(null);
  };
  return (
    <TextInput
      style={[styles.numField, { color, borderColor, width }]}
      value={text ?? shown}
      onFocus={() => setText(/^\d+$/.test(shown) ? shown : '')}
      onChangeText={t => setText(t.replace(/[^0-9a-zA-Z]/g, ''))}
      onEndEditing={finish}
      onSubmitEditing={finish}
      keyboardType="number-pad"
      returnKeyType="done"
      selectTextOnFocus
      maxLength={6}
      underlineColorAndroid="transparent"
      accessibilityLabel={accessibilityLabel}
    />
  );
};

// ── Component ────────────────────────────────────────────────────────────────

type TableEditorProps = {
  value: TableData;
  onChange: (next: TableData) => void;
  readOnly?: boolean;
  textColor: string;
  // Resolved text styles from the parent (font family, size, line height…).
  textStyle: any;
  headerTextStyle: any;
  titleTextStyle: any;
  // Solid color painted behind the pinned (frozen) names row so scrolled rows
  // don't show through it — pass the note's own background color.
  backgroundColor?: string;
  // Tallest the grid's own vertical scroll area may get before it scrolls.
  gridMaxHeight?: number;
  // false hides the Rows/Columns, Table height and Freeze controls above the
  // grid (the note's styling bar hosts them instead). Default true.
  showTableControls?: boolean;
  // Pixel height of the whole editor (title + grid + context bar) when the
  // table's "Fill" mode is on; the grid takes whatever is left. Ignored
  // unless value.fillSticky.
  fillHeight?: number;
};

type LiveResize = { axis: 'col' | 'row'; index: number; value: number } | null;

const TableEditor = ({
  value,
  onChange,
  readOnly = false,
  textColor,
  textStyle,
  headerTextStyle,
  titleTextStyle,
  backgroundColor,
  gridMaxHeight,
  showTableControls = true,
  fillHeight,
}: TableEditorProps) => {
  const [selRow, setSelRow] = useState<number | null>(null);
  const [selCol, setSelCol] = useState<number | null>(null);
  const [live, setLive] = useState<LiveResize>(null);
  // Last measured pixel height of each row — the starting point when an
  // "Auto" row is resized, so it doesn't jump to the default height first.
  const measuredRowH = useRef<Record<number, number>>({});
  // Horizontal scroll offset, driven natively: when the first column is
  // frozen, its cells are translated by this value so they stay put while
  // everything else scrolls underneath (one scroller, nothing to keep in sync).
  const scrollX = useRef(new Animated.Value(0)).current;
  // Created once. A fresh Animated.event on every render re-attaches the
  // native scroll driver each time the table re-renders (typing, live
  // resizing…), which can drop scroll events and leave the pinned column
  // out of step with the scroll position.
  const onHScroll = useRef(
    Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], { useNativeDriver: true }),
  ).current;

  const rows = tableRowCount(value);
  const cols = tableColCount(value);
  const twoPane = value.freezeFirstCol && cols >= 1;
  // Fill mode: the grid gets a fixed height (what's left of fillHeight after
  // the title and the context bar) and its auto-height rows share it.
  const fill = value.fillSticky && !!fillHeight;
  const fillGridHeight = fill
    ? Math.max(100, (fillHeight as number) - (readOnly ? (value.title ? 30 : 0) : 44 + 42))
    : 0;

  const borderColor = withAlpha(textColor, '55');
  const strongBorder = withAlpha(textColor, '88');
  const headerFill = withAlpha(textColor, '1F');
  const handleFill = withAlpha(textColor, '1A');
  const availableMax = gridMaxHeight ?? Math.round(Dimensions.get('window').height * 0.4);
  // A custom table height wins, but never exceeds the room that's available.
  const viewportMax = value.gridHeight > 0 ? Math.min(value.gridHeight, availableMax) : availableMax;

  // The column-name inputs use the note's selected font (bold variant, via
  // headerTextStyle) so they match the cells and the title. Size is capped
  // so a very large note font can't make the header row balloon, and the
  // header height follows the line height so everything below stays aligned.
  const flatHeader = (StyleSheet.flatten(headerTextStyle) || {}) as any;
  const headerFontSize = Math.min(flatHeader.fontSize ?? 14, 16);
  const headerLineHeight = headerFontSize + 4;
  const COL_HEADER_HEIGHT = Math.max(MIN_COL_HEADER_HEIGHT, headerLineHeight + 10);

  // Effective sizes — the in-progress drag value wins over the stored one.
  const colW = (c: number): number =>
    live && live.axis === 'col' && live.index === c ? live.value : value.colWidths[c] ?? DEFAULT_COL_WIDTH;
  // 0 = auto
  const rowH = (r: number): number =>
    live && live.axis === 'row' && live.index === r ? live.value : value.rowHeights[r] ?? 0;
  const rowGripSize = (r: number): number => rowH(r) || measuredRowH.current[r] || DEFAULT_ROW_HEIGHT;

  const commitColWidth = (c: number, w: number) => {
    setLive(null);
    onChange(setColWidth(value, c, w));
  };
  const commitRowHeight = (r: number, h: number) => {
    setLive(null);
    onChange(setRowHeight(value, r, h));
  };

  const clearSelection = () => {
    setSelRow(null);
    setSelCol(null);
  };

  const confirmIfNeeded = (hasContent: boolean, what: string, action: () => void) => {
    if (!hasContent) {
      action();
      return;
    }
    Alert.alert(`Delete ${what}?`, `This ${what} has text in it. It will be removed from the table.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: action },
    ]);
  };

  // ── Size steppers ──────────────────────────────────────────────────────────

  const addRow = () => onChange(insertTableRow(value, rows));
  const addCol = () => onChange(insertTableCol(value, cols));

  const removeLastRow = () => {
    if (rows <= MIN_TABLE_ROWS) return;
    confirmIfNeeded(rowHasContent(value, rows - 1), 'row', () => {
      onChange(deleteTableRow(value, rows - 1));
      clearSelection();
    });
  };

  const removeLastCol = () => {
    if (cols <= MIN_TABLE_COLS) return;
    confirmIfNeeded(colHasContent(value, cols - 1), 'column', () => {
      onChange(deleteTableCol(value, cols - 1));
      clearSelection();
    });
  };

  // Typed row/column counts: clamp, confirm if text would be discarded.
  const applyTypedSize = (nextRows: number, nextCols: number) => {
    if (!isFinite(nextRows) || !isFinite(nextCols)) return;
    const lossy = resizeLosesContent(value, nextRows, nextCols);
    const run = () => {
      onChange(resizeTable(value, nextRows, nextCols));
      clearSelection();
    };
    if (!lossy) {
      run();
      return;
    }
    Alert.alert('Remove rows or columns?', 'Some of the rows or columns being removed have text in them.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: run },
    ]);
  };
  const typedRows = (text: string) => {
    const n = parseInt(text, 10);
    if (!isNaN(n)) applyTypedSize(n, cols);
  };
  const typedCols = (text: string) => {
    const n = parseInt(text, 10);
    if (!isNaN(n)) applyTypedSize(rows, n);
  };

  // ── Grid pieces ────────────────────────────────────────────────────────────

  const showHandles = !readOnly;
  // The editor always shows the names row (that's where names are typed);
  // read-only views only show it once at least one column is named.
  const showNameRow = readOnly ? hasColumnNames(value) : true;

  const sumWidths = (from: number, to: number): number =>
    range(from, to).reduce((total, c) => total + colW(c), 0);

  // A column-name header cell (editable, or plain text when read-only).
  const nameCell = (c: number) =>
    readOnly ? (
      <View
        key={c}
        style={[styles.cell, { width: colW(c), minHeight: 0, borderColor, backgroundColor: headerFill }]}
      >
        <RichText text={value.columns[c] ?? ''} style={[headerTextStyle, styles.cellText]} numberOfLines={1} />
      </View>
    ) : (
      <View
        key={c}
        style={[
          styles.colHeader,
          {
            width: colW(c),
            height: COL_HEADER_HEIGHT,
            borderColor: selCol === c ? NEU_ACCENT : borderColor,
            backgroundColor: handleFill,
          },
        ]}
      >
        <TextInput
          style={[headerTextStyle, styles.colHeaderInput, { color: textColor, fontSize: headerFontSize, lineHeight: headerLineHeight }]}
          value={value.columns[c] ?? ''}
          onChangeText={text => onChange(setTableColumnName(value, c, text.replace(/\n+/g, ' ')))}
          placeholder={columnLabel(c)}
          placeholderTextColor={withAlpha(textColor, '80')}
          numberOfLines={1}
          underlineColorAndroid="transparent"
          accessibilityLabel={`Column ${columnLabel(c)} name`}
        />
        <TouchableOpacity
          style={[styles.colMenu, selCol === c && { backgroundColor: NEU_ACCENT }]}
          onPress={() => { setSelCol(selCol === c ? null : c); setSelRow(null); }}
          activeOpacity={0.7}
          hitSlop={{ top: 4, bottom: 4, left: 4, right: 0 }}
          accessibilityLabel={`Column ${columnLabel(c)} options`}
        >
          <Text style={[styles.colMenuText, { color: selCol === c ? '#2B1D00' : textColor }]}>⋮</Text>
        </TouchableOpacity>
        <ResizeGrip
          axis="col"
          size={colW(c)}
          min={MIN_COL_WIDTH}
          max={MAX_COL_WIDTH}
          color={textColor}
          onLive={w => setLive({ axis: 'col', index: c, value: w })}
          onCommit={w => commitColWidth(c, w)}
          accessibilityLabel={`Resize column ${columnLabel(c)}`}
        />
      </View>
    );

  const addColButton = () => (
    <TouchableOpacity
      key="add-col"
      style={[styles.addStrip, { width: ADD_COL_WIDTH, height: COL_HEADER_HEIGHT, borderColor: strongBorder }]}
      onPress={addCol}
      activeOpacity={0.7}
      accessibilityLabel="Add column"
    >
      <Text style={[styles.addStripText, { color: textColor }]}>+</Text>
    </TouchableOpacity>
  );

  // The pinned first column of a row: [row handle?] [first-column cell],
  // translated by the horizontal scroll offset and painted opaque so the
  // scrolled cells slide underneath it.
  const pinned = (key: string, children: React.ReactNode, width: number) => (
    <Animated.View
      key={key}
      style={[
        styles.pinned,
        {
          width,
          backgroundColor: backgroundColor ?? 'transparent',
          borderRightColor: strongBorder,
          transform: [{ translateX: scrollX }],
        },
      ]}
    >
      {children}
    </Animated.View>
  );

  // The names row: [row-handle spacer] [names…] ["+" add column]. With the
  // first column frozen, the spacer and first name sit in the pinned group.
  const headerRowEl = (key: string, pinFirst: boolean) => {
    const first = pinFirst && cols >= 1;
    return (
      <View key={key} style={[styles.row, { height: COL_HEADER_HEIGHT }]}>
        {first ? (
          pinned('pin', <>
            {showHandles && <View style={{ width: HANDLE_SIZE }} />}
            {nameCell(0)}
          </>, (showHandles ? HANDLE_SIZE + GAP : 0) + colW(0))
        ) : (
          showHandles && <View style={{ width: HANDLE_SIZE }} />
        )}
        {range(first ? 1 : 0, cols).map(nameCell)}
        {showHandles && addColButton()}
      </View>
    );
  };

  // One body cell. `fixed` = the row has an explicit height, so the cell
  // fills it and its text scrolls inside instead of growing the row.
  const dataCell = (r: number, c: number, fixed: boolean) =>
    readOnly ? (
      <View key={c} style={[styles.cell, { width: colW(c), borderColor, overflow: 'hidden' }, fixed && { minHeight: 0 }]}>
        <RichText text={value.cells[r][c]} style={[textStyle, styles.cellText]} />
      </View>
    ) : (
      <View key={c} style={[styles.cell, { width: colW(c), borderColor }, fixed && { minHeight: 0 }]}>
        <TextInput
          style={[textStyle, styles.cellInput, fixed && { flex: 1, minHeight: 0 }]}
          value={value.cells[r][c]}
          onChangeText={text => onChange(setTableCell(value, r, c, text))}
          multiline
          textAlignVertical="top"
          underlineColorAndroid="transparent"
          accessibilityLabel={`Row ${r + 1} column ${columnLabel(c)}`}
        />
      </View>
    );

  // The row-number handle (select the row / drag its bottom edge to resize).
  const handleEl = (r: number) => (
    <View key="handle" style={{ width: HANDLE_SIZE }}>
      <TouchableOpacity
        style={[
          styles.handle,
          { flex: 1, borderColor, backgroundColor: selRow === r ? NEU_ACCENT : handleFill },
        ]}
        onPress={() => { setSelRow(selRow === r ? null : r); setSelCol(null); }}
        activeOpacity={0.7}
        accessibilityLabel={`Row ${r + 1}`}
      >
        <Text style={[styles.handleText, { color: selRow === r ? '#2B1D00' : textColor }]}>{r + 1}</Text>
      </TouchableOpacity>
      <ResizeGrip
        axis="row"
        size={rowGripSize(r)}
        min={MIN_ROW_HEIGHT}
        max={MAX_ROW_HEIGHT}
        color={textColor}
        onLive={nh => setLive({ axis: 'row', index: r, value: nh })}
        onCommit={nh => commitRowHeight(r, nh)}
        style={styles.rowGripPos}
        accessibilityLabel={`Resize row ${r + 1}`}
      />
    </View>
  );

  // A body row. With the first column frozen, the row handle and first cell
  // sit in the pinned group.
  const dataRowEl = (r: number, pinFirst: boolean) => {
    const h = rowH(r);
    const first = pinFirst && cols >= 1;
    return (
      <View
        key={`row-${r}`}
        style={[styles.row, h > 0 ? { height: h } : fill ? { minHeight: DEFAULT_ROW_HEIGHT, flexGrow: 1 } : { minHeight: DEFAULT_ROW_HEIGHT }]}
        onLayout={e => { measuredRowH.current[r] = Math.round(e.nativeEvent.layout.height); }}
      >
        {first ? (
          pinned('pin', <>
            {showHandles && handleEl(r)}
            {dataCell(r, 0, h > 0 || fill)}
          </>, (showHandles ? HANDLE_SIZE + GAP : 0) + colW(0))
        ) : (
          showHandles && handleEl(r)
        )}
        {range(first ? 1 : 0, cols).map(c => dataCell(r, c, h > 0 || fill))}
      </View>
    );
  };

  const renderAddRow = () => (
    <View key="add-row" style={[styles.row, { marginBottom: 0 }]}>
      <View style={{ width: HANDLE_SIZE }} />
      <TouchableOpacity
        style={[
          styles.addStrip,
          { width: sumWidths(0, cols) + Math.max(0, cols - 1) * GAP },
          { height: ADD_ROW_HEIGHT, borderColor: strongBorder },
        ]}
        onPress={addRow}
        activeOpacity={0.7}
        accessibilityLabel="Add row"
      >
        <Text style={[styles.addStripText, { color: textColor }]}>+ Add row</Text>
      </TouchableOpacity>
    </View>
  );

  const frozenStyle = [
    styles.frozenGroup,
    { backgroundColor: backgroundColor ?? 'transparent', borderBottomColor: strongBorder },
  ];

  // ── Single-pane grid ───────────────────────────────────────────────────────

  const renderSinglePane = () => {
    const totalWidth =
      (showHandles ? HANDLE_SIZE + GAP : 0) +
      sumWidths(0, cols) +
      Math.max(0, cols - 1) * GAP +
      (showHandles ? GAP + ADD_COL_WIDTH : 0);
    const pinNames = showNameRow && value.freezeNames;

    const children: React.ReactNode[] = [];
    if (showNameRow) {
      const header = headerRowEl('names', twoPane);
      children.push(pinNames ? <View key="frozen" style={frozenStyle}>{header}</View> : header);
    }
    range(0, rows).forEach(r => children.push(dataRowEl(r, twoPane)));
    if (!readOnly) children.push(renderAddRow());

    return (
      <Animated.ScrollView
        horizontal
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator
        scrollEventThrottle={16}
        onScroll={onHScroll}
      >
        <View style={fill ? { width: totalWidth, height: fillGridHeight } : { width: totalWidth }}>
          <ScrollView
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator
            stickyHeaderIndices={pinNames ? [0] : undefined}
            style={fill ? { height: fillGridHeight } : { maxHeight: viewportMax }}
            contentContainerStyle={fill ? { minHeight: fillGridHeight } : undefined}
          >
            {children}
          </ScrollView>
        </View>
      </Animated.ScrollView>
    );
  };

  const renderGrid = renderSinglePane;

  // ── Read-only ──────────────────────────────────────────────────────────────

  if (readOnly) {
    return (
      <View style={fill ? { height: fillHeight } : undefined}>
        {!!value.title && (
          <RichText text={value.title} style={[titleTextStyle, styles.readOnlyTitle]} />
        )}
        {renderGrid()}
      </View>
    );
  }

  // ── Editable ───────────────────────────────────────────────────────────────

  const stepper = (label: string, count: number, onMinus: () => void, onPlus: () => void, min: number, max: number, onType: (text: string) => void) => (
    <View style={styles.stepper}>
      <Text style={[styles.stepperLabel, { color: textColor }]}>{label}</Text>
      <TouchableOpacity
        style={[styles.stepBtn, { borderColor, opacity: count <= min ? 0.35 : 1 }]}
        onPress={onMinus}
        activeOpacity={0.7}
        accessibilityLabel={`Fewer ${label.toLowerCase()}`}
      >
        <Text style={[styles.stepBtnText, { color: textColor }]}>−</Text>
      </TouchableOpacity>
      <NumField shown={String(count)} onSubmit={onType} color={textColor} borderColor={borderColor} width={count >= 1000 ? 58 : 50} accessibilityLabel={`${label} count`} />
      <TouchableOpacity
        style={[styles.stepBtn, { borderColor, opacity: count >= max ? 0.35 : 1 }]}
        onPress={onPlus}
        activeOpacity={0.7}
        accessibilityLabel={`More ${label.toLowerCase()}`}
      >
        <Text style={[styles.stepBtnText, { color: textColor }]}>+</Text>
      </TouchableOpacity>
    </View>
  );

  // Same look as `stepper`, but shows a text value (e.g. "Auto") and has its
  // own accessibility labels — used for the selected column/row size.
  const sizeStepper = (label: string, shown: string, onMinus: () => void, onPlus: () => void, minusOff: boolean, plusOff: boolean, onType: (text: string) => void) => (
    <View style={styles.stepper}>
      <Text style={[styles.stepperLabel, { color: textColor }]}>{label}</Text>
      <TouchableOpacity
        style={[styles.stepBtn, { borderColor, opacity: minusOff ? 0.35 : 1 }]}
        onPress={onMinus}
        activeOpacity={0.7}
        accessibilityLabel={`Decrease ${label.toLowerCase()}`}
      >
        <Text style={[styles.stepBtnText, { color: textColor }]}>−</Text>
      </TouchableOpacity>
      <NumField shown={shown} onSubmit={onType} color={textColor} borderColor={borderColor} width={56} accessibilityLabel={`${label} in pixels`} />
      <Text style={[styles.stepperLabel, { color: textColor }]}>px</Text>
      <TouchableOpacity
        style={[styles.stepBtn, { borderColor, opacity: plusOff ? 0.35 : 1 }]}
        onPress={onPlus}
        activeOpacity={0.7}
        accessibilityLabel={`Increase ${label.toLowerCase()}`}
      >
        <Text style={[styles.stepBtnText, { color: textColor }]}>+</Text>
      </TouchableOpacity>
    </View>
  );

  const actionBtn = (label: string, onPress: () => void, danger = false) => (
    <TouchableOpacity
      key={label}
      style={[styles.actionBtn, { borderColor: danger ? NEU_DANGER : borderColor }]}
      onPress={onPress}
      activeOpacity={0.7}
    >
      <Text style={[styles.actionBtnText, { color: danger ? NEU_DANGER : textColor }]}>{label}</Text>
    </TouchableOpacity>
  );

  const renderContextBar = () => {
    if (selCol !== null && selCol < cols) {
      const w = value.colWidths[selCol] ?? DEFAULT_COL_WIDTH;
      return (
        <View style={styles.contextBar}>
          <Text style={[styles.contextLabel, { color: textColor }]} numberOfLines={1}>
            Column {value.columns[selCol]?.trim() ? `"${value.columns[selCol].trim()}"` : columnLabel(selCol)}
          </Text>
          {sizeStepper(
            'Width',
            String(w),
            () => onChange(setColWidth(value, selCol, w - COL_WIDTH_STEP)),
            () => onChange(setColWidth(value, selCol, w + COL_WIDTH_STEP)),
            w <= MIN_COL_WIDTH,
            w >= MAX_COL_WIDTH,
            text => {
              const n = parseInt(text, 10);
              if (!isNaN(n)) onChange(setColWidth(value, selCol, n));
            },
          )}
          {w !== DEFAULT_COL_WIDTH && actionBtn('Reset', () => onChange(setColWidth(value, selCol, DEFAULT_COL_WIDTH)))}
          {actionBtn('Insert left', () => { onChange(insertTableCol(value, selCol)); clearSelection(); })}
          {actionBtn('Insert right', () => { onChange(insertTableCol(value, selCol + 1)); clearSelection(); })}
          {cols > MIN_TABLE_COLS &&
            actionBtn('Delete', () =>
              confirmIfNeeded(colHasContent(value, selCol), 'column', () => {
                onChange(deleteTableCol(value, selCol));
                clearSelection();
              }), true)}
        </View>
      );
    }
    if (selRow !== null && selRow < rows) {
      const stored = value.rowHeights[selRow] ?? 0;
      const current = stored || measuredRowH.current[selRow] || DEFAULT_ROW_HEIGHT;
      return (
        <View style={styles.contextBar}>
          <Text style={[styles.contextLabel, { color: textColor }]}>Row {selRow + 1}</Text>
          {sizeStepper(
            'Height',
            stored ? String(stored) : 'Auto',
            () => onChange(setRowHeight(value, selRow, current - ROW_HEIGHT_STEP)),
            () => onChange(setRowHeight(value, selRow, current + ROW_HEIGHT_STEP)),
            !!stored && stored <= MIN_ROW_HEIGHT,
            !!stored && stored >= MAX_ROW_HEIGHT,
            text => {
              const t = text.trim().toLowerCase();
              const n = parseInt(t, 10);
              if (t === '' || t === 'auto' || n === 0) onChange(setRowHeight(value, selRow, 0));
              else if (!isNaN(n)) onChange(setRowHeight(value, selRow, n));
            },
          )}
          {stored > 0 && actionBtn('Auto', () => onChange(setRowHeight(value, selRow, 0)))}
          {actionBtn('Insert above', () => { onChange(insertTableRow(value, selRow)); clearSelection(); })}
          {actionBtn('Insert below', () => { onChange(insertTableRow(value, selRow + 1)); clearSelection(); })}
          {rows > MIN_TABLE_ROWS &&
            actionBtn('Delete', () =>
              confirmIfNeeded(rowHasContent(value, selRow), 'row', () => {
                onChange(deleteTableRow(value, selRow));
                clearSelection();
              }), true)}
        </View>
      );
    }
    // In Fill mode the hint is dropped so the grid gets the room.
    if (fill) return null;
    return (
      <Text style={[styles.hint, { color: textColor }]}>
        Drag a column or row edge to resize. Tap ⋮ or a row number for more.
      </Text>
    );
  };

  const toggle = (label: string, checked: boolean, onPress: () => void) => (
    <TouchableOpacity
      style={[styles.toggle, { borderColor }]}
      onPress={onPress}
      activeOpacity={0.7}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
    >
      <CheckboxIcon checked={checked} size={16} />
      <Text style={[styles.toggleText, { color: textColor }]}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <View style={fill ? { height: fillHeight } : undefined}>
      <TextInput
        style={[titleTextStyle, styles.titleInput]}
        placeholder="Title..."
        placeholderTextColor="#8E8E93"
        value={value.title}
        onChangeText={title => onChange({ ...value, title })}
        underlineColorAndroid="transparent"
      />

      {showTableControls && (
        <>
      <View style={styles.sizeRow}>
        {stepper('Rows', rows, removeLastRow, addRow, MIN_TABLE_ROWS, MAX_TABLE_ROWS, typedRows)}
        {stepper('Columns', cols, removeLastCol, addCol, MIN_TABLE_COLS, MAX_TABLE_COLS, typedCols)}
      </View>

      <View style={[styles.sizeRow, { justifyContent: 'flex-start', flexWrap: 'wrap', gap: 6 }]}>
        <Text style={[styles.stepperLabel, { color: textColor }]}>Table height</Text>
        <TouchableOpacity
          style={[styles.toggle, { borderColor: value.gridHeight === 0 ? NEU_ACCENT : borderColor }]}
          onPress={() => onChange(setGridHeight(value, 0))}
          activeOpacity={0.7}
          accessibilityLabel="Table height automatic"
        >
          <Text style={[styles.toggleText, { color: textColor }]}>Auto</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.toggle, { borderColor: value.gridHeight > 0 ? NEU_ACCENT : borderColor }]}
          onPress={() => value.gridHeight === 0 && onChange(setGridHeight(value, DEFAULT_CUSTOM_GRID_HEIGHT))}
          activeOpacity={0.7}
          accessibilityLabel="Table height custom"
        >
          <Text style={[styles.toggleText, { color: textColor }]}>Custom</Text>
        </TouchableOpacity>
        {value.gridHeight > 0 && (
          <>
            <NumField
              shown={String(value.gridHeight)}
              onSubmit={text => {
                const n = parseInt(text, 10);
                if (!isNaN(n)) onChange(setGridHeight(value, n));
              }}
              color={textColor}
              borderColor={borderColor}
              width={62}
              accessibilityLabel="Table height in pixels"
            />
            <Text style={[styles.stepperLabel, { color: textColor }]}>px</Text>
          </>
        )}
      </View>
      {value.gridHeight > availableMax && (
        <Text style={[styles.hint, { color: textColor, marginBottom: 8 }]}>
          Shown at {availableMax} px — that's all the room in this sticky.
        </Text>
      )}

      <View style={styles.toggleRow}>
        {toggle('Freeze column names', value.freezeNames, () => onChange({ ...value, freezeNames: !value.freezeNames }))}
        {toggle('Freeze first column', value.freezeFirstCol, () => onChange({ ...value, freezeFirstCol: !value.freezeFirstCol }))}
      </View>
        </>
      )}

      {renderGrid()}

      <View style={{ minHeight: 34, marginTop: 8 }}>{renderContextBar()}</View>
    </View>
  );
};

const styles = StyleSheet.create({
  // No fontWeight here: titleTextStyle already resolves the bold variant of
  // the selected font (see utils/fontResolver.ts), and layering fontWeight on
  // a bundled custom font can make Android fall back to the default font.
  titleInput: { paddingVertical: 6, paddingHorizontal: 0, marginBottom: 6 },
  readOnlyTitle: { marginBottom: 8 },
  sizeRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8 },
  toggleRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: StyleSheet.hairlineWidth * 2, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5 },
  toggleText: { fontSize: 12 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stepperLabel: { fontSize: 12 },
  stepBtn: { width: 28, height: 28, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth * 2, alignItems: 'center', justifyContent: 'center' },
  stepBtnText: { fontSize: 16, lineHeight: 18 },
  numField: { height: 28, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth * 2, textAlign: 'center', fontSize: 13, fontWeight: '700', paddingVertical: 0, paddingHorizontal: 4 },
  stepCount: { minWidth: 18, textAlign: 'center', fontSize: 13, fontWeight: '700' },
  // One grid row: [row handle] [cells…] with a GAP between each, and a GAP
  // below it. (Margins rather than the parent's `gap`, so it keeps working
  // when a row is wrapped into a sticky group.)
  row: { flexDirection: 'row', alignItems: 'stretch', gap: GAP, marginBottom: GAP },
  frozenGroup: { paddingBottom: 2, borderBottomWidth: StyleSheet.hairlineWidth * 2, marginBottom: GAP },
  // The frozen first column of a row (row number + first cell). Sits above
  // the cells scrolling beneath it; width/background are set inline.
  pinned: { flexDirection: 'row', alignItems: 'stretch', gap: GAP, zIndex: 2, borderRightWidth: PANE_BORDER },
  handle: { borderRadius: 8, borderWidth: StyleSheet.hairlineWidth * 2, alignItems: 'center', justifyContent: 'center' },
  handleText: { fontSize: 11, fontWeight: '700' },
  colHeader: { borderRadius: 8, borderWidth: 1, flexDirection: 'row', alignItems: 'center', paddingLeft: 6 },
  colHeaderInput: { flex: 1, minWidth: 0, paddingVertical: 0, paddingHorizontal: 0 },
  colMenu: { width: COL_MENU_SIZE, height: COL_MENU_SIZE, borderRadius: 6, alignItems: 'center', justifyContent: 'center', marginRight: 2 },
  colMenuText: { fontSize: 16, lineHeight: 18, fontWeight: '700' },
  gripCol: { width: GRIP_THICKNESS, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
  gripBarCol: { width: 3, height: 14, borderRadius: 2 },
  gripRow: { height: GRIP_THICKNESS, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
  gripBarRow: { height: 3, width: 14, borderRadius: 2 },
  rowGripPos: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  cell: { borderWidth: StyleSheet.hairlineWidth * 2, borderRadius: 8, minHeight: DEFAULT_ROW_HEIGHT, justifyContent: 'center' },
  cellInput: { paddingHorizontal: 8, paddingVertical: 6, minHeight: DEFAULT_ROW_HEIGHT },
  cellText: { paddingHorizontal: 8, paddingVertical: 6 },
  addStrip: { borderWidth: 1, borderStyle: 'dashed', borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  addStripText: { fontSize: 13 },
  contextBar: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  contextLabel: { fontSize: 12, fontWeight: '700', marginRight: 2 },
  actionBtn: { borderWidth: StyleSheet.hairlineWidth * 2, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 },
  actionBtnText: { fontSize: 12 },
  hint: { fontSize: 12, opacity: 0.7 },
});

export default TableEditor;