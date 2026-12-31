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

@Suite struct ImageBoardTests {
  @Test func decodesTheLiveEvent() throws {
    let data = Data(#"{"projectId":1,"positions":[{"id":7,"x":-10,"y":20,"z":3}]}"#.utf8)
    guard case let .imageBoard(positions)? = try ServerEvent.decode(name: "image-board", data: data) else {
      Issue.record("image-board wasn't decoded")
      return
    }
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
    let small = BoardCamera.opening(CGRect(x: 100, y: 100, width: 250, height: 250), in: screen)
    #expect(small.zoom == 1.2)
    #expect(small.onBoard(CGPoint(x: 200, y: 350)) == CGPoint(x: 225, y: 225))
    let big = BoardCamera.opening(CGRect(x: -500, y: 0, width: 5000, height: 300), in: screen)
    #expect(big.zoom == 0.42)
    #expect(abs(big.x - (24 + 500 * 0.42)) < 0.001)
  }

  @Test func undoLeavesAloneWhatSomeoneMovedSince() throws {
    var history = BoardHistory()
    let before = [try image(1, x: 0), try image(2, x: 300)]
    let step = history.record(before.map(\.position))
    #expect(!history.canUndo) // not answered yet
    let after = [try image(1, x: 50, z: 2), try image(2, x: 350, z: 3)]
    history.answered(step, after.map(\.position))
    let someoneMoved = [after[0], try image(2, x: 900)]
    let undoing = history.undo(someoneMoved)
    let undone = try #require(undoing)
    #expect(undone.moves == [BoardMove(id: 1, x: 0, y: 0, z: 1)])
    #expect(undone.skipped)
    #expect(history.canRedo && !history.canUndo)
    let redoing = history.redo(before)
    let redone = try #require(redoing)
    #expect(redone.moves.map(\.x) == [50, 350])
    #expect(!redone.skipped)
  }

  @Test func aRefusedMoveIsNotUndone() {
    var history = BoardHistory()
    let step = history.record([])
    history.answered(step, nil)
    #expect(!history.canUndo)
  }

  @Test func aLoadedListDoesNotUndoANewerMove() {
    var moves = BoardMoves()
    moves.changed([1])
    let asked = moves.asked()
    #expect(!moves.keeps(1, since: asked))
    moves.changed([2])
    #expect(moves.keeps(2, since: asked))
    moves.started([1])
    #expect(moves.keeps(1, since: moves.asked()))
    moves.settled([1])
    #expect(!moves.isSending(1))
  }
}
