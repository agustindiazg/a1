// swift-tools-version: 6.0
import PackageDescription

// Everything the iOS app needs that isn't UI: wire models (mirroring shared/types.ts), the HTTP client,
// the live event stream and the observable store. It also builds on macOS so it can be tested from the
// command line against a real server (see Tests/A1KitTests).
let package = Package(
  name: "A1Kit",
  platforms: [.iOS(.v17), .macOS(.v14)],
  products: [.library(name: "A1Kit", targets: ["A1Kit"])],
  targets: [
    .target(name: "A1Kit"),
    .testTarget(name: "A1KitTests", dependencies: ["A1Kit"]),
  ]
)
