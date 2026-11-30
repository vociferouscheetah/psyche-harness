/**
 * The nav is split AGENTS / SELF — the agents at work, and what they leave behind.
 * Roman numerals label the sections; each page carries its own numeral.
 */
export interface NavItem {
  numeral: string;
  label: string;
  path: string;
}

export interface NavGroup {
  numeral: string;
  label: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  {
    numeral: 'I',
    label: 'Agents',
    items: [
      { numeral: 'I', label: 'Terminals', path: '/terminals' },
      { numeral: 'II', label: 'Fleet', path: '/fleet' },
      { numeral: 'III', label: 'Queue', path: '/queue' },
    ],
  },
  {
    numeral: 'II',
    label: 'Self',
    items: [
      { numeral: 'IV', label: 'Siela', path: '/siela' },
      { numeral: 'V', label: 'Tokens', path: '/tokens' },
      // VI · LEDGER — the human-decision instrument, and the only page that edits
      // an existing vault file; every write is one of your keystrokes.
      { numeral: 'VI', label: 'Ledger', path: '/ledger' },
    ],
  },
];
