import SwiftUI

#if canImport(AppKit)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

/// Platform-specific glue (clipboard, semantic colors, toolbar/list styles) so the views stay shared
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

  @ViewBuilder func a1PlainListButtons() -> some View {
    #if os(macOS)
    buttonStyle(.plain)
    #else
    self
    #endif
  }
}
