/* global AudioWorkletProcessor, registerProcessor */
/**
 * PCM 采集 AudioWorklet（Task 25 / §7.9：16kHz/16bit/PCM/单声道）。
 * 仅把麦克风 Float32 帧转发给主线程；重采样与 Int16 转换在主线程完成。
 * 不使用已废弃的 ScriptProcessorNode。
 */
class KttPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._stopped = false;
    this.port.onmessage = (event) => {
      if (event.data && event.data.type === 'stop') this._stopped = true;
    };
  }

  process(inputs) {
    const input = inputs[0];
    const channel = input && input[0];
    if (channel && channel.length > 0 && !this._stopped) {
      this.port.postMessage(channel.slice(0));
    }
    return !this._stopped;
  }
}

registerProcessor('ktt-pcm-capture', KttPcmCaptureProcessor);
