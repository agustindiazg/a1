import SwiftUI

#if canImport(AppKit)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

enum AppTheme: String, CaseIterable, Identifiable {
  case system, light, dark

  var id: String { rawValue }

  var label: String {
    switch self {
    case .system: "Sistema"
    case .light: "Claro"
    case .dark: "Oscuro"
    }
  }

  var colorScheme: ColorScheme? {
    switch self {
    case .system: nil
    case .light: .light
    case .dark: .dark
    }
  }
}

enum AppDensity: String, CaseIterable, Identifiable {
  case comfortable, compact

  var id: String { rawValue }

  var label: String {
    switch self {
    case .comfortable: "Cómoda"
    case .compact: "Compacta"
    }
  }
}

/// Center-crops an image to a 256×256 square JPEG under 256 KB (matching server AVATAR_SIZE / AVATAR_MAX_BYTES).
enum AvatarImage {
  static let maxSize: CGFloat = 256
  static let maxBytes = 256 * 1024

  static func prepareJPEG(from raw: Data) -> Data? {
    #if canImport(UIKit)
    guard let image = UIImage(data: raw) else { return nil }
    let side = min(image.size.width, image.size.height)
    guard side > 0 else { return nil }
    let target = CGSize(width: maxSize, height: maxSize)
    let scale = maxSize / side
    let drawSize = CGSize(width: image.size.width * scale, height: image.size.height * scale)
    let origin = CGPoint(x: (maxSize - drawSize.width) / 2, y: (maxSize - drawSize.height) / 2)

    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    let rendered = UIGraphicsImageRenderer(size: target, format: format).image { _ in
      image.draw(in: CGRect(origin: origin, size: drawSize))
    }
    for q in [0.85, 0.72, 0.58, 0.45] {
      if let data = rendered.jpegData(compressionQuality: q), data.count <= maxBytes {
        return data
      }
    }
    return rendered.jpegData(compressionQuality: 0.35)
    #elseif canImport(AppKit)
    guard let image = NSImage(data: raw), image.size.width > 0, image.size.height > 0 else { return nil }
    let side = min(image.size.width, image.size.height)
    let scale = maxSize / side
    let drawSize = CGSize(width: image.size.width * scale, height: image.size.height * scale)
    let origin = CGPoint(x: (maxSize - drawSize.width) / 2, y: (maxSize - drawSize.height) / 2)

    guard let rep = NSBitmapImageRep(
      bitmapDataPlanes: nil,
      pixelsWide: Int(maxSize),
      pixelsHigh: Int(maxSize),
      bitsPerSample: 8,
      samplesPerPixel: 4,
      hasAlpha: true,
      isPlanar: false,
      colorSpaceName: .deviceRGB,
      bytesPerRow: 0,
      bitsPerPixel: 0
    ) else { return nil }

    NSGraphicsContext.saveGraphicsState()
    if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
      NSGraphicsContext.current = ctx
      ctx.imageInterpolation = .high
      image.draw(in: NSRect(origin: origin, size: drawSize), from: .zero, operation: .copy, fraction: 1)
    }
    NSGraphicsContext.restoreGraphicsState()

    for q in [0.85, 0.72, 0.58, 0.45] {
      if let data = rep.representation(using: .jpeg, properties: [.compressionFactor: q]), data.count <= maxBytes {
        return data
      }
    }
    return rep.representation(using: .jpeg, properties: [.compressionFactor: 0.35])
    #else
    return nil
    #endif
  }
}

/// Platform-specific glue (clipboard, semantic colors, toolbar/project styles) so the views stay shared
/// between iOS, iPadOS and macOS with minimal `#if` branching.
enum Pasteboard {
  static func copy(_ string: String) {
    #if canImport(AppKit)
    let pb = NSPasteboard.general
    pb.clearContents()
    pb.setString(string, forType: .string)
    #elseif canImport(UIKit)
    UIPasteboard.general.string = string
    #endif
  }

  static func copy(_ url: URL) {
    #if canImport(AppKit)
    let pb = NSPasteboard.general
    pb.clearContents()
    pb.writeObjects([url as NSURL])
    #elseif canImport(UIKit)
    UIPasteboard.general.url = url
    #endif
  }
}

