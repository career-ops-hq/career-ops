"use client";

const DAYS = [
  { day: 1, short: "Mon", name: "Monday" },
  { day: 2, short: "Tue", name: "Tuesday" },
  { day: 3, short: "Wed", name: "Wednesday" },
  { day: 4, short: "Thu", name: "Thursday" },
  { day: 5, short: "Fri", name: "Friday" },
  { day: 6, short: "Sat", name: "Saturday" },
  { day: 0, short: "Sun", name: "Sunday" },
];

/** Days a schedule may run. No day selected means every day. */
export function WeekdayPicker({ value, onChange }: { value: number[]; onChange: (days: number[]) => void }) {
  const selected = new Set(value);
  const toggle = (day: number) => {
    const next = new Set(selected);
    if (next.has(day)) next.delete(day);
    else next.add(day);
    onChange([...next].sort((a, b) => a - b));
  };
  return (
    <div>
      <span className="mb-1 block text-[13px] font-medium text-foreground">Run on</span>
      <div role="group" aria-label="Days to run" className="flex flex-wrap gap-1.5">
        {DAYS.map(({ day, short, name }) => (
          <button
            key={day}
            type="button"
            aria-pressed={selected.has(day)}
            aria-label={name}
            onClick={() => toggle(day)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              selected.has(day)
                ? "border-brand bg-brand text-brand-foreground"
                : "border-border bg-surface-hover/60 text-muted hover:text-foreground"
            }`}
          >
            {short}
          </button>
        ))}
      </div>
      <p className="mt-1 text-[11px] text-faint">{value.length ? "Runs only on the selected days." : "Runs every day."}</p>
    </div>
  );
}
