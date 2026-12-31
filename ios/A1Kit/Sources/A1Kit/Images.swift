import Foundation

public typealias ImageID = Int

/// A saved picture (web: SavedImage). Private (`projectId` nil, only its owner sees it) or in a project,
/// where every member sees it. The bytes live in object storage: see `ImageFiles` to load them.
public struct SavedImage: Codable, Hashable, Sendable, Identifiable {
  public var id: ImageID
  public var projectId: ProjectID?
  /// Set only for a private image.
  public var ownerId: UserID?
  public var uploadedBy: UserID?
  public var caption: String?
  /// The page it came from, when known.
  public var sourceUrl: String?
  public var contentType: String
  public var bytes: Int
  public var width: Int
  public var height: Int
  /// Nil from a server from before thumbnails.
  public var hasThumbnail: Bool?
  /// Its place on the Canvas. Nil from a server from before it.
  public var board: BoardPlace?
  public var createdAt: Double

  public static let captionMax = 500

  /// Trimmed, and cut to what the server takes. It counts UTF-16 units, so an emoji is two or more.
  public static func clippedCaption(_ text: String) -> String {
    var caption = text.trimmingCharacters(in: .whitespacesAndNewlines)
    while caption.utf16.count > captionMax { caption.removeLast() }
    return caption
  }

  /// Width over height, kept within what a grid can show.
  public var aspectRatio: Double {
    guard width > 0, height > 0 else { return 1 }
    return min(max(Double(width) / Double(height), 0.4), 2.5)
  }

  public var sourceHost: String? { sourceUrl.flatMap { URL(string: $0)?.host() } }
}

/// Where to send the bytes of a new image: straight to storage, with exactly these headers.
struct ImageUpload: Decodable, Sendable {
  struct Target: Decodable, Sendable {
    var method: String
    var url: String
    var headers: [String: String]
  }

  var image: SavedImage
  var upload: Target
  var thumbnailUpload: Target?
}

/// Fields to change on an image. `nil` leaves a field alone; `.some(nil)` clears it (`projectId`: makes it private).
struct ImagePatch: Encodable, Sendable {
  var projectId: ProjectID??
  var caption: String??

  enum CodingKeys: String, CodingKey { case projectId, caption }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    if let projectId { try c.encode(projectId, forKey: .projectId) }
    if let caption { try c.encode(caption, forKey: .caption) }
  }
}

extension APIClient {
  /// Images you can see: your private ones and those in your projects, newest first.
  public func images() async throws -> [SavedImage] {
    try await send("GET", "/api/images")
  }

  /// Saves a picture: announces it, sends the bytes to storage, then confirms. Nobody sees it until the last
  /// step, so a failure halfway leaves nothing behind and trying again is safe.
  public func uploadImage(
    _ image: PreparedImage, caption: String?, sourceUrl: String?, projectId: ProjectID?
  ) async throws -> SavedImage {
    struct Thumbnail: Encodable { var bytes: Int }
    struct Body: Encodable {
      var contentType: String; var bytes: Int; var width: Int; var height: Int
      var thumbnail: Thumbnail?
      var caption: String?; var sourceUrl: String?; var projectId: ProjectID?
    }
    let started: ImageUpload = try await send("POST", "/api/images", body: Body(
      contentType: image.contentType, bytes: image.data.count, width: image.width, height: image.height,
      thumbnail: image.thumbnail.map { Thumbnail(bytes: $0.count) }, caption: caption, sourceUrl: sourceUrl, projectId: projectId
    ))
    // Without its thumbnail the image is saved all the same, and grids show the whole picture.
    async let thumbnail: Void? = {
      guard let target = started.thumbnailUpload, let data = image.thumbnail else { return }
      try? await Self.put(data, to: target)
    }()
    try await Self.put(image.data, to: started.upload)
    _ = await thumbnail
    return try await completeImage(started.image.id)
  }

