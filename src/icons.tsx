/** One outline icon set: 24 px grid, 2 px stroke, current colour. */
import type { ReactNode } from 'react';

const PATHS = {
  play: <path d="M7 4.5v15l12-7.5z" fill="currentColor" />,
  pause: <path d="M8 5v14M16 5v14" strokeWidth="3.5" />,
  back: <path d="M18 5.5v13L8 12zM5 5v14" />,
  next: <path d="M6 5.5v13L16 12zM19 5v14" />,
  repeat: <path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  list: <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />,
  sliders: <path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5" />,
  help: <path d="M9.2 9a2.9 2.9 0 1 1 4.3 2.6c-.9.5-1.5 1.1-1.5 2.2M12 17.2h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0" />,
  expand: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  shrink: <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />,
  ear: <path d="M7 9a5 5 0 0 1 10 0c0 3.5-3.5 4.4-3.5 7.6A2.9 2.9 0 0 1 8.400 18M10 10a2.100 2.100 0 0 1 4 0c0 1.500-1.500 2-1.500 3" />,
  mic: <path d="M12 3.500a2.800 2.800 0 0 1 2.800 2.800v5a2.800 2.800 0 0 1-5.600 0v-5A2.800 2.800 0 0 1 12 3.500M6 11a6 6 0 0 0 12 0M12 17v3.500" />,
  spark: <path d="M4 12h7M4 7h11M4 17h4M17 12v7M13.500 15.500h7" />,
  waves: <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />,
  plus: <path d="M12 5v14M5 12h14" />,
  file: <path d="M14 3.500H7A1.500 1.500 0 0 0 5.500 5v14A1.500 1.500 0 0 0 7 20.500h10a1.500 1.500 0 0 0 1.500-1.500V8zM14 3.500V8h4.500" />,
  folder: <path d="M3.500 18V6.500A1.500 1.500 0 0 1 5 5h4.500l2 2.500H19A1.500 1.500 0 0 1 20.500 9v9a1.500 1.500 0 0 1-1.500 1.500H5A1.500 1.500 0 0 1 3.500 18" />,
  phone: <path d="M8.500 3h7A1.500 1.500 0 0 1 17 4.500v15a1.500 1.500 0 0 1-1.500 1.500h-7A1.500 1.500 0 0 1 7 19.500v-15A1.500 1.500 0 0 1 8.500 3M11 18h2" />,
  person: <path d="M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8M4.500 20.500a7.500 7.500 0 0 1 15 0" />,
  flag: <path d="M6 21V4h11l-2 4 2 4H6" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export default function Icon({ name, size = 22 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
