/**
 * 信号级回归测试：FIR 抗混叠重采样器（审查 P1-9 / 报告的 P1-9 建议）。
 *
 * 目标：用**信号级**指标锁定 48kHz→16kHz 重采样的抗混叠行为，任何移除/弱化 FIR 的回归都会红：
 *   1. 通带保真：1kHz 与 3kHz 正弦经重采样后不得衰减（增益应≈0dB）；
 *   2. 镜像抑制：9/14/20kHz 折叠分量（→7k/2k/4kHz）必须低于给定阈值（用实测值留足余量）；
 *   3. 输出率误差：稳态输出样本数与理论值 (N/ratio) 的误差在容差内（长时长不漂移）。
 *
 * 判据可抓住「抗混叠被移除」：同文件内实现一个**无滤波线性抽取**的对照，其镜像幅度远高于阈值；
 * 若把 PcmResampler 的 FIR 换成线性/直接抽取，第 2 项断言立刻失败。
 *
 * 无新增依赖：正弦生成 + 单频幅度估计（相关法）均为本地实现。
 */
import { describe, expect, it } from 'vitest';
import { PcmResampler } from '../../apps/h5/src/lib/voice-realtime.ts';

const IN_RATE = 48000;
const OUT_RATE = 16000;
const CHUNK = 128; // 模拟 AudioWorklet 每块 128 样本

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

/** 生成单频正弦（幅度 amp），长度 samples。 */
function sine(sampleRate: number, freq: number, samples: number, amp = 0.5): Float32Array {
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i += 1) {
    out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  return out;
}

/**
 * 单频幅度估计（相关法）：用整数个周期截断以抑制泄漏；纯正弦下精度足够。
 * 返回该频率分量的幅度（同一幅度尺度）。
 */
function amplitudeAt(samples: Float32Array, sampleRate: number, freq: number): number {
  const g = gcd(Math.round(freq), sampleRate);
  const period = sampleRate / g;
  const n = Math.floor(samples.length / period) * period;
  if (n <= 0) return 0;
  let re = 0;
  let im = 0;
  for (let i = 0; i < n; i += 1) {
    const t = (2 * Math.PI * freq * i) / sampleRate;
    re += (samples[i] as number) * Math.cos(t);
    im += (samples[i] as number) * Math.sin(t);
  }
  return (2 * Math.hypot(re, im)) / n;
}

function db(amp: number, reference: number): number {
  return 20 * Math.log10((amp + 1e-12) / (reference + 1e-12));
}

/** 用被测重采样器流式处理输入（按 CHUNK 分块，模拟真实采集）。 */
function resampleWith(input: Float32Array, ctor: () => PcmResampler): Float32Array {
  const resampler = ctor();
  const parts: Float32Array[] = [];
  let total = 0;
  for (let offset = 0; offset < input.length; offset += CHUNK) {
    const out = resampler.push(input.subarray(offset, Math.min(offset + CHUNK, input.length)));
    parts.push(out);
    total += out.length;
  }
  const merged = new Float32Array(total);
  let at = 0;
  for (const part of parts) {
    merged.set(part, at);
    at += part.length;
  }
  return merged;
}

