/**
 * @ktt/h5 / lib / voice —— 浏览器录音封装（MediaRecorder）。
 * 语音优先：录音 → 上传 §7.3 /voice/transcriptions → 低置信度确认 / ASR 失败文本兜底。
 */
export const MAX_RECORDING_MS = 60_000;

export function isRecordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

export interface RecordingResult {
  blob: Blob;
  mimeType: string;
  durationMs: number;
}

function pickMimeType(): string {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
  for (const candidate of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return '';
}

export class VoiceRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: BlobPart[] = [];
  private stream: MediaStream | null = null;
  /** 流是否由本录音器创建（false = 外部共享，cleanup 不得 stop 其 tracks）。 */
  private ownsStream = true;
  private startedAt = 0;

  /**
   * @param stream 可选：复用调用方已有的 MediaStream（与实时语音通道共享），
   *   避免第二次 getUserMedia —— 移动端重复获取麦克风会互相抢占/重复授权，
   *   还可能让 MediaRecorder 录到静音。传入时本录音器不拥有该流。
   */
  async start(stream?: MediaStream): Promise<void> {
    if (!isRecordingSupported()) throw new Error('recording_unsupported');
    if (stream) {
      this.stream = stream;
      this.ownsStream = false;
    } else {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.ownsStream = true;
    }
    const mimeType = pickMimeType();
    const recorder = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
    this.chunks = [];
    recorder.addEventListener('dataavailable', (event) => {
      if (event.data.size > 0) this.chunks.push(event.data);
    });
    this.recorder = recorder;
    this.startedAt = Date.now();
    recorder.start();
  }

  /** 供实时语音通道复用同一个 MediaStream（避免二次 getUserMedia）。 */
  getStream(): MediaStream | null {
    return this.stream;
  }

  async stop(): Promise<RecordingResult | null> {
    const recorder = this.recorder;
    if (!recorder) return null;
    const result = await new Promise<RecordingResult | null>((resolve) => {
      recorder.addEventListener('stop', () => {
        const mimeType = recorder.mimeType || 'audio/webm';
        const blob = new Blob(this.chunks, { type: mimeType });
        resolve({ blob, mimeType, durationMs: Date.now() - this.startedAt });
      });
      recorder.stop();
    });
    this.cleanup();
    return result;
  }

  cancel(): void {
    try {
      this.recorder?.stop();
    } catch {
      /* ignore */
    }
    this.cleanup();
  }

  private cleanup(): void {
    // 外部共享的流由提供方负责停止，避免把实时通道的采集一起关掉。
    if (this.ownsStream) this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.recorder = null;
  }
}
