#!/usr/bin/env node
/**
 * scripts/eval-xiaoer-grounding.mts —— Grounded Composer 评估（Phase 1 预留）。
 *
 * Phase 1 尚未实现：本脚本先输出明确状态并成功退出，
 * 避免 eval:xiaoer:all 因缺实现而失败；Phase 1 落地后替换为证据校验评估。
 */
const report = {
  kind: 'xiaoer-grounding',
  status: 'not-implemented',
  phase: 1,
  message: 'Grounded Composer 尚未实现（Phase 1）；当前开关 GROUNDED_COMPOSER_MODE=off',
  ranAt: new Date().toISOString(),
};
console.log('[eval:xiaoer:grounding] ' + report.message);
