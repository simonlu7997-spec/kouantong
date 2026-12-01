/**
 * @ktt/domain-communication / domain / audio-duration —— 从音频容器/样本数推导真实时长（P2-4）。
 *
 * 安全约束：60s 上限必须由服务端从音频本体推导，客户端 durationSeconds 仅作提示，不可信。
 * 零依赖实现，覆盖本项目客户端实际产生的容器与常见 PCM：
 *  - RIFF/WAVE（PCM）：data 字节数 / byteRate；
 *  - ISO-BMFF（audio/mp4、audio/x-m4a）：moov/mvhd 的 duration / timescale；
 *  - Matroska/WebM（audio/webm、audio/ogg 中的 WebM 段）：Segment/Info 的 Duration × TimecodeScale；
 *  - 裸 PCM（audio/pcm、audio/l16）：按 mime 参数 rate/channels 与样本宽度换算。
 * 无法可靠推导时返回 null（调用方回退到客户端提示，并保留大小上限兜底）。
 */

/** 单个 mime 类型解析出的时长结果。 */
export interface AudioDurationObservation {
  seconds: number;
  source: 'wav' | 'mp4' | 'webm' | 'pcm';
}

const MIME_PCM: readonly string[] = ['audio/pcm', 'audio/l16', 'audio/raw'];

function baseMime(mimeType: string): string {
  return mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
}

/** 解析 rate=16000;channels=1;bits=16 之类参数（大小写不敏感）。 */
function mimeParam(mimeType: string, name: string): number | null {
  for (const part of mimeType.split(';').slice(1)) {
    const [rawKey, rawValue] = part.split('=');
    if (!rawKey || rawValue === undefined) continue;
    if (rawKey.trim().toLowerCase() !== name) continue;
    const value = Number(rawValue.trim().replace(/^"|"$/g, ''));
    if (Number.isFinite(value) && value > 0) return value;
  }
  return null;
}

/** RIFF/WAVE：读取 fmt 与 data chunk，用 byteRate 推导时长。 */
export function wavDurationSeconds(buffer: Buffer): number | null {
  if (buffer.length < 44) return null;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return null;
  let offset = 12;
  let byteRate = 0;
  let dataSize: number | null = null;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (chunkId === 'fmt ' && body + 16 <= buffer.length) {
      byteRate = buffer.readUInt32LE(body + 8);
    } else if (chunkId === 'data') {
      dataSize = Math.min(chunkSize, buffer.length - body);
    }
    offset = body + chunkSize + (chunkSize % 2);
  }
  if (byteRate <= 0 || dataSize === null) return null;
  const seconds = dataSize / byteRate;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/** ISO-BMFF：遍历顶层 box 找到 moov，再找 mvhd，返回 duration/timescale。 */
export function mp4DurationSeconds(buffer: Buffer): number | null {
  const moov = findBox(buffer, 0, buffer.length, 'moov');
  if (!moov) return null;
  const mvhd = findBox(buffer, moov.start, moov.end, 'mvhd');
  if (!mvhd) return null;
  const p = mvhd.start;
  if (p + 12 > mvhd.end) return null;
  const version = buffer.readUInt8(p);
  let timescale: number;
  let duration: number;
  if (version === 1) {
    if (p + 28 > mvhd.end) return null;
    timescale = buffer.readUInt32BE(p + 20);
    duration = Number(buffer.readBigUInt64BE(p + 24));
  } else {
    timescale = buffer.readUInt32BE(p + 12);
    duration = buffer.readUInt32BE(p + 16);
  }
  if (timescale <= 0 || !Number.isFinite(duration) || duration <= 0) return null;
  return duration / timescale;
}

/** 在 [from,to) 内查找指定 type 的 box（不递归进入容器 box）。 */
function findBox(buffer: Buffer, from: number, to: number, type: string): { start: number; end: number } | null {
  let offset = from;
  while (offset + 8 <= to) {
    let size = buffer.readUInt32BE(offset);
    const boxType = buffer.toString('ascii', offset + 4, offset + 8);
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > to) return null;
      size = Number(buffer.readBigUInt64BE(offset + 8));
      headerSize = 16;
    } else if (size === 0) {
      size = to - offset;
    }
    if (size < headerSize || offset + size > to) return null;
    if (boxType === type) return { start: offset + headerSize, end: offset + size };
    offset += size;
  }
  return null;
}

