import { ChartViewsProvider } from "./providers/ChartViewsProvider";
import { useState, useEffect, useMemo, useRef, type ReactNode } from "react";
import { Moon, Sun } from "lucide-react";
import {
  type SystemSettings, type TokenPair, type User, type VersionInfo, api, isMfaChallenge, subscribeSessionExpired, subscribeTokenRefresh,
} from "./api/client";
import { useGraphData } from "./hooks/useGraphData";
import { useMediaQuery } from "./hooks/useMediaQuery";
import { useTheme } from "./providers/ThemeProvider";
import { EntityColorProvider } from "./providers/EntityColorProvider";
import { storageKeys, readBool, writeBool } from "./utils/storage";
import {
  type AppRoute, appRoutes,
  readStoredTokens, storeTokens, readRouteFromLocation, navigateToRoute, isMethodNotAllowedError,
  routeBodyClass, routeDocumentTitle,
} from "./routes";
import { TopbarNoteCtx } from "./context";
import { LoadingView } from "./views/LoadingView";
import { SetupView } from "./features/auth/SetupView";
import { LoginView } from "./features/auth/LoginView";
import { AuthTextReveal } from "./features/auth/AuthTextReveal";
import { ResetPasswordView } from "./features/auth/ResetPasswordView";
import { SignOutDeviceView } from "./features/auth/SignOutDeviceView";
import { type SsoCallback, consumeSsoCallback, discardSsoProfileNotice } from "./features/auth/ssoCallback";
import { Sidebar, AppTopbar, clearStickySidebarMenus } from "./Sidebar";
import { MobileMoreSheet, MobileSectionTabs, MobileTabBar } from "./MobileNav";
import { DashboardView } from "./views/DashboardView";
import { openPhonePage } from "./features/phone/phoneNavigation";
import { PhoneTopbar } from "./features/phone/PhoneTopbar";
import { WhatsNewModal, shouldShowWhatsNew } from "./components/WhatsNewModal";
import { RuntimeSecurityAlert } from "./components/RuntimeSecurityAlert";
import { NoticeBanners } from "./components/ReleaseNotices";
import { UpdateBanner, availableUpdate } from "./components/UpdateNotice";
import { userHasPermission } from "./utils/permissions";
import { availableAdminTabs, useAdminSectionLabel } from "./features/admin/adminNavigation";
import { StatusPageRoute } from "./features/status-pages/StatusPageRoute";
import { STATUS_SLUG_PATTERN } from "./utils/statusRoute";
import { clearRememberedQueries } from "./hooks/useApiQuery";

function pendingStatusPage(): string | null {
  const next = new URLSearchParams(window.location.search).get("next");
  return next && STATUS_SLUG_PATTERN.test(next) ? next : null;
}

export function App() {
  const statusMatch = STATUS_SLUG_PATTERN.exec(window.location.pathname);
  if (statusMatch) return <StatusPageRoute slug={statusMatch[1]} />;
  return <WorkspaceApp />;
}

