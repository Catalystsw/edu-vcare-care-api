// Schedules vocabulary (CLAUDE.md §5.8). String enum values match the DB CHECK constraints in
// the schedule_exceptions migration verbatim. Append-only.

// Kind of date-specific override. `DayOff` zeroes a day (no times); `CustomHours` replaces that
// day's window (both times required, ordered). Persisted to schedule_exceptions.type.
export enum ExceptionType {
  DayOff = 'day_off',
  CustomHours = 'custom_hours',
}
