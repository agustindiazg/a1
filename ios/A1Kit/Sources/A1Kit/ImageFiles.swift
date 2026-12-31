import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A picture ready to upload: scaled down, upright, JPEG, without the original's metadata (location included).
public struct PreparedImage: Sendable, Equatable {
  public let data: Data
  public let width: Int
  public let height: Int
  /// For grids. Nil for a picture that's already small.
  public let thumbnail: Data?
  public var contentType: String { "image/jpeg" }

  /// Long side of an ordinary picture, in pixels.
  static let maxSide = 2000.0
  /// Tries lower qualities until it fits.
  static let targetBytes = 1024 * 1024
  /// Long side of an ordinary thumbnail (web: THUMBNAIL_SIDE), and what the server takes.
  static let thumbnailSide = 800.0
  static let thumbnailMaxBytes = 512 * 1024

  public init?(contentsOf url: URL) {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, Self.noCache) else { return nil }
    self.init(source)
  }

  public init?(_ data: Data) {
    guard let source = CGImageSourceCreateWithData(data as CFData, Self.noCache) else { return nil }
    self.init(source)
  }

  private static var noCache: CFDictionary { [kCGImageSourceShouldCache: false] as CFDictionary }

  private init?(_ source: CGImageSource) {
    guard let scaled = ImageDecoder.scaled(source, maxPixel: Self.longSide(of: source, side: Self.maxSide)), let image = Self.opaque(scaled) else { return nil }
    var best: Data?
    for quality in [0.85, 0.7, 0.55, 0.4] {
      guard let data = Self.jpeg(image, quality: quality) else { return nil }
      best = data
      if data.count <= Self.targetBytes { break }
    }
    guard let best else { return nil }
    data = best
    width = image.width
    height = image.height
    thumbnail = Self.thumbnail(of: best, smallerThan: max(image.width, image.height))
  }

  private static func thumbnail(of data: Data, smallerThan whole: Int) -> Data? {
    guard let source = CGImageSourceCreateWithData(data as CFData, noCache) else { return nil }
    let side = longSide(of: source, side: thumbnailSide)
    guard let small = ImageDecoder.scaled(source, maxPixel: side), max(small.width, small.height) < whole else { return nil }
    for quality in [0.8, 0.6, 0.4] {
      if let jpeg = jpeg(small, quality: quality), jpeg.count <= thumbnailMaxBytes { return jpeg }
    }
    return nil
  }

  /// `side`, or more for a very long picture (a full-page screenshot), whose text would be unreadable at that size.
  private static func longSide(of source: CGImageSource, side: Double) -> Double {
    guard let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let w = info[kCGImagePropertyPixelWidth] as? Double, let h = info[kCGImagePropertyPixelHeight] as? Double,
          w > 0, h > 0 else { return side }
    let ratio = max(w, h) / min(w, h)
    return ratio <= 2.5 ? side : min(side * ratio / 2.5, side * 4)
  }

  /// JPEG has no transparency: a sticker or logo goes on white, not black.
  private static func opaque(_ image: CGImage) -> CGImage? {
    switch image.alphaInfo {
    case .none, .noneSkipFirst, .noneSkipLast: return image
    default: break
    }
    guard let context = CGContext(
      data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ) else { return nil }
    let rect = CGRect(x: 0, y: 0, width: image.width, height: image.height)
    context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
    context.fill(rect)
    context.draw(image, in: rect)
    return context.makeImage()
  }

  private static func jpeg(_ image: CGImage, quality: Double) -> Data? {
    let out = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
    return CGImageDestinationFinalize(destination) ? out as Data : nil
  }
}

public enum ImageDecoder {
  /// Decodes at the size it's shown, without ever holding the full picture (the Share extension has little memory).
  public static func thumbnail(_ data: Data, maxPixel: Double) -> CGImage? {
    CGImageSourceCreateWithData(data as CFData, nil).flatMap { scaled($0, maxPixel: maxPixel) }
  }

  static func scaled(_ source: CGImageSource, maxPixel: Double) -> CGImage? {
    CGImageSourceCreateThumbnailAtIndex(source, 0, [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true, // upright, whatever its EXIF orientation
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixel,
    ] as CFDictionary)
  }
}

