"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useDispatch, useSelector } from "react-redux";
import {
  LayoutDashboard,
  Package,
  Tags,
  BadgeCheck,
  Warehouse,
  Users,
  FileUp,
  Image as ImageIcon,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  X,
  ShoppingBag,
  Bell,
  Sun,
  Moon,
  Loader2,
  ReceiptText,
  Truck,
} from "lucide-react";

import { logout } from "@/redux/slices/authSlice";
import { PageContainer } from "@/components/layout/PageContainer";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useOrders } from "@/hooks/admin/useOrders";
import { useOrderResource } from "@/hooks/shared/useOrderResource";
import api from "@/services/admin/axios";

import { useTheme } from "next-themes";
import { ThemeProvider } from "@/components/theme-provider";

const NAV_ITEMS = [
  {
    href: "/admin/dashboard",
    label: "Dashboard",
    icon: LayoutDashboard,
    allow: ["super_admin", "admin", "staff"],
  },
  {
    href: "/admin/products",
    label: "Products",
    icon: Package,
    allow: ["super_admin", "admin", "staff"],
  },
  {
    href: "/admin/categories",
    label: "Categories",
    icon: Tags,
    allow: ["super_admin", "admin", "staff"],
  },
  {
    href: "/admin/brands",
    label: "Brands",
    icon: BadgeCheck,
    allow: ["super_admin", "admin", "staff"],
  },
  {
    href: "/admin/banners",
    label: "Banners",
    icon: ImageIcon,
    allow: ["super_admin", "admin", "staff"],
  },
  {
    href: "/admin/inventory",
    label: "Inventory",
    icon: Warehouse,
    allow: ["super_admin", "admin", "staff"],
  },
  { href: "/admin/csv-import", label: "CSV Import", icon: FileUp, allow: ["super_admin", "admin"] },
  { href: "/admin/users", label: "Users", icon: Users, allow: ["super_admin"] },
  {
    href: "/admin/orders",
    label: "Orders",
    icon: ShoppingBag,
    allow: ["super_admin", "admin", "staff"],
  },
  {
    href: "/admin/notifications",
    label: "Notifications",
    icon: Bell,
    allow: ["super_admin", "admin", "staff"],
  },
  {
    href: "/admin/delivery-exceptions",
    label: "Delivery exceptions",
    icon: Truck,
    allow: ["super_admin", "admin"],
  },
  {
    href: "/admin/remittances",
    label: "COD remittances",
    icon: ReceiptText,
    allow: ["super_admin", "admin"],
  },
  {
    href: "/admin/returns",
    label: "Returns & exchanges",
    icon: Package,
    allow: ["super_admin", "admin"],
  },
];

const COLLAPSE_KEY = "admin-sidebar-collapsed";

export default function AdminLayout({ children }) {
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="dark"
      storageKey="admin-isolated-theme"
      enableSystem={false}
    >
      <AdminLayoutContent>{children}</AdminLayoutContent>
    </ThemeProvider>
  );
}

function AdminLayoutContent({ children }) {
  const pathname = usePathname();
  const router = useRouter();
  const loggingOutRef = useRef(false);
  const { user, status, authReady } = useSelector((state) => state.auth);

  // Strict Auth Protection: Redirect to login if unauthenticated or missing user when auth is ready
  useEffect(() => {
    if (authReady && (status === "unauthenticated" || !user)) {
      // Deliberate logout goes straight to /admin/login without ?from= so the next sign-in lands on dashboard.
      const target = loggingOutRef.current
        ? "/admin/login"
        : pathname && pathname !== "/admin/dashboard"
          ? `/admin/login?from=${encodeURIComponent(pathname)}`
          : "/admin/login";
      router.replace(target);
    }
  }, [authReady, status, user, pathname, router]);

  // Ensure dark class is removed from html element when navigating out of admin layout
  useEffect(() => {
    return () => {
      document.documentElement.classList.remove("dark");
    };
  }, []);

  // 1. Session verification loading state
  if (!authReady || status === "loading" || status === "idle") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-foreground">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="size-8 animate-spin text-primary" />
          <p className="text-sm font-medium text-muted-foreground">Verifying admin session...</p>
        </div>
      </div>
    );
  }

  // 2. Unauthenticated / missing user state: Show redirecting indicator while routing to /admin/login
  if (status === "unauthenticated" || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background text-foreground">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="size-8 animate-spin text-primary" />
          <p className="text-sm font-medium text-muted-foreground">Redirecting to login...</p>
        </div>
      </div>
    );
  }

  return (
    <AdminAuthenticatedShell user={user} loggingOutRef={loggingOutRef}>
      {children}
    </AdminAuthenticatedShell>
  );
}

