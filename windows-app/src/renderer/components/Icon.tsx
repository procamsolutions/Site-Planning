// Small line icons standing in for the SF Symbols the Mac app uses.
const PATHS = {
  select: 'M5 3l14 8-6 1.5L10 19z',
  camera: 'M3 7h11v10H3z M14 10l7-3v10l-7-3',
  recorder: 'M4 4h16v6H4z M4 14h16v6H4z M8 7h.01 M8 17h.01',
  cable: 'M6 3v5 M10 3v5 M4 8h8v4a4 4 0 0 1-8 0z M8 16v2a3 3 0 0 0 3 3h2a5 5 0 0 0 5-5V8',
  wall: 'M3 5h18v14H3z M3 12h18 M9 5v7 M15 12v7',
  door: 'M6 21V3h11v18 M3 21h18 M14 12h.01',
  reference: 'M3 17L17 3l4 4L7 21z M8 12l2 2 M11 9l2 2 M14 6l2 2',
  plan: 'M4 4h16v16H4z M4 10h16 M10 4v16',
  cube: 'M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10',
  split: 'M3 4h18v16H3z M12 4v16',
  tag: 'M3 3h8l10 10-8 8L3 11z M7.5 7.5h.01',
  wiring: 'M4 6h6a4 4 0 0 1 4 4v4a4 4 0 0 0 4 4h2 M4 4v4 M20 16v4',
  ceiling: 'M4 3h16 M12 21V8 M8 12l4-4 4 4',
  rings: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  frustum: 'M12 3L3 20h18z M12 3v17',
  floors: 'M12 3l9 4-9 4-9-4z M3 12l9 4 9-4 M3 17l9 4 9-4',
  scope: 'M12 19a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M12 2v6 M12 16v6 M2 12h6 M16 12h6',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  export: 'M12 15V3 M7 8l5-5 5 5 M5 12v9h14v-9',
  import: 'M12 3v12 M7 10l5 5 5-5 M5 15v6h14v-6',
  inspector: 'M3 4h18v16H3z M15 4v16',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 14h10l1-14',
  plus: 'M12 5v14 M5 12h14',
  history: 'M3 12a9 9 0 1 0 3-6.7 M3 4v5h5 M12 7v5l3 3',
  account: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21a8 8 0 0 1 16 0',
} as const

export type IconName = keyof typeof PATHS

export const Icon = ({ name, size = 18 }: { name: IconName; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
)
