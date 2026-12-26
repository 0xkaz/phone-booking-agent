const RATE = 24000;
const REPORT_EVERY = 0.25;
const FADE = 0.03;

/**
 * Plays numbered outputs one after another and reports how much of each was
 * heard, so that the agent knows what the caller missed when interrupted.
 */
export class Speaker {
  /** Outputs in playing order. Only the first one has sound scheduled. */
  #queue = [];
  #timer;

  /** @param report called with (output, seconds, done) */
  constructor(context, report) {
    this.context = context;
    this.report = report;
    this.#timer = setInterval(() => this.#tick(), 20);
  }

  play(output, bytes) {
    const samples = new Int16Array(bytes);
    if (samples.length === 0) return;
    const buffer = this.context.createBuffer(1, samples.length, RATE);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] / 32768;
    this.#entry(output).waiting.push(buffer);
    this.#tick();
  }

  finish(output) {
    this.#entry(output).finished = true;
    this.#tick();
  }

  clear(output) {
    const entry = this.#queue.find((e) => e.output === output);
    if (!entry) return;
    const now = this.context.currentTime;
    entry.gain?.gain.setTargetAtTime(0, now, FADE / 4);
    for (const { source } of entry.scheduled) source.stop(now + FADE);
    this.#queue.splice(this.#queue.indexOf(entry), 1);
    this.report(output, this.#heard(entry), true);
    this.#tick();
  }

  close() {
    clearInterval(this.#timer);
    this.#queue = [];
  }

  #entry(output) {
    let entry = this.#queue.find((e) => e.output === output);
    if (!entry) {
      entry = { output, waiting: [], scheduled: [], endsAt: 0, finished: false, gain: null, reportedAt: 0 };
      this.#queue.push(entry);
    }
    return entry;
  }

  #tick() {
    const entry = this.#queue[0];
    if (!entry) return;
    const now = this.context.currentTime;
    if (!entry.gain) {
      entry.gain = this.context.createGain();
      entry.gain.connect(this.context.destination);
    }
    for (const buffer of entry.waiting.splice(0)) {
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(entry.gain);
      // A small lead hides uneven arrival at the start and after a gap.
      const startsAt = entry.endsAt > now ? entry.endsAt : now + 0.06;
      source.start(startsAt);
      entry.endsAt = startsAt + buffer.duration;
      entry.scheduled.push({ source, startsAt, duration: buffer.duration });
    }
    if (entry.finished && now >= entry.endsAt) {
      this.#queue.shift();
      this.report(entry.output, this.#heard(entry), true);
      this.#tick();
    } else if (now - entry.reportedAt >= REPORT_EVERY && entry.scheduled.length > 0) {
      entry.reportedAt = now;
      this.report(entry.output, this.#heard(entry), false);
    }
  }

  #heard(entry) {
    const now = this.context.currentTime;
    return entry.scheduled.reduce((sum, s) => sum + Math.min(Math.max(now - s.startsAt, 0), s.duration), 0);
  }
}

/** The tone a caller hears until the call is answered. Returns a function that stops it. */
export function ringback(context) {
  const tone = context.createOscillator();
  const gain = context.createGain();
  tone.frequency.value = 400;
  gain.gain.value = 0;
  tone.connect(gain).connect(context.destination);
  tone.start();
  const ring = () => {
    const now = context.currentTime;
    gain.gain.setTargetAtTime(0.06, now, 0.01);
    gain.gain.setTargetAtTime(0, now + 1, 0.01);
  };
  ring();
  const timer = setInterval(ring, 3000);
  return () => {
    clearInterval(timer);
    tone.stop();
  };
}