  private static func put(_ data: Data, to target: ImageUpload.Target) async throws {
    guard let url = URL(string: target.url) else { throw APIError.invalidResponse }
    var put = URLRequest(url: url)
    put.httpMethod = target.method
    for (name, value) in target.headers { put.setValue(value, forHTTPHeaderField: name) }
    do {
      _ = try await ImageStorage.send(put, body: data)
    } catch APIError.http(412, _) {
      // The bytes are already there, from a request the system repeated by itself.
    }
  }

  /// Repeating it is safe, so a lost answer is asked again instead of uploading a second copy.
  private func completeImage(_ id: ImageID) async throws -> SavedImage {
    var attempt = 0
    while true {
      do {
        return try await send("POST", "/api/images/\(id)/complete")
      } catch {
        attempt += 1
        guard attempt < 3, Self.isWorthRepeating(error) else { throw error }
        try await Task.sleep(for: .seconds(attempt))
      }
    }
  }

  private static func isWorthRepeating(_ error: Error) -> Bool {
    if case APIError.http(502, _) = error { return true }
    return (error as? URLError).map { $0.code != .cancelled } ?? false
  }

  func updateImage(id: ImageID, _ patch: ImagePatch) async throws -> SavedImage {
    try await send("PATCH", "/api/images/\(id)", body: patch)
  }

  func deleteImage(id: ImageID) async throws {
    try await sendIgnoringBody("DELETE", "/api/images/\(id)")
  }

  func restoreImage(id: ImageID) async throws -> SavedImage {
    try await send("POST", "/api/images/\(id)/restore")
  }

  /// The picture itself. The server answers with a signed storage URL, fetched apart so the session cookie
  /// never leaves for the storage host.
  func pictureData(at path: String) async throws -> Data {
    let (data, response) = try await session.data(for: try request("GET", path), delegate: StayOnServer())
    guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
    guard http.statusCode == 302 else {
      try Self.check(http, data: data)
      throw APIError.invalidResponse
    }
    guard let location = http.value(forHTTPHeaderField: "Location"), let url = URL(string: location) else {
      throw APIError.invalidResponse
    }
    return try await ImageStorage.send(URLRequest(url: url), body: nil)
  }
}

/// Hands back the redirect instead of following it.
private final class StayOnServer: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
  ) async -> URLRequest? { nil }
}

/// Requests to the storage host: no cookies and nothing of the session, only the signed URL.
private enum ImageStorage {
  private static let session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCache = nil // `ImageFiles` keeps them
    config.timeoutIntervalForResource = 120 // a form waits for it
    return URLSession(configuration: config)
  }()

  static func send(_ request: URLRequest, body: Data?) async throws -> Data {
    let (data, response) = if let body {
      try await session.upload(for: request, from: body)
    } else {
      try await session.data(for: request)
    }
    guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
    guard (200..<300).contains(http.statusCode) else {
      throw APIError.http(status: http.statusCode == 412 ? 412 : 502, message: "Image storage answered \(http.statusCode)")
    }
    return data
  }
}

/// Why an image couldn't be saved, for the person.
public func imageErrorMessage(_ error: Error) -> String {
  switch error {
  case APIError.unauthorized: "Tu sesión venció. Abrí A1 e iniciá sesión de nuevo."
  case APIError.http(403, _), APIError.http(404, _): "Ya no tenés acceso a ese proyecto. Elegí otro."
  case APIError.http(413, _): "No te queda espacio para más imágenes, o esta es muy pesada."
  case APIError.http(415, _): "A1 no puede guardar este tipo de imagen."
  case APIError.http(502, _): "No se pudo subir la imagen. Probá de nuevo."
  case APIError.http(503, _): "Este servidor todavía no guarda imágenes."
  case APIError.http(507, _): "No hay más lugar para imágenes en el servidor."
  case let APIError.http(_, message): message
  case is URLError: "Sin conexión. Probá de nuevo cuando tengas internet."
  default: "No se pudo guardar la imagen. Probá de nuevo."
  }
}