/** 对照：无滤波的整数倍线性抽取（模拟「抗混叠被移除」的旧实现）。 */
function linearDecimate(input: Float32Array, ratio: number): Float32Array {
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i += 1) {
    const pos = i * ratio;
    const base = Math.floor(pos);
    const frac = pos - base;
    const a = input[base] as number;
    const b = input[Math.min(base + 1, input.length - 1)] as number;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/** 折叠频率：输入 f 经 16k 输出采样后的镜像基带频率。 */
function aliasFreq(freq: number): number {
  const m = freq % OUT_RATE;
  return m > OUT_RATE / 2 ? OUT_RATE - m : m;
}

const SECONDS = 2;
const N = IN_RATE * SECONDS; // 96000

describe('FIR 抗混叠重采样器 · 信号级回归（P1-9）', () => {
  it('通带保真：1kHz 与 3kHz 增益≈0dB（不得衰减）', () => {
    const rows: Array<{ freq: number; gainDb: number }> = [];
    for (const freq of [1000, 3000]) {
      const input = sine(IN_RATE, freq, N);
      const output = resampleWith(input, () => new PcmResampler(IN_RATE));
      const amp = amplitudeAt(output, OUT_RATE, freq);
      const gainDb = db(amp, 0.5);
      rows.push({ freq, gainDb });
      console.log('[resampler] passband ' + String(freq) + 'Hz gain=' + gainDb.toFixed(3) + 'dB');
      expect(gainDb, '通带 ' + String(freq) + 'Hz 不应过度衰减').toBeGreaterThan(-1.0);
      expect(gainDb, '通带 ' + String(freq) + 'Hz 不应异常增益').toBeLessThan(0.6);
    }
    expect(rows).toHaveLength(2);
  });

  it('镜像抑制：9/14/20kHz 折叠分量显著低于阈值，且明显优于无滤波对照', () => {
    // 实测参考（48k→16k，33 抽头 Hamming sinc，截止 7.2kHz；相对 0.5 输入幅度）：
    //   9kHz→7kHz ≈ -27.7dB，14kHz→2kHz / 20kHz→4kHz 亦远低于阈值。
    // 阈值取实测值再留 ≥7dB 余量；无滤波对照在这些频点≈0dB，能抓住抗混叠被移除。
    const THRESHOLD_DB = -20; // 镜像分量必须 ≤ -20dB
    const NAIVE_MIN_DB = -8; // 对照必须明显更差（> -8dB），证明阈值具备判别力
    const cases = [9000, 14000, 20000];
    for (const freq of cases) {
      const alias = aliasFreq(freq);
      const input = sine(IN_RATE, freq, N);
      const output = resampleWith(input, () => new PcmResampler(IN_RATE));
      const firImageDb = db(amplitudeAt(output, OUT_RATE, alias), 0.5);
      const naiveImageDb = db(amplitudeAt(linearDecimate(input, IN_RATE / OUT_RATE), OUT_RATE, alias), 0.5);
      console.log(
        '[resampler] image ' + String(freq / 1000) + 'kHz→' + String(alias / 1000) + 'kHz fir=' +
          firImageDb.toFixed(2) + 'dB naive=' + naiveImageDb.toFixed(2) + 'dB',
      );
      expect(firImageDb, '镜像 ' + String(freq) + 'Hz 抑制不足').toBeLessThan(THRESHOLD_DB);
      // FIR 必须比无滤波对照显著更好（≥12dB），否则说明抗混叠实际失效。
      expect(naiveImageDb - firImageDb, 'FIR 相对无滤波的抑制提升应 ≥12dB').toBeGreaterThan(12);
      // 判别力自检：若无滤波，镜像必须明显高于阈值（否则阈值无意义）。
      expect(naiveImageDb, '无滤波对照应明显更差（阈值判别力自检）').toBeGreaterThan(NAIVE_MIN_DB);
    }
  });

  it('输出率误差：稳态样本数与理论值误差在容差内（长时长不漂移）', () => {
    const input = sine(IN_RATE, 1000, N);
    const output = resampleWith(input, () => new PcmResampler(IN_RATE));
    const expected = N / (IN_RATE / OUT_RATE);
    const errorRatio = Math.abs(output.length - expected) / expected;
    console.log(
      '[resampler] samples in=' + String(N) + ' out=' + String(output.length) +
        ' expected=' + expected.toFixed(1) + ' error=' + (errorRatio * 100).toFixed(4) + '%',
    );
    // 仅预热/前瞻丢弃常数个样本（~几十个），远小于 1%。
    expect(errorRatio, '输出率误差应 <1%').toBeLessThan(0.01);
  });

  it('长时长（30s）不累计漂移：输出率误差 <0.1%', () => {
    const longN = IN_RATE * 30;
    const input = sine(IN_RATE, 1000, longN);
    const output = resampleWith(input, () => new PcmResampler(IN_RATE));
    const expected = longN / (IN_RATE / OUT_RATE);
    const errorRatio = Math.abs(output.length - expected) / expected;
    console.log(
      '[resampler] 30s out=' + String(output.length) + ' expected=' + expected.toFixed(1) +
        ' error=' + (errorRatio * 100).toFixed(5) + '%',
    );
    expect(errorRatio, '长时长输出率误差应 <0.1%').toBeLessThan(0.001);
  });
});
