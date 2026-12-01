/**
 * @ktt/ui / components —— 轻量共享组件（ARCH_SPEC §3：自建轻量组件 + CSS Variables）
 *
 * 定位：语音大按钮、三语长文案、低端手机友好。全部无外部 UI 依赖。
 */
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';

export interface ButtonProps {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  variant?: 'primary' | 'ghost';
  block?: boolean;
  size?: 'md' | 'sm';
  type?: 'button' | 'submit';
  testId?: string;
}

export function Button(props: ButtonProps) {
  const className = [
    'ktt-btn',
    props.variant === 'ghost' ? 'ktt-btn--ghost' : '',
    props.block ? 'ktt-btn--block' : '',
    props.size === 'sm' ? 'ktt-btn--sm' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <button
      type={props.type ?? 'button'}
      className={className}
      onClick={props.onClick}
      disabled={props.disabled}
      data-testid={props.testId}
    >
      {props.children}
    </button>
  );
}

export function Card(props: { children: ReactNode; testId?: string }) {
  return (
    <div className="ktt-card" data-testid={props.testId}>
      {props.children}
    </div>
  );
}

export interface BusinessCardProps {
  icon: string;
  title: string;
  description: string;
  onClick: () => void;
  testId?: string;
}

/** 三业务卡片：住宿 / 购物代搜 / 餐饮休闲。 */
export function BusinessCard(props: BusinessCardProps) {
  return (
    <button type="button" className="ktt-card--button" onClick={props.onClick} data-testid={props.testId}>
      <span className="ktt-card__icon" aria-hidden="true">
        {props.icon}
      </span>
      <span>
        <span className="ktt-card__title">{props.title}</span>
        <span className="ktt-card__desc">{props.description}</span>
      </span>
    </button>
  );
}

export function LocaleSwitcher(props: {
  locales: ReadonlyArray<{ value: string; label: string }>;
  current: string;
  onChange: (locale: string) => void;
}) {
  return (
    <div className="ktt-locale" role="group" aria-label="language" data-testid="locale-switcher">
      {props.locales.map((item) => (
        <button
          key={item.value}
          type="button"
          className="ktt-locale__item"
          aria-pressed={item.value === props.current}
          data-locale={item.value}
          onClick={() => props.onChange(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export interface VoiceButtonProps {
  label: string;
  recordingLabel: string;
  recording: boolean;
  disabled?: boolean;
  onStart: () => void;
  onStop: () => void;
}

/**
 * 语音优先大按钮（≥96px）。按住说话：pointerdown 开始、pointerup/pointercancel 结束。
 *
 * 手机端要点（否则长按会被浏览器吞掉）：
 *  - CSS（见 @ktt/ui/styles .ktt-voice）关掉 touch-action/user-select/touch-callout，避免页面滚动、
 *    文本选中、长按菜单触发 pointercancel；
 *  - pointerdown 时 setPointerCapture，手指滑出按钮后仍能收到 pointerup；
 *  - pointercancel 优雅停止录音，绝不卡在 recording=true；
 *  - onContextMenu 阻止长按弹出上下文菜单。
 * 同时保留键盘 Space/Enter（无障碍）。
 */
export function VoiceButton(props: VoiceButtonProps) {
  const start = () => {
    if (!props.disabled && !props.recording) props.onStart();
  };
  const stop = () => {
    if (!props.disabled && props.recording) props.onStop();
  };
  const releaseCapture = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const element = event.currentTarget;
    try {
      if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
  };
  return (
    <button
      type="button"
      className="ktt-voice"
      data-recording={props.recording ? 'true' : 'false'}
      disabled={props.disabled}
      aria-label={props.recording ? props.recordingLabel : props.label}
      data-testid="voice-button"
      onPointerDown={(event) => {
        event.preventDefault();
        // 捕获指针：手指/鼠标移出按钮后仍能收到 pointerup，避免录音卡住。
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          /* ignore */
        }
        start();
      }}
      onPointerUp={(event) => {
        event.preventDefault();
        releaseCapture(event);
        stop();
      }}
      onPointerCancel={(event) => {
        event.preventDefault();
        releaseCapture(event);
        stop();
      }}
      onPointerLeave={(event) => {
        // 触摸由 pointer capture + pointerup/pointercancel 处理，滑出按钮不打断；
        // 仅鼠标（无 capture 语义依赖）离开时停止，保持原桌面行为。
        if (event.pointerType === 'mouse') stop();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
      }}
      onKeyDown={(event) => {
        if (event.key === ' ' || event.key === 'Enter') {
          event.preventDefault();
          if (props.recording) stop();
          else start();
        }
      }}
      onKeyUp={(event) => {
        if (event.key === ' ' || event.key === 'Enter') {
          event.preventDefault();
          stop();
        }
      }}
    >
      {props.recording ? props.recordingLabel : props.label}
    </button>
  );
}

export interface ChoiceItem {
  id: string;
  title: string;
  subtitle?: string | null;
  priceText?: string | null;
}

export function ChoiceList(props: { items: readonly ChoiceItem[]; onSelect: (id: string) => void }) {
  if (props.items.length === 0) return null;
  return (
    <div className="ktt-choices" data-testid="choice-list">
      {props.items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="ktt-choice"
          data-testid="choice-item"
          onClick={() => props.onSelect(item.id)}
        >
          <span className="ktt-card__title">{item.title}</span>
          {item.subtitle ? <span className="ktt-card__desc">{item.subtitle}</span> : null}
          {item.priceText ? <span className="ktt-choice__price">{item.priceText}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Field(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** password 用于凭据输入：浏览器按密码框处理（遮蔽 + 不自动补全明文）。 */
  type?: 'text' | 'date' | 'number' | 'password' | 'tel';
  min?: string;
  testId?: string;
}) {
  return (
    <label className="ktt-field">
      <span>{props.label}</span>
      <input
        type={props.type ?? 'text'}
        value={props.value}
        min={props.min}
        autoComplete={props.type === 'password' ? 'current-password' : undefined}
        onChange={(event) => props.onChange(event.target.value)}
        data-testid={props.testId}
      />
    </label>
  );
}
