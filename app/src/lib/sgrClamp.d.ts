export interface SgrClamp {
  (chunk: string): string;
  reset(): void;
}

/** Per-pane SGR downconverter: extended-colour sequences → basic 16, so the
    xterm theme table's text-ladder mapping applies to everything. */
export function makeSgrClamp(): SgrClamp;
