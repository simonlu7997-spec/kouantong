/**
 * @ktt/h5 / components / Toast —— 轻提示（重构 v2 §7.24：Toast 不得伪装提交成功）。
 */
import { useEffect, useState } from 'react';

let toastId = 0;
const listeners = new Set<(msg: string | null) => void>();

export function toast(message: string): void {
  for (const listener of listeners) listener(message);
}

export function ToastHost(): React.ReactElement | null {
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    const listener = (msg: string | null): void => setMessage(msg);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  useEffect(() => {
    if (message === null) return;
    const timer = window.setTimeout(() => setMessage(null), 1900);
    return () => window.clearTimeout(timer);
  }, [message]);
  if (message === null) return null;
  toastId += 1;
  return (
    <div className="toast is-show" role="status" data-testid="toast" key={toastId}>
      {message}
    </div>
  );
}
