import Foundation
import Security

/// What the app leaves for its Share extension ("Guardar en A1" in the share sheet): the session cookie,
/// so the extension saves as you without signing in again, and your projects, so it can offer them
/// without loading anything. Kept in a keychain group both share; cleared when you sign out.
public struct ShareContext: Codable, Sendable, Equatable {
  public struct Cookie: Codable, Sendable, Equatable {
    public var name: String
    public var value: String
    public var domain: String
    public var path: String
    public var secure: Bool
    public var expires: Date?
  }

  public struct Project: Codable, Sendable, Equatable, Identifiable, Hashable {
    public var id: ProjectID
    public var name: String
    public var icon: String?

    public init(id: ProjectID, name: String, icon: String?) {
      self.id = id
      self.name = name
      self.icon = icon
    }
  }

  public var serverURL: URL
  public var cookies: [Cookie]
  /// Not archived, in your order.
  public var projects: [Project]

  public init(serverURL: URL, cookies: [Cookie], projects: [Project]) {
    self.serverURL = serverURL
    self.cookies = cookies
    self.projects = projects
  }

  /// The session cookies URLSession keeps for `serverURL` (HttpOnly included).
  public static func cookies(for serverURL: URL, in storage: HTTPCookieStorage = .shared) -> [Cookie] {
    (storage.cookies(for: serverURL) ?? []).map {
      Cookie(name: $0.name, value: $0.value, domain: $0.domain, path: $0.path, secure: $0.isSecure, expires: $0.expiresDate)
    }
  }

  /// A client signed in with these cookies, for the extension: they go out as a Cookie header on every
  /// request (no cookie jar, so nothing the server answers replaces them).
  public func makeClient() -> APIClient {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    let live = cookies.filter { ($0.expires ?? .distantFuture) > .now }
    config.httpAdditionalHeaders = ["Cookie": live.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")]
    return APIClient(baseURL: serverURL, configuration: config)
  }
}

/// A link the extension couldn't send (offline, say); the app sends it the next time it opens.
public struct PendingLink: Codable, Sendable, Equatable, Identifiable {
  public var id: UUID
  public var url: String
  public var title: String?
  public var projectId: ProjectID?
  public var createdAt: Date

  public init(url: String, title: String?, projectId: ProjectID?) {
    id = UUID()
    self.url = url
    self.title = title
    self.projectId = projectId
    createdAt = .now
  }
}

/// The keychain items the app and its Share extension share. `accessGroup` is the full
/// keychain-access-group (team prefix included), from Info.plist "A1KeychainGroup"; nil uses the
/// caller's default group (tests, simulator builds without a team).
public struct ShareBridge: Sendable {
  public let accessGroup: String?
  private static let service = "a1.share"

  public init(accessGroup: String?) {
    self.accessGroup = accessGroup.flatMap { $0.isEmpty || $0.hasPrefix("$(") ? nil : $0 }
  }

  /// From Info.plist "A1KeychainGroup" (set from project.yml for the app and the extension).
  public static var main: ShareBridge {
    ShareBridge(accessGroup: Bundle.main.object(forInfoDictionaryKey: "A1KeychainGroup") as? String)
  }

  // MARK: context

  public func loadContext() -> ShareContext? { read("context").flatMap { try? JSONDecoder().decode(ShareContext.self, from: $0) } }

  /// Writes only when it changed (the app calls this whenever projects change).
  public func saveContext(_ context: ShareContext) {
    guard loadContext() != context, let data = try? JSONEncoder().encode(context) else { return }
    write("context", data)
  }

  public func clearContext() { delete("context") }

  // MARK: session

  /// The Session as its widget and control draw it (the Live Activity's state); nil when there's none
  /// running.
  public func loadSession() -> SessionActivityState? {
    read("session").flatMap { try? JSONDecoder().decode(SessionActivityState.self, from: $0) }
  }

  /// Writes only when it changed. Nil (no session, or a finished one) clears it.
  public func saveSession(_ state: SessionActivityState?) {
    guard loadSession() != state else { return }
    if let state, let data = try? JSONEncoder().encode(state) { write("session", data) } else { delete("session") }
  }

  // MARK: pending links

  public func pendingLinks() -> [PendingLink] {
    read("pending").flatMap { try? JSONDecoder().decode([PendingLink].self, from: $0) } ?? []
  }

  public func addPending(_ link: PendingLink) {
    setPending(pendingLinks() + [link])
  }

  public func setPending(_ links: [PendingLink]) {
    if links.isEmpty { delete("pending") } else if let data = try? JSONEncoder().encode(links) { write("pending", data) }
  }

  // MARK: keychain

  private func query(_ account: String) -> [String: Any] {
    var q: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: Self.service,
      kSecAttrAccount as String: account,
      kSecUseDataProtectionKeychain as String: true,
    ]
    if let accessGroup { q[kSecAttrAccessGroup as String] = accessGroup }
    return q
  }

  private func read(_ account: String) -> Data? {
    var q = query(account)
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var out: AnyObject?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
    return out as? Data
  }

  private func write(_ account: String, _ data: Data) {
    let attrs: [String: Any] = [
      kSecValueData as String: data,
      // The extension runs while the phone is in use; never synced to other devices.
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    if SecItemUpdate(query(account) as CFDictionary, attrs as CFDictionary) == errSecItemNotFound {
      SecItemAdd(query(account).merging(attrs) { $1 } as CFDictionary, nil)
    }
  }

  private func delete(_ account: String) {
    SecItemDelete(query(account) as CFDictionary)
  }
}

/// A URL in what another app shared: a URL itself, or the first web link inside shared text
/// ("Mirá esto https://…"). Only http(s).
public enum SharedURL {
  public static func find(in text: String) -> URL? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if let url = URL(string: trimmed), isWeb(url) { return url }
    guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return nil }
    let range = NSRange(trimmed.startIndex..., in: trimmed)
    return detector.matches(in: trimmed, range: range).compactMap(\.url).first(where: isWeb)
  }

  /// The page an image came from, or nil when the server wouldn't take it: the picture matters more.
  public static func imageSource(_ url: URL?) -> String? {
    guard let url, isWeb(url), url.user() == nil, url.password() == nil else { return nil }
    let address = url.absoluteString
    return address.utf16.count <= 4096 ? address : nil
  }

  public static func isWeb(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
    return url.host() != nil
  }
}
