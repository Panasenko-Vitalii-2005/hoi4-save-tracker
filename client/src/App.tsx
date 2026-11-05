import { useEffect, useState } from "react";
import { AnalyzerTab, type AnalyzerDestination } from "@/components/analyzer/AnalyzerTab";
import { SharedAnalysisPage } from "@/components/analyzer/SharedAnalysisPage";
import { AuthGate } from "@/components/auth/AuthGate";
import { PrivacyNotice } from "@/components/privacy/PrivacyNotice";
import { CampaignTrends } from "@/components/chart/CampaignTrends";
import { SoldiersTab } from "@/components/soldiers/SoldiersTab";
import { TabBar } from "@/components/ui/TabBar";
import { LanguageSwitcher } from "@/components/ui/LanguageSwitcher";
import { useRecords } from "@/hooks/useRecords";
import { useAppTranslation } from "@/i18n";
import type { TabId } from "@/types";

type Theme = "light" | "dark";

function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(
    () => (localStorage.getItem("hoi4-theme") as Theme | null) ?? "light",
  );
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("hoi4-theme", theme);
  }, [theme]);
  const toggle = () =>
    setTheme((current) => (current === "light" ? "dark" : "light"));
  return [theme, toggle];
}

function Dashboard() {
  const [tab, setTab] = useState<TabId>("chart");
  const [analyzerOpened, setAnalyzerOpened] = useState(false);
  const [analyzerNavigation, setAnalyzerNavigation] = useState<
    (AnalyzerDestination & { request: number }) | null
  >(null);
  const { records, loading, error, reload } = useRecords();
  const openAnalyzer = (destination: AnalyzerDestination) => {
    setAnalyzerOpened(true);
    setAnalyzerNavigation((current) => ({
      ...destination,
      request: (current?.request ?? 0) + 1,
    }));
    setTab("analyzer");
  };

  return (
    <div className="page-shell">
      <TabBar
        active={tab}
        onChange={(nextTab) => {
          if (nextTab === "analyzer") setAnalyzerOpened(true);
          setTab(nextTab);
        }}
      />

      {tab === "chart" && (
        <CampaignTrends
          telemetry={records}
          telemetryLoading={loading}
          telemetryError={error}
          reloadTelemetry={reload}
          onAnalyzeSave={() => openAnalyzer({ target: "analyze" })}
          onImportCampaign={() => openAnalyzer({ target: "import" })}
          onNavigateToAnalyzer={openAnalyzer}
        />
      )}
      {tab === "soldiers" && <SoldiersTab />}
      {analyzerOpened && (
        <div hidden={tab !== "analyzer"}>
          <AnalyzerTab
            navigationRequest={analyzerNavigation}
            onNavigateToCampaignTrends={() => setTab("chart")}
          />
        </div>
      )}
    </div>
  );
}

function sharedId(pathname: string): string | null {
  const match = pathname.match(/^\/share\/([^/]+)\/?$/);
  if (match) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return "";
    }
  }
  return pathname === "/share" || pathname.startsWith("/share/") ? "" : null;
}

export default function App() {
  const { t } = useAppTranslation();
  const [theme, toggleTheme] = useTheme();
  const [pathname, setPathname] = useState(() => window.location.pathname);
  useEffect(() => {
    const update = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);
  const publicId = sharedId(pathname);

  return (
    <>
      <div className="header-controls">
        <LanguageSwitcher />
        <button
          className="theme-toggle"
          onClick={toggleTheme}
          title={theme === "light" ? t("common.switchDark") : t("common.switchLight")}
          aria-label={t("common.toggleTheme")}
        >
          {theme === "light" ? "🌙" : "☀️"}
        </button>
      </div>
      {publicId !== null ? (
        <SharedAnalysisPage publicId={publicId} />
      ) : (
        <AuthGate><Dashboard /></AuthGate>
      )}
      <PrivacyNotice />
    </>
  );
}
