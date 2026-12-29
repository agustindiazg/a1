// Task, link and comment ids (`^t123`, `^l45`, `^c12`) kept out of the editor's text: markers on
// their lines that follow edits, written back into the body on save.

import { Annotation, MapMode, RangeSet, RangeValue, StateEffect, StateField, type EditorState, type Range, type Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { withLineIds, withoutLineIds, type LineId } from "../../../shared/note-lines.ts";

/** Marks a transaction that loaded someone else's text, so it isn't treated as a local edit. */
export const remoteLoad = Annotation.define<boolean>();

export class TaskIdMarker extends RangeValue {
  readonly id: LineId;
  constructor(id: LineId) {
    super();
    this.id = id;
  }
  // Sticks to the start of its line: text typed at the very start stays on the same line, and the
  // marker goes away when its line is deleted.
  override startSide = 1;
  override endSide = 1;
  override mapMode = MapMode.TrackDel;
  override eq(other: RangeValue): boolean {
    return other instanceof TaskIdMarker && other.id === this.id;
  }
}

export const setTaskIds = StateEffect.define<RangeSet<TaskIdMarker>>();

/** Puts back markers a change took away, at positions in the document after this transaction (an undo). */
export const restoreMarkers = StateEffect.define<readonly { id: LineId; pos: number }[]>({
  map: (value, mapping) =>
    value.flatMap((m) => {
      const pos = mapping.mapPos(m.pos, 1, MapMode.TrackDel);
      return pos === null ? [] : [{ ...m, pos }];
    }),
});

/**
 * Comment markers whose line `tr` takes away: joined into the one above (Backspace at its start, or
 * a deletion ending there), or deleted from its start through its line break. Plain mapping would
 * move them to the line above or below; they go loose instead.
 */
function lostComments(markers: RangeSet<TaskIdMarker>, tr: Transaction): Set<LineId> {
  const lost = new Set<LineId>();
  const doc = tr.startState.doc;
  tr.changes.iterChangedRanges((fromA, toA) => {
    if (toA === fromA) return;
    markers.between(fromA, toA, (pos, _to, marker) => {
      if (!marker.id.startsWith("c")) return;
      if (pos < toA ? doc.sliceString(pos, toA).includes("\n") : fromA < pos && !startsLine(tr, tr.changes.mapPos(pos, 1))) lost.add(marker.id);
    });
  });
  return lost;
}

function startsLine(tr: Transaction, pos: number): boolean {
  return tr.newDoc.lineAt(pos).from === pos;
}

/** The markers after `tr`'s changes: mapped, minus those of lines it deleted or joined into another. */
function mapMarkers(markers: RangeSet<TaskIdMarker>, tr: Transaction): RangeSet<TaskIdMarker> {
  const mapped = markers.map(tr.changes);
  const lost = lostComments(markers, tr);
  return lost.size === 0 ? mapped : mapped.update({ filter: (_from, _to, marker) => !lost.has(marker.id) });
}

function restore(markers: RangeSet<TaskIdMarker>, back: readonly { id: LineId; pos: number }[]): RangeSet<TaskIdMarker> {
  const present = new Set<LineId>();
  markers.between(0, Number.MAX_SAFE_INTEGER, (_from, _to, marker) => {
    present.add(marker.id);
  });
  const add = back.filter((m) => !present.has(m.id)).map((m) => new TaskIdMarker(m.id).range(m.pos));
  return add.length ? markers.update({ add, sort: true }) : markers;
}

export const taskIdsField = StateField.define<RangeSet<TaskIdMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setTaskIds)) return e.value;
    let next = tr.docChanged ? mapMarkers(value, tr) : value;
    for (const e of tr.effects) if (e.is(restoreMarkers)) next = restore(next, e.value);
    return next;
  },
});

export function markersFor(state: EditorState, ids: readonly (LineId | null)[]): RangeSet<TaskIdMarker> {
  const ranges: Range<TaskIdMarker>[] = [];
  ids.forEach((id, i) => {
    if (id !== null && i < state.doc.lines) ranges.push(new TaskIdMarker(id).range(state.doc.line(i + 1).from));
  });
  return RangeSet.of(ranges, true);
}

/** The note body as stored: the editor's text with task and link ids put back on their lines. */
export function serializeNote(state: EditorState): string {
  const ids: (LineId | null)[] = Array.from({ length: state.doc.lines }, () => null);
  state.field(taskIdsField).between(0, state.doc.length, (from, _to, marker) => {
    ids[state.doc.lineAt(from).number - 1] ??= marker.id;
  });
  return withLineIds(state.doc.toString(), ids);
}

/** Replaces the editor's content with `body` (a stored note), changing only what differs. */
export function loadNoteBody(view: EditorView, body: string): void {
  const { text, ids } = withoutLineIds(body);
  const current = view.state.doc.toString();
  let start = 0;
  while (start < current.length && start < text.length && current[start] === text[start]) start++;
  let endCur = current.length;
  let endNew = text.length;
  while (endCur > start && endNew > start && current[endCur - 1] === text[endNew - 1]) {
    endCur--;
    endNew--;
  }
  const changes = current === text ? [] : [{ from: start, to: endCur, insert: text.slice(start, endNew) }];
  const next = view.state.update({ changes }).state;
  view.dispatch({ changes, effects: setTaskIds.of(markersFor(next, ids)), annotations: remoteLoad.of(true) });
}
