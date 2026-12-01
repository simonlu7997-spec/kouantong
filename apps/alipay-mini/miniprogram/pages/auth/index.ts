/**
 * pages/auth —— 支付宝授权登录页
 */
import { createTranslator } from '@ktt/i18n';
import type { KttApp } from '../../services/index';

interface AuthData {
  title: string;
  desc: string;
  loginLabel: string;
  loading: boolean;
  error: string;
  loggedIn: boolean;
  visitorId: string;
}

interface AuthPage {
  data: AuthData;
  onLoad(): void;
  onLogin(): void;
}

Page<AuthPage>({
  data: { title: '', desc: '', loginLabel: '', loading: false, error: '', loggedIn: false, visitorId: '' },
  onLoad() {
    const app = getApp<KttApp>();
    const t = createTranslator(app.services.store.getLocale());
    const session = app.services.auth.current();
    this.setData({
      title: t('mini.auth.title'),
      desc: t('mini.auth.desc'),
      loginLabel: t('mini.auth.login'),
      loggedIn: Boolean(session),
      visitorId: session?.visitorId ?? '',
    });
  },
  onLogin() {
    const app = getApp<KttApp>();
    const locale = app.services.store.getLocale();
    const t = createTranslator(locale);
    this.setData({ loading: true, error: '' });
    app.services.auth
      .ensure(locale)
      .then((session) => {
        this.setData({ loading: false, loggedIn: true, visitorId: session.visitorId });
        app.services.host.redirectTo('pages/orders/index');
      })
      .catch(() => {
        this.setData({ loading: false, error: t('mini.auth.failed') });
      });
  },
});
