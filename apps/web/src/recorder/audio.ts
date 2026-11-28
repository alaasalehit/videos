/**
 * Mic processing: browser noise suppression / echo cancellation / AGC (requested in
 * getUserMedia), then Web Audio gain -> compressor. Exposes a level meter.
 */
export class AudioChain {
  readonly ctx: AudioContext;
  private source: MediaStreamAudioSourceNode;
  private gain: GainNode;
  private compressor: DynamicsCompressorNode;
  private analyser: AnalyserNode;
  private dest: MediaStreamAudioDestinationNode;
  private buf: Float32Array<ArrayBuffer>;

  constructor(stream: MediaStream) {
    this.ctx = new AudioContext();
    this.source = this.ctx.createMediaStreamSource(stream);
    this.gain = this.ctx.createGain();
    this.compressor = this.ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -24;
    this.compressor.knee.value = 20;
    this.compressor.ratio.value = 4;
    this.compressor.attack.value = 0.005;
    this.compressor.release.value = 0.2;
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.buf = new Float32Array(this.analyser.fftSize);
    this.dest = this.ctx.createMediaStreamDestination();
    this.source.connect(this.gain).connect(this.compressor);
    this.compressor.connect(this.analyser);
    this.compressor.connect(this.dest);
  }

  get track(): MediaStreamTrack | undefined {
    return this.dest.stream.getAudioTracks()[0];
  }

  setGain(v: number) {
    this.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  async resume() {
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }

  /** RMS level mapped to 0..1 (roughly -60 dB .. 0 dB). */
  level(): number {
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (const s of this.buf) sum += s * s;
    const rms = Math.sqrt(sum / this.buf.length);
    const db = 20 * Math.log10(rms || 1e-8);
    return Math.min(1, Math.max(0, (db + 60) / 60));
  }

  close() {
    this.source.disconnect();
    void this.ctx.close();
  }
}
