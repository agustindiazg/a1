import { useEffect, useState } from "react";
import {
  Calendar,
  CalendarDay,
  CalendarGrid,
  CalendarHeading,
  CalendarNext,
  CalendarPrevious,
  CalendarWeekday,
  CalendarWeekdays,
  CalendarWeeks,
} from "@ui-sdk/react/calendar";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { todayIso } from "@/lib/dates";
import { useLocale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const stepButton =
  "inline-flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-disabled:pointer-events-none data-disabled:opacity-40 [&_svg]:size-4";

/**
 * Inline month calendar for picking a due date (replaces the browser's native date popup).
 * Follows `value`'s month when it changes from outside, e.g. a "Next week" quick pick.
 */
export function DueCalendar({ value, onChange }: { value: string | null; onChange: (date: string | null) => void }) {
  const locale = useLocale();
  const [month, setMonth] = useState(() => (value ?? todayIso()).slice(0, 7));

  useEffect(() => {
    if (value) setMonth(value.slice(0, 7));
  }, [value]);

  return (
    <Calendar
      value={value}
      onValueChange={(next) => onChange(typeof next === "string" ? next : null)}
      month={month}
      onMonthChange={setMonth}
      locale={locale === "es" ? "es-AR" : "en-US"}
      weekStartsOn={1}
      weekdayFormat="narrow"
      // Flush in the dialog: the kit's default card chrome (border, padding, background) is dropped.
      className="grid w-full border-0 bg-transparent p-0"
    >
      <div className="flex items-center justify-between pb-1 pl-1">
        <CalendarHeading className="text-sm font-semibold capitalize" />
        <div className="flex items-center">
          <CalendarPrevious aria-label={locale === "es" ? "Mes anterior" : "Previous month"} className={stepButton}>
            <ChevronLeftIcon aria-hidden="true" />
          </CalendarPrevious>
          <CalendarNext aria-label={locale === "es" ? "Mes siguiente" : "Next month"} className={stepButton}>
            <ChevronRightIcon aria-hidden="true" />
          </CalendarNext>
        </div>
      </div>
      <CalendarGrid className="w-full border-collapse">
        <CalendarWeekdays>
          {(index) => (
            <CalendarWeekday
              index={index}
              className="h-7 text-center text-[11px] font-medium text-muted-foreground uppercase"
            />
          )}
        </CalendarWeekdays>
        <CalendarWeeks>
          {(cell) => (
            // Reset the kit's cell look (primary-filled square, underlined today); the inner circle is the day.
            <CalendarDay
              value={cell.date}
              className="group h-10 w-auto bg-transparent p-0 text-center no-underline outline-none hover:bg-transparent data-selected:bg-transparent data-selected:text-inherit md:h-9"
            >
              {(state) => (
                <span
                  className={cn(
                    "mx-auto flex size-9 cursor-pointer items-center justify-center rounded-full text-sm tabular-nums transition-colors group-focus-visible:ring-2 group-focus-visible:ring-ring md:size-8 md:text-[13px]",
                    state.selected
                      ? "bg-[var(--app-tint)] font-semibold text-[var(--app-tint-foreground)]"
                      : cn(
                          "group-hover:bg-muted",
                          state.today && "font-semibold text-[var(--app-tint)]",
                          state.outside && !state.today && "text-muted-foreground/45",
                        ),
                  )}
                >
                  {state.label}
                </span>
              )}
            </CalendarDay>
          )}
        </CalendarWeeks>
      </CalendarGrid>
    </Calendar>
  );
}