extension Color {
  /// The app's accent (orange; the dev build has its own shade). `Color.accentColor` with an opacity
  /// can resolve to the system blue inside toolbars, so tinted glass uses this instead.
  static var a1Tint: Color { A1App.isDevEnvironment ? Color("AccentColorDev") : Color("AccentColor") }

  static var a1TertiaryFill: Color {
    #if canImport(AppKit)
    Color.primary.opacity(0.08)
    #else
    Color(.tertiarySystemFill)
    #endif
  }

  static var a1GroupedBackground: Color {
    #if canImport(AppKit)
    Color(nsColor: .textBackgroundColor)
    #else
    Color(.systemGroupedBackground)
    #endif
  }

  static var a1CardBackground: Color {
    #if canImport(AppKit)
    Color(nsColor: .controlBackgroundColor)
    #else
    Color(.secondarySystemGroupedBackground)
    #endif
  }

  static var a1SurfaceBackground: Color {
    #if canImport(AppKit)
    Color(nsColor: .textBackgroundColor)
    #else
    Color(.systemBackground)
    #endif
  }

  static var a1DetailHeaderBackground: Color {
    #if canImport(AppKit)
    Color(nsColor: .windowBackgroundColor)
    #else
    Color(.secondarySystemBackground)
    #endif
  }

  static var a1RowSelectedBackground: Color {
    #if canImport(AppKit)
    Color.primary.opacity(0.075)
    #else
    Color.primary.opacity(0.07)
    #endif
  }

  /// Subtle golden-yellow accent stripe shown at the top edge in development builds.
  static var a1DevTopStripe: LinearGradient {
    LinearGradient(
      colors: [Color(red: 0.918, green: 0.702, blue: 0.031), Color(red: 0.961, green: 0.620, blue: 0.043)],
      startPoint: .leading,
      endPoint: .trailing
    )
  }
}

/// Placeholder for a labeled form field: the Mac shows the label beside the field, so the placeholder can be a
/// hint; iPhone and iPad show no label, so there it stays the field's name.
func a1Prompt(_ ios: String, mac: String) -> Text {
  #if os(macOS)
  Text(mac)
  #else
  Text(ios)
  #endif
}

extension ToolbarItemPlacement {
  static var a1Leading: ToolbarItemPlacement {
    #if os(macOS)
    .navigation
    #else
    .topBarLeading
    #endif
  }

  static var a1Trailing: ToolbarItemPlacement {
    #if os(macOS)
    .primaryAction
    #else
    .topBarTrailing
    #endif
  }
}

extension View {
  @ViewBuilder func inlineNavigationTitle() -> some View {
    #if os(iOS)
    navigationBarTitleDisplayMode(.inline)
    #else
    self
    #endif
  }

  @ViewBuilder func noAutocapitalization() -> some View {
    #if os(iOS)
    textInputAutocapitalization(.never)
    #else
    self
    #endif
  }

  @ViewBuilder func a1ListStyle() -> some View {
    #if os(macOS)
    listStyle(.inset)
    #else
    listStyle(.insetGrouped)
    #endif
  }

  @ViewBuilder func a1FormStyle() -> some View {
    #if os(macOS)
    formStyle(.grouped)
    #else
    self
    #endif
  }

  @ViewBuilder func a1SheetFrame(minWidth: CGFloat = 440, minHeight: CGFloat = 340) -> some View {
    #if os(macOS)
    formStyle(.grouped)
      .frame(minWidth: minWidth, idealWidth: minWidth + 40, minHeight: minHeight)
    #else
    self
    #endif
  }

  @ViewBuilder func a1Searchable(text: Binding<String>, prompt: String) -> some View {
    #if os(macOS)
    searchable(text: text, placement: .toolbar, prompt: prompt)
    #else
    searchable(text: text, placement: .navigationBarDrawer(displayMode: .always), prompt: prompt)
    #endif
  }

  /// For a form field whose title is really its placeholder (pass the same text as `prompt:`). A macOS grouped
  /// Form otherwise shows the title as a label on the left and right-aligns what you type in a sliver beside it.
  @ViewBuilder func a1PlaceholderField() -> some View {
    #if os(macOS)
    labelsHidden()
    #else
    self
    #endif
  }

  @ViewBuilder func a1PlainListButtons() -> some View {
    #if os(macOS)
    buttonStyle(.plain)
    #else
    self
    #endif
  }
}
