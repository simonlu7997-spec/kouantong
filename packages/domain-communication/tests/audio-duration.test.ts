/**
 * P2-4：服务端必须能从音频容器/PCM 样本推导真实时长，客户端字段仅作提示。
 */
import { describe, expect, it } from 'vitest';

import { assertValidAudioUpload } from '../src/domain/audio.ts';
import {
  estimateAudioDurationSeconds,
  mp4DurationSeconds,
  observeAudioDuration,
  pcmDurationSeconds,
  wavDurationSeconds,
  webmDurationSeconds,
} from '../src/domain/audio-duration.ts';

function wav(seconds: number): Buffer {
  const sampleRate = 1000;
  const channels = 1;
  const bits = 8;
  const byteRate = (sampleRate * channels * bits) / 8;
  const dataSize = Math.round(byteRate * seconds);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE((channels * bits) / 8, 32);
  buf.writeUInt16LE(bits, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function box(type: string, body: Buffer): Buffer {
  const out = Buffer.alloc(8 + body.length);
  out.writeUInt32BE(8 + body.length, 0);
  out.write(type, 4, 'ascii');
  body.copy(out, 8);
  return out;
}

function mp4(duration: number, timescale: number): Buffer {
  const mvhdBody = Buffer.alloc(100);
  mvhdBody.writeUInt8(0, 0);
  mvhdBody.writeUInt32BE(timescale, 12);
  mvhdBody.writeUInt32BE(duration, 16);
  return box('moov', box('mvhd', mvhdBody));
}

function ebmlId(bytes: number[]): Buffer {
  return Buffer.from(bytes);
}
/** 编码 EBML size（VINT，value 需 >= 1）。 */
function ebmlSize(value: number): Buffer {
  if (value < 0x7f) return Buffer.from([0x80 | value]);
  return Buffer.from([0x40 | (value >> 8), value & 0xff]);
}
function ebmlElement(id: number[], body: Buffer): Buffer {
  return Buffer.concat([ebmlId(id), ebmlSize(body.length), body]);
}
function webm(durationMs: number): Buffer {
  const scale = ebmlElement([0x2a, 0xd7, 0xb1], Buffer.from([0x0f, 0x42, 0x40])); // 1_000_000
  const duration = Buffer.alloc(4);
  duration.writeFloatBE(durationMs, 0);
  const dur = ebmlElement([0x44, 0x89], duration);
  const info = ebmlElement([0x15, 0x49, 0xa9, 0x66], Buffer.concat([scale, dur]));
  const segment = ebmlElement([0x18, 0x53, 0x80, 0x67], info);
  return segment;
}

describe('容器时长推导（P2-4）', () => {
  it('WAV：data/byteRate 得到精确秒数', () => {
    expect(wavDurationSeconds(wav(10))).toBe(10);
    expect(wavDurationSeconds(wav(61))).toBe(61);
    expect(wavDurationSeconds(Buffer.from('not a wav'))).toBeNull();
  });

  it('MP4：moov/mvhd duration/timescale', () => {
    expect(mp4DurationSeconds(mp4(10000, 1000))).toBe(10);
    expect(mp4DurationSeconds(mp4(61000, 1000))).toBe(61);
    expect(mp4DurationSeconds(Buffer.from('nope'))).toBeNull();
  });

  it('WebM：Segment/Info Duration × TimecodeScale', () => {
    expect(webmDurationSeconds(webm(10000))).toBe(10);
    expect(webmDurationSeconds(webm(60000))).toBe(60);
    expect(webmDurationSeconds(Buffer.from([1, 2, 3]))).toBeNull();
  });

  it('裸 PCM：按 rate/channels/bits 换算', () => {
    // 16kHz 单声道 16bit → 32000 B/s；320000 字节 = 10s。
    const pcm = Buffer.alloc(16000 * 2 * 10);
    expect(pcmDurationSeconds(pcm, 'audio/l16;rate=16000;channels=1')).toBe(10);
    expect(pcmDurationSeconds(pcm, 'audio/pcm')).toBeNull();
  });

  it('observeAudioDuration 按 mime 分派', () => {
    expect(observeAudioDuration(wav(5), 'audio/wav')?.seconds).toBe(5);
    expect(observeAudioDuration(wav(5), 'audio/wav')?.source).toBe('wav');
    expect(observeAudioDuration(mp4(5000, 1000), 'audio/mp4')?.source).toBe('mp4');
    expect(observeAudioDuration(webm(5000), 'audio/webm')?.source).toBe('webm');
    expect(observeAudioDuration(Buffer.from('x'), 'audio/mpeg')).toBeNull();
  });

  it('estimateAudioDurationSeconds 对畸形容器不抛错', () => {
    expect(estimateAudioDurationSeconds(Buffer.from([0xff, 0x00]), 'audio/wav')).toBeNull();
    expect(estimateAudioDurationSeconds(Buffer.from('RIFFxxxxWAVE'), 'audio/wav')).toBeNull();
  });
});

describe('时长上限判定（P2-4）', () => {
  it('容器推导 61s → 即使客户端提示为 5s 也拒绝', () => {
    expect(() =>
      assertValidAudioUpload({
        mimeType: 'audio/wav',
        byteLength: 61000,
        durationSeconds: 5,
        derivedDurationSeconds: wavDurationSeconds(wav(61)),
      }),
    ).toThrowError(/60 秒/);
  });

  it('容器推导 10s → 即使客户端提示为 61s 也接受（提示不可信）', () => {
    expect(() =>
      assertValidAudioUpload({
        mimeType: 'audio/wav',
        byteLength: 10000,
        durationSeconds: 61,
        derivedDurationSeconds: wavDurationSeconds(wav(10)),
      }),
    ).not.toThrow();
  });

  it('无法推导时回退客户端提示（既有行为）', () => {
    expect(() =>
      assertValidAudioUpload({ mimeType: 'audio/wav', byteLength: 1024, durationSeconds: 61 }),
    ).toThrowError(/60 秒/);
    expect(() =>
      assertValidAudioUpload({ mimeType: 'audio/wav', byteLength: 1024 }),
    ).not.toThrow();
  });
});
