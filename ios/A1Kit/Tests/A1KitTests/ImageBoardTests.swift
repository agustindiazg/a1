import CoreGraphics
import Foundation
import Testing
@testable import A1Kit

private func image(_ id: ImageID, x: Double, y: Double = 0, z: Double = 1) throws -> SavedImage {
  let json = """
    {"id":\(id),"projectId":1,"contentType":"image/jpeg","bytes":1,"width":500,"height":250,"createdAt":1,"board":{"x":\(x),"y":\(y),"z":\(z)}}
    """
  return try JSONDecoder().decode(SavedImage.self, from: Data(json.utf8))
}

private func at(_ id: ImageID, _ x: Double) -> BoardPosition { BoardPosition(id: id, x: x, y: 0, z: 1) }

@Suite struct ImageBoardTests {
  @Test func decodesTheLiveEvent() throws {
    let data = Data(#"{"projectId":1,"positions":[{"id":7,"x":-10,"y":20,"z":3}]}"#.utf8)
    guard case let .imageBoard(projectId, positions)? = try ServerEvent.decode(name: "image-board", data: data) else {
      Issue.record("image-board wasn't decoded")
      return
    }
    #expect(projectId == 1)
    #expect(positions == [BoardPosition(id: 7, x: -10, y: 20, z: 3)])
  }

  @Test func everyImageIsAsWide() throws {
    #expect(try image(1, x: 10, y: 20).boardBox == CGRect(x: 10, y: 20, width: 250, height: 125))
  }

  @Test func zoomingKeepsWhatIsUnderTheFingers() {
    let camera = BoardCamera(x: 30, y: -40, zoom: 0.5)
    let point = CGPoint(x: 100, y: 200)
    let zoomed = camera.zoomed(by: 2, at: point)
    #expect(zoomed.zoom == 1)
    #expect(zoomed.onBoard(point) == camera.onBoard(point))
    #expect(camera.zoomed(by: 100, at: point).zoom == BoardCamera.zooms.upperBound)
  }

  @Test func opensWholeOrAtItsCorner() {
    let screen = CGSize(width: 400, height: 700)
    let small = BoardCamera.opening([CGRect(x: 100, y: 100, width: 250, height: 250)], in: screen)
    #expect(small.zoom == 1.2)
    #expect(small.onBoard(CGPoint(x: 200, y: 350)) == CGPoint(x: 225, y: 225))
    let big = BoardCamera.opening([CGRect(x: -500, y: 0, width: 5000, height: 300)], in: screen)
    #expect(big.zoom == 0.42)
    #expect(abs(big.x - (24 + 500 * 0.42)) < 0.001)
  }

  @Test func goesToAnImageOnlyIfItIsOff() {
    let camera = BoardCamera(x: 0, y: 0, zoom: 1)
    let free = CGRect(x: 0, y: 60, width: 1000, height: 600)
    #expect(camera.revealing(CGRect(x: 100, y: 100, width: 250, height: 250), in: free) == camera)
    let moved = camera.revealing(CGRect(x: 1200, y: -300, width: 250, height: 250), in: free)
    #expect(moved == BoardCamera(x: -474, y: 384, zoom: 1))
  }

  @Test func neverShowsAnEmptyPart() {
    let phone = CGSize(width: 390, height: 600)
    let far = [CGRect(x: 0, y: 6000, width: 250, height: 250), CGRect(x: 6000, y: 0, width: 250, height: 250)]
    for camera in [BoardCamera.fitting(far, in: phone), .opening(far, in: phone)] {
      let seen = camera.onBoard(CGRect(origin: .zero, size: phone))
      #expect(far.contains { $0.intersects(seen) })
    }
  }

  /// Image 1 went from 0 to 100, and then to 200.
  private func twoMoves() -> BoardHistory {
    var history = BoardHistory()
    for x in [0.0, 100] {
      let step = history.record()
      history.answered(step, BoardResult(positions: [at(1, x + 100)], previous: [at(1, x)]))
    }
    return history
  }

  @Test func refusedUndosComeBackInTheirOrder() throws {
    var history = twoMoves()
    let second = history.undo([try image(1, x: 200)])
    let first = history.undo([try image(1, x: 100)])
    history.refused(try #require(second))
    history.refused(try #require(first))
    let again = history.undo([try image(1, x: 200)])
    #expect(again?.moves.map(\.x) == [100])
    let last = history.undo([try image(1, x: 100)])
    #expect(last?.moves.map(\.x) == [0])
  }

  @Test func aRefusedUndoOrRedoDoesNotComeBackOverSomethingNewer() throws {
    var history = twoMoves()
    let undone = history.undo([try image(1, x: 200)])
    let redone = history.redo([try image(1, x: 100)])
    history.refused(try #require(undone)) // it was redone since
    #expect(history.canUndo && !history.canRedo)
    let newer = history.record()
    history.refused(try #require(redone))
    #expect(!history.canRedo && history.isLast(newer))
  }

  @Test func undoLeavesAloneWhatSomeoneMovedSince() throws {
    var history = BoardHistory()
    let before = [try image(1, x: 0), try image(2, x: 300)]
    let step = history.record()
    #expect(!history.canUndo) // not answered yet
    let after = [try image(1, x: 50, z: 2), try image(2, x: 350, z: 3)]
    history.answered(step, BoardResult(positions: after.map(\.position), previous: before.map(\.position)))
    let someoneMoved = [after[0], try image(2, x: 900)]
    let undoing = history.undo(someoneMoved)
    let undone = try #require(undoing)
    #expect(undone.moves == [BoardMove(id: 1, x: 0, y: 0, z: 1)])
    #expect(undone.skipped)
    #expect(history.canRedo && !history.canUndo)
    let redoing = history.redo(before)
    let redone = try #require(redoing)
    #expect(redone.moves.map(\.id) == [1]) // the skipped one stays where someone put it
    #expect(!redone.skipped)

    // The server didn't take it: it can be done again.
    history.refused(redone)
    #expect(history.canRedo && !history.canUndo)
  }

  @Test func aRefusedMoveIsNotUndone() {
    var history = BoardHistory()
    let step = history.record()
    history.answered(step, nil)
    #expect(!history.canUndo)
  }

  @Test func aLoadedListDoesNotUndoANewerMove() throws {
    var moves = BoardMoves()
    moves.arrived([at(1, 10)], in: 1)
    let asked = moves.asked()
    #expect(moves.place(of: 1, in: 1, since: asked) == nil)
    moves.arrived([at(2, 20)], in: 1)
    #expect(moves.place(of: 2, in: 1, since: asked)?.x == 20)
    #expect(moves.place(of: 2, in: nil, since: asked) == nil) // it moved to another board
    moves.takeOff([try image(1, x: 10)])
    #expect(moves.place(of: 1, in: 1, since: moves.asked())?.x == 10)
  }

  @Test func whatOthersDidAfterAMoveWins() throws {
    var moves = BoardMoves()
    moves.takeOff([try image(1, x: 0)])
    moves.show([at(1, 100)], in: 1)
    for x in [5.0, 100, 300] { moves.arrived([at(1, x)], in: 1) } // the second is this move's own
    #expect(moves.place(of: 1, in: 1, since: -1)?.x == 100)
    moves.land([1], [at(1, 100)], in: 1, sent: 99)
    #expect(moves.place(of: 1, in: 1, since: -1)?.x == 300)
  }

  @Test func aRefusedMoveGoesBackToTheLastPlaceHeard() throws {
    var moves = BoardMoves()
    moves.takeOff([try image(1, x: 10), try image(2, x: 20)])
    moves.show([at(1, 100), at(2, 100)], in: 1)
    moves.arrived([at(2, 30)], in: 1)
    moves.land([1, 2], [], in: 1, sent: 99)
    #expect(moves.place(of: 1, in: 1, since: -1)?.x == 10)
    #expect(moves.place(of: 2, in: 1, since: -1)?.x == 30)
  }

  @Test func tidyingDoesNotTakeBackAMoveMadeMeanwhile() throws {
    var moves = BoardMoves()
    moves.takeOff([try image(1, x: 0), try image(2, x: 0)]) // tidying
    moves.takeOff([try image(1, x: 0)])
    moves.show([at(1, 100)], in: 1)
    moves.land([1, 2], [at(1, 7), at(2, 7), at(3, 7)], in: 1, sent: 99)
    #expect([1, 2, 3].map { moves.place(of: $0, in: 1, since: -1)?.x } == [100, 7, 7])
    moves.land([1], [], in: 1, sent: 99)
    #expect(moves.place(of: 1, in: 1, since: -1)?.x == 7)
  }

  @Test func tidyingKeepsWhatOthersDidToAnImageThisDeviceDidNotHave() throws {
    var moves = BoardMoves()
    moves.takeOff([try image(1, x: 0)])
    let time = moves.time
    moves.arrived([at(2, 800)], in: 1)
    moves.land([1], [at(1, 264), at(2, 264), at(3, 264)], in: 1, sent: time)
    #expect([1, 2, 3].map { moves.place(of: $0, in: 1, since: -1)?.x } == [264, 800, 264])

    // Nor if a list brought it.
    moves.takeOff([try image(1, x: 264)])
    let again = moves.time
    moves.arrived([at(2, 900)], in: 1)
    moves.listed(moves.asked())
    moves.land([1], [at(1, 264), at(2, 264)], in: 1, sent: again)
    #expect(moves.place(of: 2, in: 1, since: -1) == nil)
  }
}
