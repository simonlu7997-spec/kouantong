/**
 * @ktt/ui / tokens —— CSS Variables 设计令牌（ARCH_SPEC §3 H5 UI：自建轻量组件 + CSS Variables）
 *
 * 面向低端手机：小体积、无阴影堆叠、大触控区（≥48px，语音按钮 ≥96px）、三语长文案可换行不遮挡。
 */
export const UI_TOKENS = {
  // 中亚丝路视觉：灰调湖蓝底 × 伊犁蓝 × 鎏金（来源：WorkBuddy 设计稿）
  colorBg: '#E9F2FA',
  colorSurface: '#ffffff',
  colorText: '#1C1C1C',
  colorTextMuted: '#5A6B7C',
  colorPrimary: '#0F5C88',
  colorPrimaryDark: '#0B4666',
  colorGold: '#C9A961',
  colorGoldDeep: '#A88845',
  colorGoldInk: '#8A6E2F',
  colorPaper: '#8D9BA6',
  colorCream: '#E9F2FA',
  colorBrand100: '#E8F2FB',
  // 价格等强调文本用绿色：必须满足 WCAG AA 正文对比度（白底 ≥4.5:1）。
  // 旧值 #12b981 在白底仅 2.53:1（axe serious），改为 #0f7a52（白底 5.35:1）。
  colorAccent: '#8A6E2F',
  colorDanger: '#B3261E',
  colorBorder: '#D2E5F5',
  radiusSm: '10px',
  radiusMd: '16px',
  radiusLg: '24px',
  space1: '4px',
  space2: '8px',
  space3: '12px',
  space4: '16px',
  space5: '24px',
  fontSm: '13px',
  fontMd: '15px',
  fontLg: '18px',
  fontXl: '22px',
  tapTarget: '48px',
  voiceButton: '104px',
  // 自托管字体（apps/h5/public/fonts）：中文子集 + 系统兜底
  fontSerif: '"KttNotoSerifSC","Noto Serif SC","Songti SC",serif',
  fontSans: '"KttNotoSansSC","Noto Sans SC","PingFang SC","Hiragino Sans GB",sans-serif',
} as const;

export type UiTokens = typeof UI_TOKENS;

export const CSS_VARIABLES = `:root{
  --ktt-color-bg: ${UI_TOKENS.colorBg};
  --ktt-color-surface: ${UI_TOKENS.colorSurface};
  --ktt-color-text: ${UI_TOKENS.colorText};
  --ktt-color-text-muted: ${UI_TOKENS.colorTextMuted};
  --ktt-color-primary: ${UI_TOKENS.colorPrimary};
  --ktt-color-primary-dark: ${UI_TOKENS.colorPrimaryDark};
  --ktt-color-accent: ${UI_TOKENS.colorAccent};
  --ktt-color-danger: ${UI_TOKENS.colorDanger};
  --ktt-color-border: ${UI_TOKENS.colorBorder};
  --ktt-color-gold: ${UI_TOKENS.colorGold};
  --ktt-color-gold-deep: ${UI_TOKENS.colorGoldDeep};
  --ktt-color-gold-ink: ${UI_TOKENS.colorGoldInk};
  --ktt-color-paper: ${UI_TOKENS.colorPaper};
  --ktt-color-cream: ${UI_TOKENS.colorCream};
  --ktt-color-brand-100: ${UI_TOKENS.colorBrand100};
  --ktt-font-serif: ${UI_TOKENS.fontSerif};
  --ktt-font-sans: ${UI_TOKENS.fontSans};
  --ktt-radius-sm: ${UI_TOKENS.radiusSm};
  --ktt-radius-md: ${UI_TOKENS.radiusMd};
  --ktt-radius-lg: ${UI_TOKENS.radiusLg};
  --ktt-space-1: ${UI_TOKENS.space1};
  --ktt-space-2: ${UI_TOKENS.space2};
  --ktt-space-3: ${UI_TOKENS.space3};
  --ktt-space-4: ${UI_TOKENS.space4};
  --ktt-space-5: ${UI_TOKENS.space5};
  --ktt-font-sm: ${UI_TOKENS.fontSm};
  --ktt-font-md: ${UI_TOKENS.fontMd};
  --ktt-font-lg: ${UI_TOKENS.fontLg};
  --ktt-font-xl: ${UI_TOKENS.fontXl};
  --ktt-tap-target: ${UI_TOKENS.tapTarget};
  --ktt-voice-button: ${UI_TOKENS.voiceButton};
}`;