function WorkspaceApp() {
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [tokens, setTokens] = useState<TokenPair | null>(() => readStoredTokens());
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Read (and strip) the single sign-on callback params before anything else touches the URL.
  const [ssoCallback, setSsoCallback] = useState<SsoCallback>(() => consumeSsoCallback());
  // A signed-in callback outcome (link, email change or its error) belongs on Profile.
  const [currentRoute, setCurrentRoute] = useState<AppRoute>(() =>
    ssoCallback.notice && !ssoCallback.mfa ? "/profile" : readRouteFromLocation());
  const [appSettings, setAppSettings] = useState<Partial<SystemSettings> | null>(null);
  const [topbarNote, setTopbarNote] = useState<ReactNode>("");
  const idleTimeoutMs = (appSettings?.idle_timeout_minutes ?? 0) * 60 * 1000;
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readBool(storageKeys.sidebarCollapsed));
  const isPhone = useMediaQuery("(max-width: 760px)");
  const [moreOpen, setMoreOpen] = useState(false);
  const { theme, toggleTheme } = useTheme();
  const [versionInfo, setVersionInfo] = useState<VersionInfo | null>(null);
  const [dismissedUpdate, setDismissedUpdate] = useState<string | null>(null);
  const [showWhatsNew, setShowWhatsNew] = useState(false);
  const [resetToken, setResetToken] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("reset_token");
  });
  const [signOutToken, setSignOutToken] = useState<string | null>(() => new URLSearchParams(window.location.search).get("signout_token"));

  useEffect(() => { setMoreOpen(false); }, [currentRoute, isPhone]);

  const accessToken = tokens?.access_token ?? null;
  const canViewSecurity = userHasPermission(user, "security_view");
  const canAccessExports = ["inventory_export", "firewall_export", "report_export"]
    .some((permission) => userHasPermission(user, permission));
  const canAccessAdmin = user ? availableAdminTabs(user).length > 0 : false;
  const [openObservationCount, setOpenObservationCount] = useState(0);

  const screen = useMemo(() => {
    if (resetToken) return "reset-password";
    if (signOutToken) return "sign-out-device";
    if (loading || needsSetup === null) return "loading";
    if (needsSetup) return "setup";
    if (!accessToken || !user) return "login";
    return "dashboard";
  }, [accessToken, loading, needsSetup, user, resetToken, signOutToken]);

  // The callback result is shown once: on the sign-in screen when signed out,
  // otherwise on Profile. Clear it so a later sign-out doesn't show it again.
  useEffect(() => {
    if (screen === "login") discardSsoProfileNotice();
    if (screen === "dashboard" && (ssoCallback.mfa || ssoCallback.notice)) setSsoCallback({ mfa: null, notice: null });
  }, [screen, ssoCallback]);

  const adminSection = useAdminSectionLabel(user);
  const documentTitle = useMemo(() => {
    if (screen === "dashboard") return routeDocumentTitle(currentRoute) + (currentRoute === "/admin" && adminSection ? ` · ${adminSection}` : "");
    if (screen === "reset-password") return "Reset password";
    if (screen === "sign-out-device") return "Sign out device";
    if (screen === "setup") return "Setup";
    if (screen === "login") return "Login";
    return "Loading";
  }, [currentRoute, screen, adminSection]);

  useEffect(() => {
    void api.adminPublicSettings().then((settings) => setAppSettings((prev) => ({ ...prev, ...settings }))).catch(() => {});
  }, []);

  useEffect(() => {
    if (!accessToken) return;
    void api.getVersion(accessToken).then(setVersionInfo).catch(() => {});
  }, [accessToken]);

  useEffect(() => {
    setShowWhatsNew(shouldShowWhatsNew(versionInfo, user));
    // Auto-open decision is made when the version info arrives (or the signed-in
    // user changes) — not on every user-object update, which would re-open the
    // modal after unrelated profile edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versionInfo, user?.id]);

  useEffect(() => {
    if (!accessToken) return;
    void api.appSettings(accessToken).then((settings) => setAppSettings((prev) => ({ ...prev, ...settings }))).catch(() => {});
  }, [accessToken]);

  const refreshObservationCount = useMemo(() => {
    if (!accessToken || !canAccessAdmin) return undefined;
    return () => {
      void api.listDiscoveryObservations(accessToken, { status_filter: "open" })
        .then((obs) => setOpenObservationCount(obs.length))
        .catch(() => {});
    };
  }, [accessToken, canAccessAdmin]);

  useEffect(() => {
    if (!refreshObservationCount) return;
    refreshObservationCount();
    const id = window.setInterval(refreshObservationCount, 5 * 60 * 1000);
    return () => window.clearInterval(id);
  }, [refreshObservationCount]);

  useEffect(() => {
    const syncRoute = () => setCurrentRoute(readRouteFromLocation());
    window.addEventListener("popstate", syncRoute);
    return () => window.removeEventListener("popstate", syncRoute);
  }, []);

  useEffect(() => {
    const bodyClass = routeBodyClass(currentRoute);
    document.body.classList.add(bodyClass);
    return () => {
      document.body.classList.remove(bodyClass);
    };
  }, [currentRoute]);

  useEffect(() => {
    document.title = documentTitle;
  }, [documentTitle]);

  // Adopt tokens rotated inside the API client (proactive refresh or a
  // transparent 401 retry) so subsequent calls use the fresh access token.
  useEffect(() => subscribeTokenRefresh(setTokens), []);

  const bootstrapDoneRef = useRef(false);
  const bootstrappingRef = useRef(false);
  // Set by handleLogout when it leaves a sign-out notice (idle timeout or
  // expired session) so the bootstrap it triggers keeps that message visible.
  const keepAuthNoticeRef = useRef(false);

  const {
    graph, summary, loadInitial, refreshTopology,
    upsertGraphDevice, removeGraphDevices, clearSummary,
  } = useGraphData({
    accessToken,
    active: screen === "dashboard",
    livePingEnabled: appSettings?.live_ping_enabled,
    monitorIntervalSeconds: appSettings?.monitor_interval_seconds,
    onError: setError,
  });

  useEffect(() => {
    // A token rotation for an already-authenticated session must not re-run
    // the bootstrap (it would flash the loading screen and refetch everything).
    if (bootstrapDoneRef.current && tokens?.access_token) {
      return;
    }
    // The session restore below rotates the token, which lands here again; let the run in progress finish.
    if (bootstrappingRef.current) {
      return;
    }
    let cancelled = false;
    async function bootstrap() {
      bootstrappingRef.current = true;
      setLoading(true);
      if (keepAuthNoticeRef.current) {
        keepAuthNoticeRef.current = false;
      } else {
        setError(null);
      }
      let token = tokens?.access_token ?? null;
      try {
        const setup = await api.setupStatus();
        if (cancelled) {
          return;
        }
        setNeedsSetup(setup.needs_setup);

        if (setup.needs_setup) {
          return;
        }

        // If no access token in state, try to restore the session via the
        // HttpOnly refresh-token cookie.
        if (!token) {
          try {
            const refreshed = await api.refresh();
            if (cancelled) return;
            token = refreshed.access_token;
            setTokens(refreshed);
          } catch {
            // No valid cookie — show login.
            return;
          }
        }

        const currentUser = await api.me(token);
        if (cancelled) {
          return;
        }
        const statusNext = pendingStatusPage();
        if (statusNext) {
          window.location.assign(statusNext);
          return;
        }
        setUser(currentUser);
        bootstrapDoneRef.current = true;

        // Awaited so the loading screen covers the initial graph fetch;
        // non-405 failures surface through the shared error banner.
        await loadInitial(token);
        if (cancelled) {
          return;
        }
      } catch (err) {
        if (!cancelled) {
          if (err instanceof Error && isMethodNotAllowedError(err)) {
            setError(null);
          } else {
            setError(err instanceof Error ? err.message : "Unable to load NetMap");
          }
          storeTokens(null);
          setTokens(null);
          setUser(null);
        }
      } finally {
        bootstrappingRef.current = false;
        if (!cancelled) {
          setLoading(false);
        }
      }
    }
    bootstrap();
    return () => {
      if (!bootstrappingRef.current) {
        cancelled = true;
      }
    };
  }, [tokens?.access_token]);

  async function handleSetup(username: string, password: string) {
    setError(null);
    await api.createAdmin(username, password);
    const newTokens = await api.login(username, password);
    if (!isMfaChallenge(newTokens)) {
      storeTokens(newTokens);
      setTokens(newTokens);
    }
    setNeedsSetup(false);
    navigateToRoute("/overview", true);
    setCurrentRoute("/overview");
  }

  function completeLogin(newTokens: TokenPair) {
    const statusNext = pendingStatusPage();
    if (statusNext) {
      window.location.assign(statusNext);
      return;
    }
    storeTokens(newTokens);
    setTokens(newTokens);
    navigateToRoute("/overview", true);
    setCurrentRoute("/overview");
  }

  async function handleLogin(username: string, password: string) {
    setError(null);
    const result = await api.login(username, password);
    if (isMfaChallenge(result)) return result;
    completeLogin(result);
    return null;
  }

  async function handleLogout(reason: "user" | "idle" | "expired" = "user") {
    const token = tokens?.access_token;
    try {
      await api.logout(token);
    } catch {
      // Session cleanup must proceed even when server-side revoke fails.
    }
    bootstrapDoneRef.current = false;
    keepAuthNoticeRef.current = reason !== "user";
    clearRememberedQueries();
    clearStickySidebarMenus();
    storeTokens(null);
    setTokens(null);
    setUser(null);
    clearSummary();
    window.history.replaceState(null, "", "/");
    setCurrentRoute("/overview");
    if (reason === "idle") {
      const idleMinutes = Math.round(idleTimeoutMs / 60_000);
      setError(`Session timed out after ${idleMinutes} ${idleMinutes === 1 ? "minute" : "minutes"} of inactivity.`);
    } else if (reason === "expired") {
      setError("Session expired. Sign in again.");
    }
  }

  // A request whose 401 could not be recovered through the refresh cookie means
  // the session is gone server-side: sign out once with the expiry notice
  // rather than leaving every later call failing. Bootstrap failures are
  // handled by the bootstrap itself, so only act on an established session.
  const handleLogoutRef = useRef(handleLogout);
  useEffect(() => {
    handleLogoutRef.current = handleLogout;
  });
  const sessionEndingRef = useRef(false);
  useEffect(() => subscribeSessionExpired(() => {
    if (!bootstrapDoneRef.current || sessionEndingRef.current) return;
    sessionEndingRef.current = true;
    void handleLogoutRef.current("expired").finally(() => {
      sessionEndingRef.current = false;
    });
  }), []);

  // Proactive token refresh — fires 3 min before the 60-min access token expiry.
  useEffect(() => {
    if (screen !== "dashboard" || !tokens?.access_token) return;
    const intervalId = window.setInterval(async () => {
      try {
        const refreshed = await api.refresh();
        setTokens(refreshed);
      } catch {
        void handleLogout("expired");
      }
    }, 57 * 60 * 1000);
    return () => window.clearInterval(intervalId);
  }, [screen, tokens?.access_token]);

  useEffect(() => {
    if (screen !== "dashboard" || !tokens?.access_token || idleTimeoutMs <= 0) {
      return;
    }
    let timeoutId = window.setTimeout(() => {
      void handleLogout("idle");
    }, idleTimeoutMs);
    const reset = () => {
      window.clearTimeout(timeoutId);
      timeoutId = window.setTimeout(() => {
        void handleLogout("idle");
      }, idleTimeoutMs);
    };
    const events = ["pointerdown", "keydown", "mousemove", "touchstart", "scroll"];
    events.forEach((eventName) => window.addEventListener(eventName, reset, { passive: true }));
    return () => {
      window.clearTimeout(timeoutId);
      events.forEach((eventName) => window.removeEventListener(eventName, reset));
    };
  }, [screen, tokens?.access_token, idleTimeoutMs]);

  function closeWhatsNew() {
    setShowWhatsNew(false);
    const version = versionInfo?.current;
    if (version && accessToken && user?.whats_new_acknowledged_version !== version) {
      void api.acknowledgeWhatsNew(accessToken, version).then(setUser).catch(() => {});
    }
  }

  function openWhatsNew() {
    setShowWhatsNew(true);
  }

  useEffect(() => {
    // Keep workspace deep links intact while restoring the session.
    if (screen === "loading") return;
    if (screen !== "dashboard" || !user) {
      if (window.location.pathname !== "/") {
        window.history.replaceState(null, "", "/");
      }
      return;
    }
    if (currentRoute === "/security" && !canViewSecurity) {
      navigateToRoute("/overview", true);
      setCurrentRoute("/overview");
      return;
    }
    if (currentRoute === "/exports" && !canAccessExports) {
      navigateToRoute("/overview", true);
      setCurrentRoute("/overview");
      return;
    }
    if (currentRoute === "/admin" && !canAccessAdmin) {
      navigateToRoute("/overview", true);
      setCurrentRoute("/overview");
      return;
    }
    if (window.location.pathname === "/") {
      navigateToRoute(currentRoute, true);
    }
  }, [canAccessAdmin, canAccessExports, canViewSecurity, currentRoute, screen, user]);

  if (screen !== "dashboard" || !user) {
    return (
      <main className="auth-shell">
        <div className="auth-split-left" aria-hidden="true">
          <div className="auth-brand-panel">
            <div className="auth-brand-mark">
              <img src="/favicon.svg" width="80" height="80" alt="" />
            </div>
            <div className="auth-brand-wordmark"><AuthTextReveal text="NetMap" active={screen === "login"} /></div>
            <div className="auth-brand-tagline"><AuthTextReveal text="Network topology & monitoring for your infrastructure" active={screen === "login"} /></div>
            <div className="auth-brand-stats">
              <div className="auth-brand-stat"><span className="auth-brand-stat-dot" />Discover &amp; map your network</div>
              <div className="auth-brand-stat"><span className="auth-brand-stat-dot" />Monitor device health in real-time</div>
              <div className="auth-brand-stat"><span className="auth-brand-stat-dot" />Alert on events that matter</div>
            </div>
          </div>
        </div>
        <div className="auth-split-right">
          <button
            className="auth-theme-toggle"
            type="button"
            onClick={toggleTheme}
          >
            {theme === "dark" ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
            {theme === "dark" ? "Light mode" : "Dark mode"}
          </button>
          <section className="auth-workspace">
            {error && <div className="error-banner">{error}</div>}
            {screen === "loading" && <LoadingView />}
            {screen === "setup" && <SetupView onSubmit={handleSetup} />}
            {screen === "login" && (
              <LoginView
                onSubmit={handleLogin}
                onAuthenticated={completeLogin}
                appName={appSettings?.app_name}
                loginMessage={appSettings?.login_message}
                ssoMfa={ssoCallback.mfa}
                ssoError={ssoCallback.notice?.tone === "error" ? ssoCallback.notice.message : null}
              />
            )}
            {screen === "sign-out-device" && <SignOutDeviceView token={signOutToken!} onClose={() => setSignOutToken(null)} />}
            {screen === "reset-password" && (
              <ResetPasswordView
                resetToken={resetToken!}
                onSuccess={() => {
                  window.history.replaceState(null, "", "/");
                  setResetToken(null);
                }}
              />
            )}
          </section>
        </div>
      </main>
    );
  }

  function goToRoute(route: AppRoute) {
    if (route === currentRoute) {
      if (isPhone && window.location.hash) openPhonePage(route);
      return;
    }
    navigateToRoute(route);
    setCurrentRoute(route);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  const visibleRoutes = appRoutes
    .filter((route) => !route.requiresSecurityRole || canViewSecurity)
    .filter((route) => !route.requiresSuperAdmin || canAccessAdmin)
    .filter((route) => !route.devPreview || user?.role === "SuperAdmin")
    .filter((route) => route.href !== "/exports" || canAccessExports);

  const update = user ? availableUpdate(versionInfo, user) : null;

  return (
    <EntityColorProvider enabled={user?.entity_colors_enabled ?? true}>
    <main className={sidebarCollapsed && !isPhone ? "app-shell app-shell--sidebar-collapsed" : "app-shell"}>
      <Sidebar
        canAccessAdmin={canAccessAdmin}
        canAccessExports={canAccessExports}
        canViewSecurity={canViewSecurity}
        collapsed={sidebarCollapsed && !isPhone}
        currentRoute={currentRoute}
        onLogout={() => void handleLogout("user")}
        onToggleCollapse={() => {
          setSidebarCollapsed((c) => {
            const next = !c;
            writeBool(storageKeys.sidebarCollapsed, next);
            return next;
          });
        }}
        openObservationCount={openObservationCount}
        onNavigate={goToRoute}
        versionInfo={versionInfo}
        user={user}
      />
      <section className="app-main">
        {isPhone
          ? <PhoneTopbar currentRoute={currentRoute} devices={graph.devices} note={topbarNote} user={user} />
          : <AppTopbar currentRoute={currentRoute} user={user} note={topbarNote} />}
        {isPhone && <MobileSectionTabs currentRoute={currentRoute} user={user} />}
        <TopbarNoteCtx.Provider value={setTopbarNote}>
        <section className="workspace">
          {error && <div className="error-banner">{error}</div>}
          {user.role === "SuperAdmin" && accessToken && <RuntimeSecurityAlert accessToken={accessToken} />}
          {accessToken && <NoticeBanners accessToken={accessToken} />}
          {accessToken && versionInfo && update && (sidebarCollapsed || isPhone) && !versionInfo.update_dismissed && dismissedUpdate !== update && (
            <UpdateBanner accessToken={accessToken} version={update} versionInfo={versionInfo} onDismissed={() => setDismissedUpdate(update)} />
          )}
          {appSettings?.announcement && (
            <div className="dash-alert dash-alert--overview-bar dash-alert--announcement">
              <span className="dash-alert-dot dash-alert-dot--purple" aria-hidden="true" />
              <span>{appSettings.announcement}</span>
            </div>
          )}
          <ChartViewsProvider key={user.id} token={accessToken}>
          <DashboardView
            accessToken={accessToken}
            currentRoute={currentRoute}
            graph={graph}
            livePingEnabled={appSettings?.live_ping_enabled !== false}
            monitorIntervalSeconds={appSettings?.monitor_interval_seconds ?? 300}
            onGraphChange={refreshTopology}
            onDeviceChange={upsertGraphDevice}
            onDevicesRemove={removeGraphDevices}
            onNavigate={(route) => {
              navigateToRoute(route);
              setCurrentRoute(route);
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            onSettingsChange={setAppSettings}
            onUserUpdate={setUser}
            onObservationActioned={refreshObservationCount}
            openObservationCount={openObservationCount}
            summary={summary}
            user={user}
            onOpenWhatsNew={openWhatsNew}
            versionInfo={versionInfo}
          />
          </ChartViewsProvider>
          {showWhatsNew && versionInfo && (
            <WhatsNewModal versionInfo={versionInfo} onClose={closeWhatsNew} />
          )}
        </section>
        </TopbarNoteCtx.Provider>
      </section>
      {isPhone && (
        <MobileTabBar
          routes={visibleRoutes}
          currentRoute={currentRoute}
          moreOpen={moreOpen}
          openObservationCount={openObservationCount}
          onNavigate={goToRoute}
          onToggleMore={() => setMoreOpen((open) => !open)}
        />
      )}
      {isPhone && moreOpen && (
        <MobileMoreSheet
          routes={visibleRoutes}
          currentRoute={currentRoute}
          onNavigate={(route) => { setMoreOpen(false); goToRoute(route); }}
          onClose={() => setMoreOpen(false)}
          onLogout={() => void handleLogout("user")}
        />
      )}
    </main>
    </EntityColorProvider>
  );
}
