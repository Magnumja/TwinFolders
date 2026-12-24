import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
// Bundled, so it works offline and looks the same on Mac and Windows.
import "@fontsource-variable/figtree/wght.css";
import "./styles.css";

// Development only: ?demo=personal|hub|member renders the real UI with sample
// data in a plain browser. `import.meta.env.DEV` is false in production
// builds, so this branch and the demo module are removed there.
const boot =
  import.meta.env.DEV && new URLSearchParams(location.search).has("demo")
    ? import("./dev/demo").then((m) => m.installDemo(location.search))
    : Promise.resolve();

boot.then(() =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
);
