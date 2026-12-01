/**
 * @ktt/h5 / components / TabBar —— 设计稿底部五宫格导航（首页 / 吃住 / 小二哥 / 代搜 / 出行）。
 * 纯导航：不承载任何业务状态，点击只做路由跳转或聚焦既有输入框。
 */
import { useNavigate } from 'react-router-dom';
import { useLocale } from '../lib/i18n.ts';
import { Icon, type IconName } from './Icon.tsx';

export type TabKey = 'home' | 'stay' | 'chat' | 'shop' | 'ride';

export function TabBar(props: { active: TabKey | null }) {
  const navigate = useNavigate();
  const { t } = useLocale();
  const items: Array<{ key: TabKey; icon: IconName; label: string; to: string; focusChat?: boolean }> = [
    { key: 'home', icon: 'home', label: t('nav.home'), to: '/' },
    { key: 'stay', icon: 'stay', label: t('nav.stay'), to: '/stay' },
    { key: 'chat', icon: 'agent', label: t('nav.assistant'), to: '/chat', focusChat: true },
    { key: 'shop', icon: 'search', label: t('nav.shop'), to: '/shop' },
    { key: 'ride', icon: 'ride', label: t('nav.ride'), to: '/ride' },
  ];
  return (
    <nav className="tabbar" aria-label={t('nav.home')} data-testid="tabbar">
      <div className="tab-pill">
        {items.map((item) => {
          const active = item.key === props.active;
          return (
            <button
              key={item.key}
              type="button"
              className={active ? 'tab is-active' : 'tab'}
              data-tab={item.key}
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                // 2026-11-26：进入小二哥页不再自动聚焦输入框。
                // 自动 focus 会立刻弹出软键盘，页面被压缩、观感差；改为用户点输入框再聚焦。
                navigate(item.to);
              }}
            >
              <Icon name={item.icon} size={18} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
