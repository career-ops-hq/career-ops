import { LayoutDashboard, Compass, ListChecks, Send, Radar, BarChart3, FileText, Files, Settings, CalendarClock, FolderOpen, Inbox, MessageSquareReply } from "lucide-react";
import type { ComponentType, SVGProps } from "react";
import { visibleDestinations } from "./nav-destinations.mjs";

const icons = { LayoutDashboard, Compass, ListChecks, Send, Radar, BarChart3, FileText, Files, Settings, CalendarClock, FolderOpen, Inbox, MessageSquareReply };

export type NavItem = {
  href: string;
  label: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  chip?: string;
};

export function visibleNavItems(followupsEnabled: boolean): NavItem[] {
  return visibleDestinations(followupsEnabled).map((item) => ({ ...item, icon: icons[item.icon] }));
}

export const NAV_ITEMS = visibleNavItems(true);

export function isActivePath(href: string, pathname: string): boolean {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}