function AdminAuthenticatedShell({ user, loggingOutRef, children }) {
  const pathname = usePathname();
  const dispatch = useDispatch();
  const router = useRouter();
  const { theme, setTheme } = useTheme();
  const { stats: orderStats } = useOrders(true);
  const canManageShipping = ["admin", "super_admin"].includes(user?.role);
  const loadAlerts = useCallback(
    async () => (await api.get("/shipping/operations/alerts")).data.data,
    []
  );
  const { data: shippingAlerts, reload: reloadShippingAlerts } = useOrderResource(
    canManageShipping && "shipping-alerts:" + user._id,
    loadAlerts
  );

  useEffect(() => {
    if (!canManageShipping) return;
    const timer = setInterval(() => {
      if (!document.hidden) reloadShippingAlerts();
    }, 60_000);
    return () => clearInterval(timer);
  }, [canManageShipping, reloadShippingAlerts]);

  const [mounted, setMounted] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [prevPathname, setPrevPathname] = useState(pathname);

  // Close mobile drawer when route changes
  if (prevPathname !== pathname) {
    setPrevPathname(pathname);
    setMobileOpen(false);
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      setMounted(true);
      if (localStorage.getItem(COLLAPSE_KEY) === "true") {
        setCollapsed(true);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  const toggleTheme = () => {
    setTheme(theme === "dark" ? "light" : "dark");
  };

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      localStorage.setItem(COLLAPSE_KEY, String(!prev));
      return !prev;
    });
  };

  const handleLogout = async () => {
    // Mark deliberate logout before clearing state so the auth guard omits ?from=.
    loggingOutRef.current = true;
    await dispatch(logout());
    router.replace("/admin/login");
  };

  const effectiveCollapsed = collapsed && !mobileOpen;

  const visibleNavItems = NAV_ITEMS.filter((item) => user?.role && item.allow.includes(user.role));

  return (
    <TooltipProvider delay={200}>
      <div className="min-h-screen bg-background text-foreground transition-colors duration-200">
        <div className="flex h-screen overflow-hidden">
          {/* Mobile Overlay */}
          {mobileOpen && (
            <div
              className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm sm:hidden"
              onClick={() => setMobileOpen(false)}
            />
          )}

          {/* Sidebar Drawer */}
          <aside
            id="admin-navigation"
            className={cn(
              "flex flex-col border-r bg-card transition-all duration-200 ease-in-out",
              "fixed inset-y-0 left-0 z-50",
              effectiveCollapsed ? "w-16" : "w-64",
              mobileOpen
                ? "translate-x-0 w-64"
                : "invisible -translate-x-full sm:visible sm:translate-x-0"
            )}
          >
            {/* Header */}
            <div
              className={cn(
                "flex items-center border-b p-3",
                effectiveCollapsed && !mobileOpen ? "justify-center" : "justify-between"
              )}
            >
              {(!effectiveCollapsed || mobileOpen) && (
                <div className="flex items-center gap-2">
                  <span className="truncate text-base font-bold tracking-tight text-primary">
                    Fibio Admin
                  </span>
                </div>
              )}

              <div className="flex items-center gap-1">
                {mounted && (!effectiveCollapsed || mobileOpen) && (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={toggleTheme}
                    aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
                    className="size-8"
                  >
                    {theme === "dark" ? (
                      <Sun className="size-4 text-amber-400" />
                    ) : (
                      <Moon className="size-4 text-slate-700" />
                    )}
                  </Button>
                )}

                <Button
                  variant="ghost"
                  size="icon"
                  className="hidden sm:inline-flex size-8"
                  onClick={toggleCollapsed}
                  title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                >
                  {collapsed ? (
                    <PanelLeftOpen className="size-4" />
                  ) : (
                    <PanelLeftClose className="size-4" />
                  )}
                </Button>

                <Button
                  variant="ghost"
                  size="icon"
                  className="sm:hidden size-8"
                  onClick={() => setMobileOpen(false)}
                >
                  <X className="size-4" />
                </Button>
              </div>
            </div>

            {/* Vertical Stack Navigation Menu */}
            <nav className="flex-1 flex flex-col gap-1.5 p-3 overflow-y-auto w-full">
              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
                const alerts =
                  item.href === "/admin/delivery-exceptions"
                    ? shippingAlerts?.deliveryExceptions
                    : item.href === "/admin/remittances"
                      ? shippingAlerts?.remittances
                      : 0;

                const navLink = (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileOpen(false)}
                    className={cn(
                      "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-all w-full",
                      active
                        ? "bg-primary text-primary-foreground shadow-sm"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                      effectiveCollapsed && !mobileOpen && "justify-center px-0"
                    )}
                  >
                    <Icon className="size-4 shrink-0" />
                    {(!effectiveCollapsed || mobileOpen) && (
                      <span className="truncate">{item.label}</span>
                    )}
                    {item.href === "/admin/orders" &&
                      orderStats.newCount > 0 &&
                      (!effectiveCollapsed || mobileOpen) && (
                        <span className="ml-auto rounded-full bg-emerald-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          {orderStats.newCount}
                        </span>
                      )}
                    {alerts > 0 && (!effectiveCollapsed || mobileOpen) && (
                      <span
                        className="ml-auto rounded-md bg-background px-1.5 py-0.5 text-xs text-foreground"
                        aria-label={alerts + " shipping items need review"}
                      >
                        {alerts}
                      </span>
                    )}
                  </Link>
                );

                if (effectiveCollapsed && !mobileOpen) {
                  return (
                    <Tooltip key={item.href}>
                      <TooltipTrigger asChild>{navLink}</TooltipTrigger>
                      <TooltipContent side="right">{item.label}</TooltipContent>
                    </Tooltip>
                  );
                }

                return navLink;
              })}
            </nav>

            {/* Footer Profile / Logout */}
            <div className="border-t p-3">
              {!effectiveCollapsed || mobileOpen ? (
                <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/60 p-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold">
                      {user?.name || "Admin Account"}
                    </p>
                    <p className="truncate text-[10px] uppercase tracking-wider text-muted-foreground">
                      {user?.role || "Staff"}
                    </p>
                  </div>

                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={handleLogout}
                    title="Logout"
                    className="size-8"
                  >
                    <LogOut className="size-4 text-destructive" />
                  </Button>
                </div>
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button variant="ghost" size="icon" onClick={handleLogout} className="w-full">
                      <LogOut className="size-4 text-destructive" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="right">{user?.name} — Logout</TooltipContent>
                </Tooltip>
              )}
            </div>
          </aside>

          {/* Main Content Area */}
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col transition-all duration-200",
              effectiveCollapsed ? "sm:ml-16" : "sm:ml-64"
            )}
          >
            {/* Top Bar for Mobile */}
            <header className="flex items-center justify-between border-b px-4 py-3 sm:hidden bg-card">
              <div className="flex items-center gap-3">
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => setMobileOpen(true)}
                  aria-label="Open admin navigation"
                  aria-controls="admin-navigation"
                  aria-expanded={mobileOpen}
                  className="size-9"
                >
                  <Menu className="size-5" />
                </Button>
                <span className="text-base font-bold tracking-tight text-primary">Fibio Admin</span>
              </div>

              {mounted && (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={toggleTheme}
                  className="size-9"
                  aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
                >
                  {theme === "dark" ? (
                    <Sun className="size-5 text-amber-400" />
                  ) : (
                    <Moon className="size-5 text-slate-700" />
                  )}
                </Button>
              )}
            </header>

            <main className="flex-1 overflow-y-auto">
              <PageContainer className="py-4 sm:py-6">{children}</PageContainer>
            </main>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