/// A picture kept in object storage, reached through the server.
public protocol StoredPicture: Sendable {
  /// Names its file on this device: another picture, another name.
  var fileName: String { get }
  /// Where the server redirects to its bytes.
  var path: String { get }
  /// Every file it may have on this device.
  var fileNames: [String] { get }
}

extension StoredPicture {
  public var fileNames: [String] { [fileName] }
}

extension SavedImage: StoredPicture {
  /// With `createdAt`, so another server's image with the same id isn't taken for this one.
  public var fileName: String { "\(id)-\(Int(createdAt))" }
  public var path: String { "/api/images/\(id)/file" }
  public var fileNames: [String] { [fileName, ImageThumbnail(image: self).fileName] }
}

/// The smaller copy that grids show.
struct ImageThumbnail: StoredPicture {
  let image: SavedImage
  var fileName: String { "\(image.fileName)-thumbnail" }
  var path: String { "/api/images/\(image.id)/thumbnail" }
}

/// The pictures already seen on this device. Their bytes never change, so a file is kept until the
/// picture is gone from your list or you sign out.
public actor ImageFiles {
  private let api: APIClient
  private let folder: URL
  private var loading: [String: Task<Data, Error>] = [:]
  /// Goes up on sign-out: a download that was on its way isn't kept.
  private var generation = 0
  /// Decoded pictures, by name and size; the system empties it when memory runs low. (NSCache is thread-safe.)
  private nonisolated(unsafe) let decoded = NSCache<NSString, CGImage>()

  init(api: APIClient, folder: URL = .cachesDirectory.appending(path: "a1-images", directoryHint: .isDirectory)) {
    self.api = api
    self.folder = folder
    decoded.totalCostLimit = 96 * 1024 * 1024
  }

  public func data(for picture: some StoredPicture) async throws -> Data {
    let name = picture.fileName
    let file = folder.appending(path: name)
    if let saved = try? Data(contentsOf: file) { return saved }
    if let running = loading[name] { return try await running.value }
    let (api, path) = (api, picture.path)
    let task = Task { try await api.pictureData(at: path) }
    let started = generation
    loading[name] = task
    defer { if started == generation { loading[name] = nil } }
    let data = try await task.value
    if started == generation { store(data, at: file) }
    return data
  }

  /// The picture decoded at the size it's shown, off the main thread (and off the actor, so several go at once).
  public nonisolated func thumbnail(for stored: some StoredPicture, maxPixel: Double) async throws -> CGImage {
    let key = "\(stored.fileName)@\(Int(maxPixel))" as NSString
    if let ready = decoded.object(forKey: key) { return ready }
    let data = try await data(for: stored)
    try Task.checkCancellation()
    guard let picture = ImageDecoder.thumbnail(data, maxPixel: maxPixel) else { throw CocoaError(.fileReadCorruptFile) }
    decoded.setObject(picture, forKey: key, cost: picture.bytesPerRow * picture.height)
    return picture
  }

  /// A saved image for a grid, from its thumbnail unless the whole picture is already here.
  public nonisolated func preview(of image: SavedImage, maxPixel: Double) async throws -> CGImage {
    let small = ImageThumbnail(image: image)
    let whole = folder.appending(path: image.fileName).path(percentEncoded: false)
    if image.hasThumbnail == true, !FileManager.default.fileExists(atPath: whole) {
      return try await thumbnail(for: small, maxPixel: maxPixel)
    }
    return try await thumbnail(for: image, maxPixel: maxPixel)
  }

  /// A picture just uploaded from here: no need to download it.
  func add(_ data: Data, for image: SavedImage) {
    store(data, at: folder.appending(path: image.fileName))
  }

  /// Drops the files of pictures you no longer see.
  func keep(_ pictures: [some StoredPicture]) {
    let names = Set(pictures.flatMap(\.fileNames))
    for file in (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
    where !names.contains(file.lastPathComponent) {
      try? FileManager.default.removeItem(at: file)
    }
  }

  func clear() {
    generation += 1
    for task in loading.values { task.cancel() }
    loading = [:]
    decoded.removeAllObjects()
    try? FileManager.default.removeItem(at: folder)
  }

  private func store(_ data: Data, at file: URL) {
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try? data.write(to: file, options: .atomic)
  }
}
