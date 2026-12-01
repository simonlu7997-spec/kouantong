/**
 * @ktt/ui / styles —— H5 全局样式（低端手机友好：无重阴影、可换行、大触控区）。
 * 由 apps/h5 在入口注入，避免任何组件库整包体积。
 */
import { CSS_VARIABLES } from './tokens.ts';

export const GLOBAL_CSS =
  CSS_VARIABLES +
  `
  /* ── 自托管字体（apps/h5/public/fonts）：中文子集，动态内容回退系统字体 ── */
  @font-face{font-family:"KttNotoSerifSC";src:url("/fonts/noto-serif-sc-700.woff2") format("woff2");font-weight:700;font-display:swap}
  @font-face{font-family:"KttNotoSerifSC";src:url("/fonts/noto-serif-sc-900.woff2") format("woff2");font-weight:900;font-display:swap}
  @font-face{font-family:"KttNotoSansSC";src:url("/fonts/noto-sans-sc-400.woff2") format("woff2");font-weight:400;font-display:swap}
  @font-face{font-family:"KttNotoSansSC";src:url("/fonts/noto-sans-sc-600.woff2") format("woff2");font-weight:600;font-display:swap}
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
  html,body,#root{margin:0;height:100%}
  body{background:radial-gradient(1200px 600px at 50% -10%, #F5F8FA 0%, #E4EBF1 55%, #D3DDE5 100%);
    color:var(--ktt-color-text);font-size:var(--ktt-font-md);
    font-family:var(--ktt-font-sans);
    line-height:1.55;-webkit-font-smoothing:antialiased}
  .ktt-app{display:flex;flex-direction:column;min-height:100vh;max-width:520px;margin:0 auto;background:transparent}
  .ktt-header{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:var(--ktt-space-3);
    padding:var(--ktt-space-4);color:#F7F1E3;border-bottom:2px solid var(--ktt-color-gold);
    background:linear-gradient(135deg,#0F5C88 0%,#0B4666 70%,#0A3E5A 100%);
    box-shadow:0 6px 18px rgba(11,70,102,.22)}
  .ktt-header::after{content:"";position:absolute;inset:0;pointer-events:none;opacity:.16;
    background-image:radial-gradient(circle at 18% 0%, #C9A961 0 1px, transparent 1.5px),radial-gradient(circle at 82% 12%, #C9A961 0 1px, transparent 1.5px);
    background-size:26px 26px}
  .ktt-header__title{font-family:var(--ktt-font-serif);font-weight:900;letter-spacing:2px;font-size:var(--ktt-font-xl);margin:0;color:#F7F1E3}
  .ktt-brand{display:flex;align-items:center;gap:10px;position:relative;z-index:1}
  .ktt-brand__mark{color:var(--ktt-color-gold);font-size:16px;line-height:1}
  .ktt-brand__sub{font-family:var(--ktt-font-serif);font-size:11px;letter-spacing:3px;color:rgba(247,241,227,.72)}
  .ktt-header__spacer{flex:1}
  .ktt-main{flex:1;display:flex;flex-direction:column;gap:var(--ktt-space-3);padding:var(--ktt-space-4)}
  .ktt-card{background:linear-gradient(180deg,#FFFFFF 0%,#F7FBFF 100%);border:1px solid var(--ktt-color-border);
    border-radius:var(--ktt-radius-lg);padding:var(--ktt-space-4);word-break:break-word;
    box-shadow:0 4px 14px rgba(15,92,136,.07)}
  .ktt-card--button{display:flex;gap:var(--ktt-space-3);align-items:flex-start;text-align:left;width:100%;cursor:pointer;
    background:linear-gradient(180deg,#FFFFFF 0%,#F7FBFF 100%);border:1px solid var(--ktt-color-border);
    border-radius:var(--ktt-radius-lg);padding:var(--ktt-space-4);min-height:var(--ktt-tap-target);font:inherit;color:inherit;
    box-shadow:0 4px 14px rgba(15,92,136,.07)}
  .ktt-card--button:active{border-color:var(--ktt-color-gold);box-shadow:0 6px 18px rgba(201,169,97,.25)}
  .ktt-card__icon{font-size:26px;line-height:1}
  .ktt-card__title{display:block;font-family:var(--ktt-font-serif);font-weight:700;font-size:var(--ktt-font-md);margin:0 0 3px;color:var(--ktt-color-primary)}
  .ktt-card__desc{display:block;color:var(--ktt-color-text-muted);font-size:var(--ktt-font-sm);margin:0;line-height:1.45}
  .ktt-card--button > span:last-child{flex:1;min-width:0}
  .ktt-cards{display:grid;grid-template-columns:1fr 1fr;gap:var(--ktt-space-3)}
  .ktt-btn{min-height:var(--ktt-tap-target);padding:0 var(--ktt-space-4);border-radius:999px;border:1px solid transparent;
    background:linear-gradient(135deg,#0F5C88,#0B4666);color:#F7F1E3;font-size:var(--ktt-font-md);font-weight:600;cursor:pointer;
    box-shadow:0 4px 12px rgba(11,70,102,.22)}
  .ktt-btn:active{transform:translateY(1px)}
  .ktt-btn:disabled{opacity:.5;cursor:default}
  /* 次要按钮文字用 primary-dark：primary(#0f6bff) 在 #f4f5f7 上仅 4.21:1，不达 AA。 */
  .ktt-btn--ghost{background:transparent;color:var(--ktt-color-gold-ink);border-color:var(--ktt-color-gold);box-shadow:none}
  .ktt-btn--block{width:100%}
  .ktt-btn--sm{min-height:36px;font-size:var(--ktt-font-sm);padding:0 var(--ktt-space-3)}
  .ktt-locale{display:flex;gap:2px;background:rgba(255,255,255,.12);border-radius:999px;padding:3px;position:relative;z-index:1}
  .ktt-locale__item{border:0;background:transparent;color:#F7F1E3;font:inherit;font-size:var(--ktt-font-sm);
    padding:6px 10px;border-radius:999px;cursor:pointer}
  .ktt-locale__item[aria-pressed="true"]{background:var(--ktt-color-gold);color:#1C1C1C;font-weight:600}
  .ktt-chat{flex:1;display:flex;flex-direction:column;gap:var(--ktt-space-3)}
  .ktt-msg{max-width:88%;padding:var(--ktt-space-3);border-radius:var(--ktt-radius-md);word-break:break-word;white-space:pre-wrap}
  .ktt-msg--assistant{align-self:flex-start;background:var(--ktt-color-surface);border:1px solid var(--ktt-color-border)}
  .ktt-msg--user{align-self:flex-end;background:var(--ktt-color-primary);color:#fff}
  .ktt-msg--system{align-self:center;background:transparent;color:var(--ktt-color-text-muted);font-size:var(--ktt-font-sm);text-align:center;max-width:100%}
  .ktt-choices{display:flex;flex-direction:column;gap:var(--ktt-space-2)}
  .ktt-choice{display:flex;flex-direction:column;gap:2px;align-items:flex-start;width:100%;text-align:left;background:var(--ktt-color-surface);
    border:1px solid var(--ktt-color-border);border-radius:var(--ktt-radius-md);padding:var(--ktt-space-3);min-height:var(--ktt-tap-target);font:inherit;color:inherit;cursor:pointer}
  .ktt-choice__price{color:var(--ktt-color-accent);font-weight:600;font-size:var(--ktt-font-sm)}
  .ktt-shortcuts{display:flex;flex-wrap:wrap;gap:var(--ktt-space-2)}
  .ktt-composer{position:sticky;bottom:0;display:flex;flex-direction:column;gap:var(--ktt-space-2);padding:var(--ktt-space-3) var(--ktt-space-4);
    background:var(--ktt-color-surface);border-top:1px solid var(--ktt-color-border)}
  .ktt-input-row{display:flex;gap:var(--ktt-space-2);align-items:center}
  .ktt-input{flex:1;min-height:var(--ktt-tap-target);border:1px solid var(--ktt-color-border);border-radius:var(--ktt-radius-md);
    padding:0 var(--ktt-space-3);font-size:var(--ktt-font-md);font-family:inherit;background:var(--ktt-color-bg);color:inherit}
  .ktt-voice{touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;width:var(--ktt-voice-button);height:var(--ktt-voice-button);min-height:var(--ktt-voice-button);border-radius:50%;border:0;
    background:var(--ktt-color-primary);color:#fff;font-size:var(--ktt-font-sm);font-weight:600;cursor:pointer;align-self:center;
    display:flex;align-items:center;justify-content:center;padding:var(--ktt-space-2);text-align:center;line-height:1.2}
  .ktt-voice[data-recording="true"]{background:var(--ktt-color-danger)}
  .ktt-voice:disabled{opacity:.5;cursor:default}
  .ktt-field{display:flex;flex-direction:column;gap:var(--ktt-space-1)}
  .ktt-field > label{font-size:var(--ktt-font-sm);color:var(--ktt-color-text-muted)}
  .ktt-field > input{min-height:var(--ktt-tap-target);border:1px solid var(--ktt-color-border);border-radius:var(--ktt-radius-sm);
    padding:0 var(--ktt-space-3);font-size:var(--ktt-font-md);font-family:inherit;background:var(--ktt-color-surface);color:inherit}
  .ktt-row{display:flex;gap:var(--ktt-space-3);align-items:center;justify-content:space-between;flex-wrap:wrap}
  .ktt-muted{color:var(--ktt-color-text-muted);font-size:var(--ktt-font-sm)}
  .ktt-error{color:var(--ktt-color-danger);font-size:var(--ktt-font-sm)}
  .ktt-notice{background:#fff7e6;border:1px solid #ffd591;color:#7a4b00;border-radius:var(--ktt-radius-sm);padding:var(--ktt-space-3);font-size:var(--ktt-font-sm)}
  .ktt-list{display:flex;flex-direction:column;gap:var(--ktt-space-2);list-style:none;margin:0;padding:0}
  .ktt-section-title{font-family:var(--ktt-font-serif);font-size:var(--ktt-font-sm);font-weight:700;letter-spacing:1.5px;
    color:var(--ktt-color-gold-ink);margin:0}
  @media (max-width:359px){.ktt-cards{grid-template-columns:1fr}}
`;