/** EBML 变长整数：返回 { value, length }；读越界返回 null。 */
function readVint(buffer: Buffer, offset: number, stripMarker: boolean): { value: number; length: number } | null {
  if (offset >= buffer.length) return null;
  const first = buffer.readUInt8(offset);
  if (first === 0) return null;
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8 || offset + length > buffer.length) return null;
  let value = stripMarker ? first & (mask - 1) : first;
  for (let index = 1; index < length; index += 1) {
    value = value * 256 + buffer.readUInt8(offset + index);
  }
  return { value, length };
}

function readUintBE(buffer: Buffer, from: number, to: number): number {
  let value = 0;
  for (let index = from; index < to && index < from + 8; index += 1) {
    value = value * 256 + buffer.readUInt8(index);
  }
  return value;
}

/** Matroska 容器（需向下递归才能读到 Segment/Info 内的 Duration）。 */
const WEBM_MASTER_IDS = new Set([0x18538067 /* Segment */, 0x1549a966 /* Info */]);

/** Matroska/WebM：递归 Segment/Info，解析 TimecodeScale（0x2AD7B1）与 Duration（0x4489，float）。 */
export function webmDurationSeconds(buffer: Buffer): number | null {
  let timecodeScaleNs = 1_000_000;
  let durationUnits: number | null = null;

  const walk = (from: number, to: number, depth: number): void => {
    if (depth > 6) return;
    let offset = from;
    while (offset < to) {
      const id = readVint(buffer, offset, false);
      if (!id) return;
      const size = readVint(buffer, offset + id.length, true);
      if (!size) return;
      const body = offset + id.length + size.length;
      const end = Math.min(to, body + size.value);
      if (id.value === 0x2ad7b1 && end - body >= 1) {
        timecodeScaleNs = readUintBE(buffer, body, end);
      } else if (id.value === 0x4489 && end - body >= 4) {
        durationUnits = end - body >= 8 ? buffer.readDoubleBE(body) : buffer.readFloatBE(body);
      } else if (WEBM_MASTER_IDS.has(id.value)) {
        walk(body, end, depth + 1);
      }
      offset = end;
    }
  };

  walk(0, buffer.length, 0);
  if (durationUnits === null || !Number.isFinite(durationUnits) || durationUnits <= 0) return null;
  return (durationUnits * timecodeScaleNs) / 1e9;
}

/** 裸 PCM：字节数 / (rate × channels × 样本字节数)。 */
export function pcmDurationSeconds(buffer: Buffer, mimeType: string): number | null {
  const rate = mimeParam(mimeType, 'rate');
  const channels = mimeParam(mimeType, 'channels') ?? 1;
  if (!rate || !channels) return null;
  const bits = mimeParam(mimeType, 'bits') ?? 16;
  const bytesPerFrame = channels * (bits / 8);
  if (bytesPerFrame <= 0) return null;
  const seconds = buffer.length / (rate * bytesPerFrame);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/**
 * 时长推导入口：返回容器/PCM 推导的秒数（可信），无法推导时返回 null。
 * 客户端字段不参与本函数，仅作提示。
 */
export function observeAudioDuration(audio: Buffer, mimeType: string): AudioDurationObservation | null {
  const mime = baseMime(mimeType);
  try {
    if (mime === 'audio/wav' || mime === 'audio/x-wav' || mime === 'audio/wave') {
      const seconds = wavDurationSeconds(audio);
      return seconds === null ? null : { seconds, source: 'wav' };
    }
    if (mime === 'audio/mp4' || mime === 'audio/x-m4a' || mime === 'audio/aac') {
      const seconds = mp4DurationSeconds(audio);
      return seconds === null ? null : { seconds, source: 'mp4' };
    }
    if (mime === 'audio/webm' || mime === 'audio/ogg') {
      const seconds = webmDurationSeconds(audio);
      return seconds === null ? null : { seconds, source: 'webm' };
    }
    if (MIME_PCM.includes(mime)) {
      const seconds = pcmDurationSeconds(audio, mimeType);
      return seconds === null ? null : { seconds, source: 'pcm' };
    }
  } catch {
    return null;
  }
  return null;
}

/** 便捷包装：只取秒数。 */
export function estimateAudioDurationSeconds(audio: Buffer, mimeType: string): number | null {
  return observeAudioDuration(audio, mimeType)?.seconds ?? null;
}
