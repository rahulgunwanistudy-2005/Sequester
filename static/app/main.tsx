import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { setGlobalTheme } from "@atlaskit/tokens";
import { isPreview, surface, type Surface } from "./api";
import { FeedPage } from "./views/feed";
import { Notice, Spinner, Wordmark } from "./ui";
import "./style.css";

const RecallPage = lazy(() => import("./views/recall"));
const AdminPage = lazy(() => import("./views/admin"));
const InventoryPage = lazy(() => import("./views/inventory"));
const IssuePage = lazy(() => import("./views/campaign"));
const PortalPage = lazy(() => import("./views/portal"));
const Swatches = lazy(() => import("./views/swatches"));

function App() {
  const [mode, setMode] = useState<Surface>();
  const [route, setRoute] = useState<"feed" | "inventory">("feed");
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [dark, setDark] = useState(false);
  useEffect(() => {
    surface()
      .then(setMode)
      .catch(() =>
        setError(
          "Sequester could not load the Jira context. Reload this page.",
        ),
      );
    if (!isPreview)
      void import("@forge/bridge")
        .then(({ view }) => view.theme.enable())
        .catch(() => undefined);
  }, []);
  // The customer portal does not supply theme tokens to apps.
  const ownTheme = isPreview || mode === "portal";
  useEffect(() => {
    if (ownTheme)
      void setGlobalTheme({
        light: "light",
        dark: "dark",
        colorMode: dark ? "dark" : "light",
        typography: "typography",
      });
  }, [dark, ownTheme]);
  if (error) return <Notice kind="danger">{error}</Notice>;
  if (!mode) return <Spinner label="Opening Sequester…" />;
  const main = mode === "home";
  const header = main || mode === "admin" || isPreview;
  return (
    <>
      {header && (
        <header className="shell">
          <Wordmark />
          {main && (
            <nav className="nav-tabs top-nav" aria-label="Sequester navigation">
              <button
                aria-current={route === "feed" ? "page" : undefined}
                onClick={() => {
                  setRoute("feed");
                  setSelected("");
                }}
              >
                Recall register
              </button>
              <button
                aria-current={route === "inventory" ? "page" : undefined}
                onClick={() => {
                  setRoute("inventory");
                  setSelected("");
                }}
              >
                Equipment
              </button>
            </nav>
          )}
          <div className="shell-end">
            {isPreview && (
              <>
                <span className="preview-label">Local preview</span>
                <button className="theme-button" onClick={() => setDark(!dark)}>
                  {dark ? "Light theme" : "Dark theme"}
                </button>
                {mode !== "home" && <a href="./">Register</a>}
              </>
            )}
          </div>
        </header>
      )}
      <Suspense fallback={<Spinner />}>
        {mode === "issue" ? (
          <IssuePage />
        ) : mode === "portal" ? (
          <PortalPage />
        ) : mode === "swatches" ? (
          <Swatches />
        ) : mode === "admin" ? (
          <AdminPage />
        ) : (
          <main className="workspace">
            {selected ? (
              <RecallPage
                number={selected}
                key={selected}
                back={() => setSelected("")}
              />
            ) : route === "inventory" ? (
              <InventoryPage />
            ) : (
              <FeedPage
                open={setSelected}
                setup={() => setRoute("inventory")}
              />
            )}
          </main>
        )}
      </Suspense>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
