/**
 * @ktt/domain-communication —— ASR/TTS 适配、站内通知、商家任务提醒（ARCH_SPEC §4.1 #14 / Task 19）
 */
export const moduleName = '@ktt/domain-communication' as const;
export const moduleDescription = 'ASR/TTS 适配、站内通知、商家任务提醒；不绑定国外 IM' as const;

export type ModuleName = typeof moduleName;

export { inferLocaleFromText } from './application/realtime-session.ts';
export * from './ports/index.ts';
export * from './domain/audio.ts';
export * from './domain/audio-duration.ts';
export * from './domain/fallback.ts';
export * from './domain/diagnostics.ts';
export * from './ports/realtime.ts';
export * from './application/transcription-service.ts';
export * from './application/realtime-session.ts';
export * from './application/synthesis-service.ts';
export * from './jobs/audio-cleanup.ts';
