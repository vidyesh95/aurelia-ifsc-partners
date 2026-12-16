import {
  Clapperboard,
  Landmark,
  LayoutDashboard,
  Lightbulb,
  ListChecks,
  Settings,
  Users,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

export const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/finance", label: "Finance", icon: Landmark },
  { href: "/work", label: "Work", icon: ListChecks },
  { href: "/team", label: "Team", icon: Users },
  { href: "/content", label: "Content", icon: Clapperboard },
  { href: "/insights", label: "Insights", icon: Lightbulb },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function isActive(pathname: string, href: string): boolean {
  // Contributions is a view of the team, so Team stays highlighted there.
  if (href === "/team" && (pathname === "/contributions" || pathname.startsWith("/contributions/")))
    return true;
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}
