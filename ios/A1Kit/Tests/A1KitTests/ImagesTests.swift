import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import A1Kit

/// A drawn picture as a file's bytes: solid blue, or see-through.
private func picture(_ width: Int, _ height: Int, type: UTType = .png, clear: Bool = false, properties: [CFString: Any] = [:]) -> Data {
  let context = CGContext(
    data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  )!
  if !clear {
    context.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 1, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
  }
  let out = NSMutableData()
  let destination = CGImageDestinationCreateWithData(out, type.identifier as CFString, 1, nil)!
  CGImageDestinationAddImage(destination, context.makeImage()!, properties as CFDictionary)
  CGImageDestinationFinalize(destination)
  return out as Data
}

private func properties(_ data: Data) -> [CFString: Any] {
  let source = CGImageSourceCreateWithData(data as CFData, nil)!
  return CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] ?? [:]
}

@Suite struct PreparedImageTests {
  @Test func scalesDownToJPEGAndNeverUp() throws {
    let big = try #require(PreparedImage(picture(4000, 3000)))
    #expect((big.width, big.height) == (2000, 1500))
    #expect(big.data.prefix(3) == Data([0xFF, 0xD8, 0xFF]))
    #expect(big.data.count <= PreparedImage.targetBytes)
    let small = try #require(PreparedImage(picture(300, 200)))
    #expect((small.width, small.height) == (300, 200))
    #expect(small.thumbnail == nil)
  }

  @Test func makesAThumbnail() throws {
    func size(_ width: Int, _ height: Int) throws -> [Int] {
      let prepared = try #require(PreparedImage(picture(width, height)))
      let info = properties(try #require(prepared.thumbnail))
      return [info[kCGImagePropertyPixelWidth] as? Int ?? 0, info[kCGImagePropertyPixelHeight] as? Int ?? 0]
    }
    #expect(try size(4000, 3000) == [800, 600])
    #expect(try size(1000, 6000) == [320, 1920], "a long screenshot keeps its width")
  }

  @Test func aLongScreenshotKeepsAReadableWidth() throws {
    let long = try #require(PreparedImage(picture(1000, 6000)))
    #expect((long.width, long.height) == (800, 4800))
  }

  @Test func turnsItUprightAndDropsTheLocation() throws {
    let photo = picture(400, 200, type: .jpeg, properties: [
      kCGImagePropertyOrientation: 6,
      kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 34.6, kCGImagePropertyGPSLatitudeRef: "S"],
    ])
    #expect(properties(photo)[kCGImagePropertyGPSDictionary] != nil)
    let prepared = try #require(PreparedImage(photo))
    #expect((prepared.width, prepared.height) == (200, 400))
    #expect(properties(prepared.data)[kCGImagePropertyGPSDictionary] == nil)
  }

  @Test func transparencyBecomesWhite() throws {
    let prepared = try #require(PreparedImage(picture(50, 50, clear: true)))
    let image = try #require(ImageDecoder.thumbnail(prepared.data, maxPixel: 50))
    var pixel = [UInt8](repeating: 0, count: 4)
    let context = CGContext(
      data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )
    context?.draw(image, in: CGRect(x: 0, y: 0, width: 1, height: 1))
    #expect(pixel.prefix(3).allSatisfy { $0 > 250 })
  }

  @Test func refusesWhatIsNotAPicture() {
    #expect(PreparedImage(Data("hola".utf8)) == nil)
  }
}

@Suite struct ImageWireTests {
  @Test func patchClearsWithNullAndLeavesTheRestAlone() throws {
    func json(_ patch: ImagePatch) throws -> String { String(decoding: try JSONEncoder().encode(patch), as: UTF8.self) }
    #expect(try json(ImagePatch(projectId: .some(nil))) == #"{"projectId":null}"#)
    #expect(try json(ImagePatch(caption: .some("Hola"))) == #"{"caption":"Hola"}"#)
  }

  @Test func decodesTheLiveEvent() throws {
    guard case .imagesChanged? = try ServerEvent.decode(name: "images-changed", data: Data("{}".utf8)) else {
      Issue.record("images-changed wasn't decoded")
      return
    }
  }
}

/// Against a server with image storage (`npm run dev:images` from the repo root):
/// `A1_TEST_IMAGES=http://localhost:3917 swift test`.
@Suite(.enabled(if: ProcessInfo.processInfo.environment["A1_TEST_IMAGES"] != nil))
@MainActor struct LiveImagesTests {
  let base = URL(string: ProcessInfo.processInfo.environment["A1_TEST_IMAGES"] ?? "http://localhost:3000")!

  private func until(_ what: String, _ done: () -> Bool) async throws {
    for _ in 0..<200 where !done() { try await Task.sleep(for: .milliseconds(25)) }
    try #require(done(), "\(what)")
  }

