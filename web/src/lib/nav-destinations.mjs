// Keep the sidebar, navigation actions and system prompt on the same list.
// Resolve icons only in the UI so the prompt and dispatcher do not need React.
const destinations = /** @type {const} */ ([
  { href: "/", label: "Today", icon: "LayoutDashboard" },
  { href: "/explore", label: "Explore", icon: "Compass", chip: "New" },
  { href: "/scheduled-scans", label: "Scheduled scans", icon: "CalendarClock" },
  { href: "/pipeline", label: "Pipeline", icon: "ListChecks" },
  { href: "/followups", label: "Follow-ups", icon: "Send" },
  { href: "/portals", label: "Portals", icon: "Radar" },
  { href: "/analytics", label: "Analytics", icon: "BarChart3" },
  { href: "/cv", label: "CV", icon: "FileText" },
  { href: "/workspace", label: "New application", icon: "FileText", chip: "Easy" },
  { href: "/documents", label: "Documents", icon: "Files" },
  { href: "/output", label: "Preparation", icon: "FolderOpen" },
  { href: "/config", label: "Config", icon: "Settings" },
]);

export function visibleDestinations(followupsEnabled = true) {
  return followupsEnabled ? destinations : destinations.filter((item) => item.href !== "/followups");
}
