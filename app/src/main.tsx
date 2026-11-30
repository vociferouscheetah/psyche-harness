import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';

// Fonts are bundled locally — no external CDN, ever.
import '@fontsource-variable/cormorant-garamond';
// The COMPLETE Plex Mono, declared before the subsets so it only serves the
// symbols they lack (≈ → ↗ ▸ ↵ …) — see fonts.css. Order is load-bearing.
import './fonts.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
// A real 600 face: labels and values are set at 600, and a synthesised bold
// smears.
import '@fontsource/ibm-plex-mono/600.css';

// xterm's own stylesheet first, so terminal.css can override it.
import '@xterm/xterm/css/xterm.css';

import './theme.css';
import './shell.css';
import './boot.css';
import './terminal.css';
import './fleet.css';
import './tokens.css';
import './queue.css';
// `ledger.css` and `anamnesis.css` are imported by their own modules.
import App from './App';

// Ambient CRT motion (scanline drift, flicker) pauses on `:root[data-hidden='true']`,
// so a hidden tab costs nothing regardless of how the engine throttles it.
const setHidden = () => {
  document.documentElement.dataset.hidden = document.hidden ? 'true' : 'false';
};
document.addEventListener('visibilitychange', setHidden);
setHidden();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <HashRouter>
      <App />
    </HashRouter>
  </StrictMode>,
);
