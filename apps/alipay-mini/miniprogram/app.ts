/**
 * @ktt/alipay-mini —— 支付宝小程序入口（原生 TS，ARCH_SPEC §3）
 * 服务单例在启动时装配，页面经 getApp<KttApp>().services 获取。
 */
import { MINI_APP_NAME } from './config';
import { createServices } from './services/index';

const services = createServices();

App({
  onLaunch(): void {
    // 预留：读取启动参数、按需预授权。
  },
  services,
  globalData: {
    appName: MINI_APP_NAME,
  },
});
