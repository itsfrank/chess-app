import type { CSSProperties } from 'react';

export type IconName =
  | 'undo'
  | 'flip'
  | 'left'
  | 'right'
  | 'first'
  | 'last'
  | 'help'
  | 'copy'
  | 'check'
  | 'settings'
  | 'plus'
  | 'trash'
  | 'upload'
  | 'pencil'
  | 'chevronDown'
  | 'arrowUp'
  | 'externalLink'
  | 'swords'
  | 'pause'
  | 'play'
  | 'eyeOff'
  | 'target';

const paths: Record<IconName, string> = {
  undo: 'M9 5 4 10l5 5M4 10h9a6 6 0 0 1 0 12',
  flip: 'M7 3v17m-4-4 4 4 4-4M17 21V4m-4 4 4-4 4 4',
  left: 'm14 6-6 6 6 6',
  right: 'm10 6 6 6-6 6',
  first: 'm18 6-6 6 6 6M7 6v12',
  last: 'm6 6 6 6-6 6M17 6v12',
  help: 'M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4.2M12 18h.01',
  copy: 'M9 9h10v10H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  check: 'm5 12 5 5L19 7',
  settings:
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-2.1a7.7 7.7 0 0 0 0-1.8l2-1.5-2-3.4-2.3.9a7.5 7.5 0 0 0-1.6-.9L15.1 3h-4.2l-.4 2.4a7.5 7.5 0 0 0-1.6.9l-2.3-.9-2 3.4 2 1.5a7.7 7.7 0 0 0 0 1.8l-2 1.5 2 3.4 2.3-.9a7.5 7.5 0 0 0 1.6.9l.4 2.4h4.2l.4-2.4a7.5 7.5 0 0 0 1.6-.9l2.3.9 2-3.4-2-1.5Z',
  plus: 'M12 5v14M5 12h14',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2',
  pencil: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z',
  chevronDown: 'm6 9 6 6 6-6',
  arrowUp: 'M12 19V5m-6 6 6-6 6 6',
  externalLink: 'M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
  swords:
    'M14.5 17.5 3 6V3h3l11.5 11.5M13 19l6-6M16 16l4 4M19 21l2-2M14.5 6.5 18 3h3v3l-3.5 3.5M5 14l4 4M7 17l-3 3M3 19l2 2',
  pause: 'M10 4H6v16h4V4ZM18 4h-4v16h4V4Z',
  play: 'M6 4l14 8-14 8V4Z',
  eyeOff:
    'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M1 1l22 22',
  target:
    'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm0-6a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0-3a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z',
};

export function Icon({
  name,
  size = 18,
  style,
}: {
  name: IconName;
  size?: number;
  style?: CSSProperties;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={style}
    >
      <path d={paths[name]} />
    </svg>
  );
}