  @Test func uploadsShowsEditsMovesAndRestores() async throws {
    let store = AppStore(api: APIClient(baseURL: base, configuration: .ephemeral))
    try await store.signup(username: "img_\(UUID().uuidString.prefix(8).lowercased())", password: "correct horse")
    let project = try #require(await store.createProject(name: "Casa"))
    try await until("the first load") { store.images != nil }

    let prepared = try #require(PreparedImage(picture(1200, 800)))
    let image = try await store.addImage(prepared, caption: "Living", projectId: project.id)
    #expect(store.images(in: project.id).map(\.id) == [image.id])
    #expect((image.width, image.height, image.caption) == (1200, 800, "Living"))

    // Another device downloads the very same bytes, through the signed redirect.
    let files = ImageFiles(api: store.api, folder: .temporaryDirectory.appending(path: UUID().uuidString))
    #expect(image.hasThumbnail == true)
    #expect(try await files.preview(of: image, maxPixel: 800).width == 800)
    #expect(try await files.data(for: ImageThumbnail(image: image)) == prepared.thumbnail)
    await files.keep([image])
    #expect(try await files.data(for: image) == prepared.data)
    await files.clear()

    store.setImageCaption(image.id, "  ")
    store.moveImage(image.id, to: nil)
    #expect(store.image(image.id)?.projectId == nil)
    for _ in 0..<200 {
      let saved = try await store.api.images().first
      if saved?.projectId == nil, saved?.caption == nil { break }
      try await Task.sleep(for: .milliseconds(25))
    }
    let saved = try #require(try await store.api.images().first)
    #expect(saved.projectId == nil && saved.caption == nil && saved.ownerId == store.me?.id)

    // Quick moves end where the last one says, whatever order the answers come in.
    _ = store.moveImage(image.id, to: project.id)
    #expect(await store.moveImage(image.id, to: nil)?.value == true)
    #expect(store.image(image.id)?.projectId == nil)

    // A note the server didn't take waits for the next time the image opens.
    #expect(await store.moveImage(image.id, to: 999_999, caption: "Cocina")?.value == false)
    #expect(store.images?.first?.projectId == nil && store.images?.first?.caption == nil)
    #expect(store.takeUnsavedImageCaption(image.id) == "Cocina")
    #expect(store.takeUnsavedImageCaption(image.id) == nil)
    store.lastError = nil

    let undo = store.deleteImage(image.id)
    #expect(store.visibleImages.isEmpty)
    undo()
    try await until("the restored image") { store.image(image.id) != nil }
    #expect(store.lastError == nil)
    await store.logout()
    #expect(store.images == nil)
  }

