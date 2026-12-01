/**
 * @ktt/h5 / components / Icon —— 设计稿图标集（1.6 描边、圆角端点、currentColor 着色）。
 */
import type { ReactElement } from 'react';

export type IconName =
  | 'home' | 'stay' | 'agent' | 'search' | 'ride'
  | 'bed' | 'bag' | 'bowl' | 'car'
  | 'arrow' | 'chevDown' | 'chevRight' | 'pin' | 'bell' | 'mic'
  | 'star' | 'back' | 'more' | 'filter' | 'help' | 'phone'
  | 'clock' | 'lock' | 'user' | 'shield' | 'info' | 'send'
  /* 我的页（对齐 WorkBuddy 2026-10-20 设计稿 icons.js） */
  | 'userAlt' | 'order' | 'wallet' | 'rate' | 'invoice' | 'addr'
  | 'fav' | 'headset' | 'msg' | 'globe' | 'trash' | 'logout' | 'settings' | 'chevLeft';

const PATHS: Record<IconName, ReactElement> = {
  home: (<><path d="M3 10.4 12 3l9 7.4V20a1.4 1.4 0 0 1-1.4 1.4H4.4A1.4 1.4 0 0 1 3 20v-9.6z" /><path d="M9.4 21.4v-5.6h5.2v5.6" /></>),
  stay: (<><path d="M2.4 18.4V6.6" /><path d="M2.4 13.6h19.2v4.8" /><path d="M21.6 18.4v-3.2" /><rect x="5.4" y="9.6" width="6" height="4" rx="1.4" /></>),
  agent: (<><path d="M4 4.6h16v10.8H11.4L6.2 19.4v-4H4V4.6z" /><path d="M12 7.6l.85 1.95 1.95.85-1.95.85L12 13.2l-.85-1.95-1.95-.85 1.95-.85z" /></>),
  search: (<><path d="M4.8 7.8h14.4l1 12.4H3.8l1-12.4z" /><path d="M8.8 7.8V5.6a3.2 3.2 0 0 1 6.4 0v2.2" /></>),
  ride: (<><path d="M3.6 15.6v-3.4L5.8 7h12.4l2.2 5.2v3.4" /><path d="M3.6 15.6h16.8" /><circle cx="7.4" cy="16.8" r="1.9" /><circle cx="16.6" cy="16.8" r="1.9" /></>),
  bed: (<><path d="M2.4 18.4V6.6" /><path d="M2.4 13.6h19.2v4.8" /><path d="M21.6 18.4v-3.2" /><rect x="5.4" y="9.6" width="6" height="4" rx="1.4" /></>),
  bag: (<><path d="M4.8 7.8h14.4l1 12.4H3.8l1-12.4z" /><path d="M8.8 7.8V5.6a3.2 3.2 0 0 1 6.4 0v2.2" /></>),
  bowl: (<><path d="M3.4 11h17.2c0 4.2-3.4 7.2-8.6 7.2S3.4 15.2 3.4 11z" /><path d="M8 7.4c0-1.4 1.2-1.6 1.2-3M13 7.4c0-1.4 1.2-1.6 1.2-3" /></>),
  car: (<><path d="M3.6 15.6v-3.4L5.8 7h12.4l2.2 5.2v3.4" /><path d="M3.6 15.6h16.8" /><circle cx="7.4" cy="16.8" r="1.9" /><circle cx="16.6" cy="16.8" r="1.9" /></>),
  arrow: (<><path d="M4 12h15" /><path d="M13.4 6.4 19 12l-5.6 5.6" /></>),
  chevDown: (<path d="M7 9.8 12 14.6l5-4.8" />),
  chevRight: (<path d="M9.4 5.6 15.8 12l-6.4 6.4" />),
  pin: (<><path d="M12 21.2s6.4-6 6.4-11a6.4 6.4 0 1 0-12.8 0c0 5 6.4 11 6.4 11z" /><circle cx="12" cy="10.2" r="2.4" /></>),
  // 通知：改用 WorkBuddy 设计稿的铃铛（更圆润的钟体 + 底部小弧）
  bell: (<><path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6z" /><path d="M10 19a2 2 0 0 0 4 0" /></>),
  mic: (<><rect x="9" y="3.4" width="6" height="10.4" rx="3" /><path d="M5.6 11.4a6.4 6.4 0 0 0 12.8 0" /><path d="M12 17.8V21" /></>),
  star: (<path d="M12 2.6l1.8 6.2 6.2 1.8-6.2 1.8L12 18.6l-1.8-6.2L4 10.6l6.2-1.8L12 2.6z" />),
  back: (<><path d="M19.4 12H4.6" /><path d="M10.2 5.8 4 12l6.2 6.2" /></>),
  more: (<><circle cx="5.4" cy="12" r="1.5" /><circle cx="12" cy="12" r="1.5" /><circle cx="18.6" cy="12" r="1.5" /></>),
  filter: (<><path d="M3.6 6.4h16.8" /><path d="M6.6 12h10.8" /><path d="M9.6 17.6h4.8" /></>),
  help: (<><circle cx="12" cy="12" r="8.6" /><path d="M9.8 9.6a2.3 2.3 0 1 1 3.1 2.2c-.6.3-.9.8-.9 1.5v.4" /><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none" /></>),
  phone: (<path d="M7.2 3.8h2.4l1.5 3.9-1.9 1.4a10.4 10.4 0 0 0 5.7 5.7l1.4-1.9 3.9 1.5v2.4c0 1.1-.9 2-2 2C10.6 18.8 5.2 13.4 5.2 5.8c0-1.1.9-2 2-2z" />),
  clock: (<><circle cx="12" cy="12" r="8.6" /><path d="M12 7.4V12l3.2 2" /></>),
  lock: (<><rect x="4.6" y="10.4" width="14.8" height="9.6" rx="2.2" /><path d="M8 10.4V7.8a4 4 0 0 1 8 0v2.6" /></>),
  user: (<><circle cx="12" cy="8.4" r="3.8" /><path d="M4.8 20.2c0-3.6 3.2-5.8 7.2-5.8s7.2 2.2 7.2 5.8" /></>),
  shield: (<><path d="M12 3.2 5.2 6v5.6c0 4.2 2.8 7.6 6.8 9.2 4-1.6 6.8-5 6.8-9.2V6L12 3.2z" /><path d="M8.8 12.2l2.2 2.2 4.2-4.4" /></>),
  info: (<><circle cx="12" cy="12" r="8.6" /><path d="M12 11v5.2" /><circle cx="12" cy="7.8" r=".9" fill="currentColor" stroke="none" /></>),
  send: (<><path d="M4 12 20 4l-6 16-2.6-6.4L4 12z" /></>),

  /* ---------- 我的页 ---------- */
  userAlt: (<><circle cx="12" cy="8" r="3.6" /><path d="M4.8 20c1-3.6 3.8-5.4 7.2-5.4S18.2 16.4 19.2 20" /></>),
  order: (<><path d="M7 3h7l4 4v14H7V3z" /><path d="M14 3v4h4" /><path d="M10 12h5M10 15.5h5" /></>),
  wallet: (<><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18v14H6.5A2.5 2.5 0 0 1 4 16.5v-9z" /><path d="M15.5 10.5H20v4h-4.5a2 2 0 0 1 0-4z" /></>),
  rate: (<path d="M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8L12 3.6z" />),
  invoice: (<><path d="M5 3.5h14v17H5v-17z" /><path d="M8.5 8h7M8.5 11.5h7M8.5 15h4" /></>),
  addr: (<><path d="M12 21s6.5-5.8 6.5-10.2a6.5 6.5 0 1 0-13 0C5.5 15.2 12 21 12 21z" /><circle cx="12" cy="10.5" r="2.2" /></>),
  fav: (<path d="M12 20s-7.2-4.3-7.2-9.4A4.1 4.1 0 0 1 12 8.2a4.1 4.1 0 0 1 7.2 2.4C19.2 15.7 12 20 12 20z" />),
  headset: (<><path d="M4.5 13v-1a7.5 7.5 0 0 1 15 0v1" /><path d="M4.5 13h2.2v6H6a1.5 1.5 0 0 1-1.5-1.5V13zM19.5 13h-2.2v6H18a1.5 1.5 0 0 0 1.5-1.5V13z" /></>),
  msg: (<path d="M4 5.5h16v11H9l-5 4v-15z" />),
  globe: (<><circle cx="12" cy="12" r="8.6" /><path d="M3.4 12h17.2M12 3.4c2.4 2.6 3.6 5.5 3.6 8.6S14.4 18 12 20.6c-2.4-2.6-3.6-5.5-3.6-8.6S9.6 6 12 3.4z" /></>),
  trash: (<><path d="M4.5 6.5h15M9.5 6.5V4.2h5v2.3M6.5 6.5l.9 13.3h9.2l.9-13.3" /><path d="M10.4 10v6M13.6 10v6" /></>),
  logout: (<><path d="M14 4.5H6.2v15H14" /><path d="M17 8.5l3.5 3.5-3.5 3.5M20 12H10" /></>),
  settings: (<><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v2.5M12 18.7v2.5M21.2 12h-2.5M5.3 12H2.8M18.5 5.5l-1.8 1.8M7.3 16.7l-1.8 1.8M18.5 18.5l-1.8-1.8M7.3 7.3 5.5 5.5" /></>),
  chevLeft: (<path d="M14.5 5.5 8 12l6.5 6.5" />),
};

export function Icon(props: { name: IconName; size?: number; className?: string; strokeWidth?: number }) {
  const size = props.size ?? 18;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={props.strokeWidth ?? 1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className}
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[props.name]}
    </svg>
  );
}
