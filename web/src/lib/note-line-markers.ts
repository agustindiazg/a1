// Task, link and comment ids (`^t123`, `^l45`, `^c12`) kept out of the editor's text: markers on
// their lines that follow edits, written back into the body on save.

import { Annotation, MapMode, RangeSet, RangeValue, StateEffect, StateField, type EditorState, type Range } from "@codemirror/state";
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

export const taskIdsField = StateField.define<RangeSet<TaskIdMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setTaskIds)) return e.value;
    return tr.docChanged ? value.map(tr.changes) : value;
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
