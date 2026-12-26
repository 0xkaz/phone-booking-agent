const TARGET_RATE = 16000;
const CHUNK = 640; // 40 ms

/** Turns microphone sound into 16 kHz, 16-bit mono chunks. */
class Microphone extends AudioWorkletProcessor {
  chunk = new Int16Array(CHUNK);
  filled = 0;
  sum = 0;
  count = 0;
  phase = 0;

  process([input]) {
    // With no input yet, silence keeps the line alive.
    const samples = input[0] ?? new Float32Array(128);
    for (const sample of samples) {
      // Averaging the samples that fall into one output sample also softens aliasing.
      this.sum += sample;
      this.count++;
      this.phase += TARGET_RATE;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      const value = Math.max(-1, Math.min(1, this.sum / this.count));
      this.sum = 0;
      this.count = 0;
      this.chunk[this.filled++] = value * 32767;
      if (this.filled === CHUNK) {
        this.port.postMessage(this.chunk.buffer, [this.chunk.buffer]);
        this.chunk = new Int16Array(CHUNK);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor("microphone", Microphone);
