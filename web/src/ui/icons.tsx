import type { ReactNode } from 'react';

const Icon = ({ children, size = 18 }: { children: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
export const I = {
  leave: () => <Icon><path d="M14 4h4.500A1.500 1.500 0 0 1 20 5.500v13a1.500 1.500 0 0 1-1.500 1.500H14M10 8l-4 4 4 4M6.500 12H15" /></Icon>,
  back: () => <Icon><path d="m14 6-6 6 6 6" /></Icon>,
  close: () => <Icon><path d="m6 6 12 12M18 6 6 18" /></Icon>,
  history: () => <Icon><path d="M4 12a8 8 0 1 0 2.600-5.900L4 8.500M4 4v4.500h4.500M12 8v4.300l3 1.700" /></Icon>,
  chain: () => <Icon><path d="M12 3 19.500 7v10L12 21l-7.500-4V7ZM4.500 7 12 11l7.500-4M12 11v10" /></Icon>,
  shield: () => <Icon><path d="M12 3.500 19 6v5.500c0 4.300-2.900 7.500-7 9-4.100-1.500-7-4.700-7-9V6Z" /></Icon>,
  shieldOk: () => <Icon><path d="M12 3.500 19 6v5.500c0 4.300-2.900 7.500-7 9-4.100-1.500-7-4.700-7-9V6ZM9 12l2.200 2.200L15.200 10" /></Icon>,
  settings: () => <Icon><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></Icon>,
  sound: () => <Icon><path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500ZM15.500 9a4.500 4.500 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11" /></Icon>,
  mute: () => <Icon><path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500ZM16 10l4.500 4.500M20.500 10 16 14.500" /></Icon>,
  copy: () => <Icon size={16}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M15 6V5.500A1.500 1.500 0 0 0 13.500 4h-8A1.500 1.500 0 0 0 4 5.500v8A1.500 1.500 0 0 0 5.500 15H6" /></Icon>,
  check: () => <Icon size={16}><path d="m5 12.500 4.500 4.500L19 7.500" /></Icon>,
  menu: () => <Icon size={22}><path d="M4 7h16M4 12h16M4 17h16" /></Icon>,
  user: () => <Icon><circle cx="12" cy="8" r="3.800" /><path d="M4.500 20c.8-4 3.700-6 7.500-6s6.700 2 7.500 6" /></Icon>,
  help: () => <Icon><circle cx="12" cy="12" r="8.500" /><path d="M9.500 9.700a2.500 2.500 0 1 1 3.700 2.200c-.8.450-1.200.9-1.200 1.900M12 16.600v.1" /></Icon>,
  lock: () => <Icon size={15}><rect x="5.500" y="11" width="13" height="9" rx="2" /><path d="M8.500 11V8a3.500 3.500 0 0 1 7 0v3" /></Icon>,
  plus: () => <Icon size={16}><path d="M12 5v14M5 12h14" /></Icon>,
  eye: () => <Icon><path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12Z" /><circle cx="12" cy="12" r="2.800" /></Icon>,
  eyeOff: () => <Icon><path d="M4 4l16 16M9.500 6A9.500 9.500 0 0 1 12 5.500c6 0 9.500 6.500 9.500 6.500a17 17 0 0 1-2.700 3.400M6 7.500A16 16 0 0 0 2.500 12S6 18.500 12 18.500a9 9 0 0 0 3.800-.8" /></Icon>,
};

const SUITS = [
  'M12 3a4.600 4.600 0 0 0-3.900 7.100A4.700 4.700 0 1 0 11 17c-.2 2-1 3.200-2.300 4h6.600c-1.300-.8-2.100-2-2.300-4a4.700 4.700 0 1 0 2.900-6.900A4.600 4.600 0 0 0 12 3Z',
  'M12 2.500 19 12l-7 9.500L5 12Z',
  'M12 21C6 16.200 3 13 3 8.900A4.800 4.800 0 0 1 12 6.600 4.800 4.800 0 0 1 21 8.900C21 13 18 16.200 12 21Z',
  'M12 2.500C15 6.500 21 9.500 21 14a4.400 4.400 0 0 1-8 2.500c.2 2.200 1 3.700 2.300 4.500H8.700c1.300-.8 2.100-2.300 2.300-4.500A4.400 4.400 0 0 1 3 14c0-4.500 6-7.500 9-11.500Z',
];
export const SuitIcon = ({ suit }: { suit: number }) => <svg className="suit" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={SUITS[suit]} /></svg>;

/** The mark: a chip whose rim fills as things load. */
export function Mark({ progress = 1, size = 120 }: { progress?: number; size?: number }) {
  const N = 8;
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
      {Array.from({ length: N }, (_, i) => {
        const p = Math.min(1, Math.max(0, progress * N - i));
        return (
          <g key={i} transform={`rotate(${(i * 360) / N - 90 - 15} 60 60)`}>
            <circle cx="60" cy="60" r="48" className="mark-rim" pathLength={360} strokeDasharray="30 330" />
            <circle cx="60" cy="60" r="48" className="mark-fill" pathLength={360} strokeDasharray={`${30 * p} 360`} opacity={p > 0 ? 1 : 0} />
          </g>
        );
      })}
      <circle cx="60" cy="60" r="33" className="mark-inner" />
      <path d="M60 43 73 60 60 77 47 60Z" className="mark-gem" />
    </svg>
  );
}
export const Wordmark = () => <span className="wordmark" aria-label="p2pCHIP"><i>p2p</i>CHIP</span>;