  @Test func movesOnTheCanvasReachTheOtherDevice() async throws {
    let one = AppStore(api: APIClient(baseURL: base, configuration: .ephemeral))
    let name = "img_\(UUID().uuidString.prefix(8).lowercased())"
    try await one.signup(username: name, password: "correct horse")
    let project = try #require(await one.createProject(name: "Casa"))
    let first = try await one.addImage(try #require(PreparedImage(picture(400, 200))), caption: "A", projectId: project.id)
    let second = try await one.addImage(try #require(PreparedImage(picture(400, 200))), caption: "B", projectId: project.id)
    #expect(first.board != nil && first.board != second.board)

    let two = AppStore(api: APIClient(baseURL: base, configuration: .ephemeral))
    try await two.login(username: name, password: "correct horse")
    try await until("the other device's images") { two.images?.count == 2 && two.isUpToDate }

    let moving = one.moveOnBoard(project.id, [BoardMove(id: first.id, x: 700, y: -80)])
    #expect(one.image(first.id)?.board?.x == 700)
    let answer = try #require(await moving.value)
    try await until("the move") { two.image(first.id)?.position == answer.positions.first }
    #expect(one.image(first.id)?.position == answer.positions.first)
    #expect(answer.previous == [first.position])
    #expect(one.image(second.id)?.board == second.board)

    let tidied = try #require(await one.tidyBoard(project.id).value)
    #expect(Set(tidied.positions.map(\.id)) == [first.id, second.id])
    try await until("the tidy board") { Set(two.images(in: project.id).map(\.position)) == Set(tidied.positions) }

    // What the server refuses goes back.
    let place = one.image(first.id)?.board
    #expect(await one.moveOnBoard(project.id, [BoardMove(id: first.id, x: 9_000_000, y: 0)]).value == nil)
    #expect(one.image(first.id)?.board == place)

    // In another project it takes the place the server finds there, not the one it had.
    let other = try #require(await one.createProject(name: "Otra"))
    #expect(await one.moveImage(first.id, to: other.id)?.value == true)
    try await until("its new place") { one.image(first.id).map { $0.position.x == 0 && $0.position.y == 0 } == true }

    // After signing out, what was waiting isn't sent.
    let late = one.moveOnBoard(project.id, [BoardMove(id: second.id, x: 1, y: 1)])
    let later = one.moveOnBoard(project.id, [BoardMove(id: second.id, x: 2, y: 2)])
    one.signedOutLocally()
    #expect(await late.value?.positions.isEmpty == true)
    #expect(await later.value?.positions.isEmpty == true)
    #expect(two.image(second.id)?.board?.x != 2)
  }

  /// The Share extension's client sends its cookie by hand: it must reach A1 and never the storage.
  @Test func theShareExtensionUploads() async throws {
    let config = URLSessionConfiguration.ephemeral
    let api = APIClient(baseURL: base, configuration: config)
    try await api.signup(username: "img_\(UUID().uuidString.prefix(8).lowercased())", password: "correct horse")
    let cookies = ShareContext.cookies(for: base, in: try #require(config.httpCookieStorage))
    let client = ShareContext(serverURL: base, cookies: cookies, projects: []).makeClient()
    let image = try await client.uploadImage(
      try #require(PreparedImage(picture(100, 100))), caption: nil, sourceUrl: "https://example.com/post", projectId: nil
    )
    #expect(image.sourceHost == "example.com")
    #expect(try await client.pictureData(at: image.path).prefix(2) == Data([0xFF, 0xD8]))
  }
}

@Suite struct ImageDetailsTests {
  @Test func aNoteIsCutToWhatTheServerCounts() {
    #expect(SavedImage.clippedCaption("  hola \n") == "hola")
    let emoji = SavedImage.clippedCaption(String(repeating: "👩‍👩‍👧", count: 200))
    #expect(emoji.utf16.count <= SavedImage.captionMax)
    #expect(emoji.last == "👩‍👩‍👧", "never half an emoji")
  }

  @Test func aSourceTheServerRefusesIsLeftOut() {
    #expect(SharedURL.imageSource(URL(string: "https://example.com/a")) == "https://example.com/a")
    #expect(SharedURL.imageSource(URL(string: "https://user:pass@example.com/a")) == nil)
    #expect(SharedURL.imageSource(URL(string: "https://example.com/" + String(repeating: "a", count: 5000))) == nil)
    #expect(SharedURL.imageSource(nil) == nil)
  }
}

@Suite struct ImageGalleryTests {
  private func images(_ ids: ImageID...) -> [SavedImage] {
    ids.map { SavedImage(id: $0, contentType: "image/jpeg", bytes: 1, width: 1, height: 1, createdAt: Double($0)) }
  }

  @Test func keepsItsOrderAndPlaceAsPicturesComeAndGo() {
    func show(_ current: ImageID, _ visible: [SavedImage]) -> ([ImageID], ImageID?) {
      let gallery = ImageGallery(images(3, 2, 1), at: current)
      let shown = gallery.images(in: visible)
      return (shown.map(\.id), gallery.index(in: shown).map { shown[$0].id })
    }
    #expect(show(2, images(4, 3, 2, 1)) == ([3, 2, 1], 2))
    #expect(show(2, images(3, 1)) == ([3, 1], 1))
    #expect(show(1, images(3, 2)) == ([3, 2], 2))
    #expect(show(1, []) == ([], nil))
  }
}

@MainActor @Suite struct ImageDraftTests {
  @Test func aPictureThatCantBeReadKeepsTheOneChosenBefore() throws {
    let draft = ImageDraft()
    let good = try #require(PreparedImage(picture(300, 200)))
    draft.show(good, choice: draft.startPreparing())
    draft.show(nil, choice: draft.startPreparing())
    #expect(draft.prepared == good)
    #expect(draft.thumbnail != nil)
    #expect(draft.error != nil)
    #expect(!draft.preparing)
  }

  @Test func onlyTheLastPictureChosenShows() throws {
    let draft = ImageDraft()
    let slow = try #require(PreparedImage(picture(300, 200))), last = try #require(PreparedImage(picture(200, 300)))
    let first = draft.startPreparing(), second = draft.startPreparing()
    draft.show(last, choice: second)
    draft.show(slow, choice: first)
    #expect(draft.prepared == last)
  }

  @Test func takingThePictureOutKeepsTheNote() throws {
    let draft = ImageDraft()
    draft.caption = "Cascada"
    draft.show(PreparedImage(picture(300, 200)), choice: draft.startPreparing())
    let late = draft.startPreparing()
    draft.removeImage()
    draft.show(PreparedImage(picture(300, 200)), choice: late)
    #expect(draft.prepared == nil)
    #expect(draft.thumbnail == nil)
    #expect(draft.caption == "Cascada")
  }
}
