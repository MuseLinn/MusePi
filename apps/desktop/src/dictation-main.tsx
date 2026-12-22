/**
 * Global-dictation HUD entry. The BrowserWindow is non-focusable; this module
 * only mounts the subscribed view and loads its real stylesheets.
 */

import { Hud } from "@musepi/client-ui-composer/src/composer/dictation-hud";
import { createRoot } from "react-dom/client";
import "@musepi/client-core/src/styles/tokens.css";
import "@musepi/client-core/src/styles/overlay-fallback.css";
import "./styles/dictation.css";
import "./styles/dot-level-meter.css";
import { mountSpatialLightListener } from "./lib/visual-effects";

export { Hud } from "@musepi/client-ui-composer/src/composer/dictation-hud";

mountSpatialLightListener();
const root = document.getElementById("root");
if (root) createRoot(root).render(<Hud />);
