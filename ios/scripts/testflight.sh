#!/bin/sh
# Builds a Release archive (pointed at production) and uploads it to App Store Connect / TestFlight.
# Needs Config/Local.xcconfig filled in and the app created in App Store Connect. Signs in with one of:
#   - Xcode signed in to the developer account (Settings › Accounts), when run locally;
#   - an App Store Connect API key: ASC_KEY_PATH (.p8 file), ASC_KEY_ID and ASC_ISSUER_ID (CI does this).
# Each upload needs a new build number. It defaults to the commit count, so commit before uploading;
# BUILD_NUMBER overrides it. Pass `macos` to archive and upload the macOS build instead of iOS:
#   ios/scripts/testflight.sh [ios|macos]
set -eu
set -o pipefail  # keep xcodebuild failures visible through `| tail`
cd "$(dirname "$0")/.."
[ -n "${CI:-}" ] || export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"

platform="${1:-ios}"
case "$platform" in
  ios)   destination='generic/platform=iOS' ;;
  macos) destination='generic/platform=macOS' ;;
  *)     echo "Usage: $0 [ios|macos]" >&2; exit 2 ;;
esac

# Team, bundle id and production host live in Config/Local.xcconfig (git-ignored; CI writes it from
# secrets), so nothing private is in the repo or printed in public CI logs.
team=$(sed -n 's/^A1_TEAM_ID *= *\([A-Z0-9]*\).*/\1/p' Config/Local.xcconfig 2>/dev/null | head -1)
[ -n "$team" ] || { echo "Fill in Config/Local.xcconfig first (see Local.xcconfig.example)." >&2; exit 1; }

build="${BUILD_NUMBER:-$(git rev-list --count HEAD)}"
out="build/testflight-$platform"
rm -rf "$out" && mkdir -p "$out"

set -- -allowProvisioningUpdates
if [ -n "${ASC_KEY_PATH:-}" ]; then
  set -- "$@" -authenticationKeyPath "$ASC_KEY_PATH" -authenticationKeyID "$ASC_KEY_ID" \
    -authenticationKeyIssuerID "$ASC_ISSUER_ID"
fi

xcodegen --quiet
cat > "$out/ExportOptions.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>signingStyle</key><string>automatic</string>
  <key>teamID</key><string>$team</string>
</dict></plist>
EOF

xcodebuild archive -project A1.xcodeproj -scheme A1 -configuration Release \
  -destination "$destination" -archivePath "$out/A1.xcarchive" \
  "$@" CURRENT_PROJECT_VERSION="$build" | tail -3
xcodebuild -exportArchive -archivePath "$out/A1.xcarchive" -exportPath "$out" \
  -exportOptionsPlist "$out/ExportOptions.plist" "$@" | tail -3

echo "Uploaded $platform build $build. It shows up in TestFlight after Apple finishes processing (usually 5–15 min)."
