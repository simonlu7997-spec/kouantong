import { describe, expect, it } from 'vitest';

import { moduleDescription, moduleName, GLOBAL_CSS, UI_TOKENS } from '../src/index';

describe('@ktt/ui', () => {
  it('exports its workspace name', () => {
    expect(moduleName).toBe('@ktt/ui');
    expect(moduleDescription.length).toBeGreaterThan(0);
  });

  it('exposes CSS variables and large voice button token', () => {
    expect(GLOBAL_CSS).toContain('--ktt-color-primary');
    expect(Number.parseInt(UI_TOKENS.voiceButton, 10)).toBeGreaterThanOrEqual(96);
    expect(Number.parseInt(UI_TOKENS.tapTarget, 10)).toBeGreaterThanOrEqual(44);
  });

  it('硬性约束：语音按钮禁用触摸滚动/选中/长按菜单（否则手机长按被浏览器吞掉）', () => {
    const voiceRule = GLOBAL_CSS.match(/\.ktt-voice\{[^}]*\}/)?.[0] ?? '';
    expect(voiceRule).toContain('touch-action:none');
    expect(voiceRule).toContain('user-select:none');
    expect(voiceRule).toContain('-webkit-user-select:none');
    expect(voiceRule).toContain('-webkit-touch-callout:none');
  });
});
