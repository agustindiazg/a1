import Foundation

/// Due dates are calendar days ("YYYY-MM-DD") in the user's local time zone, like the web app.
public enum DueDates {
  static func formatter() -> DateFormatter {
    let f = DateFormatter()
    f.calendar = Calendar(identifier: .gregorian)
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = .current
    f.dateFormat = "yyyy-MM-dd"
    return f
  }

  public static func iso(_ date: Date) -> String { formatter().string(from: date) }
  public static func date(_ iso: String) -> Date? { formatter().date(from: iso) }
  public static func today(now: Date = .now) -> String { iso(now) }
  public static func addingDays(_ days: Int, now: Date = .now) -> String {
    iso(Calendar.current.date(byAdding: .day, value: days, to: now) ?? now)
  }

  public static func isOverdue(_ iso: String?, now: Date = .now) -> Bool { iso.map { $0 < today(now: now) } ?? false }
  public static func isToday(_ iso: String?, now: Date = .now) -> Bool { iso == today(now: now) }
  /// ISO strings sort like dates, so string comparison is enough.
  public static func isDueByToday(_ iso: String?, now: Date = .now) -> Bool { iso.map { $0 <= today(now: now) } ?? false }
}
