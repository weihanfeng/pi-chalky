// The microphone as voice.js streams it: an AudioWorklet (audioWorklet.addModule("/voice/mic.js")) that turns its
// input into 16 kHz mono 16-bit PCM in 50 ms frames, each posted with its loudness (RMS, 0 to 1) for the page to show.
// Down to 16 kHz by averaging the input samples that fall in each output sample (keeps the high pitches from folding
// back into the speech, which plain dropping would).
const RATE = 16000, FRAME = 800;

class Mic extends AudioWorkletProcessor {
  step = sampleRate / RATE; pos = 0; sum = 0; count = 0;
  frame = new Int16Array(FRAME); n = 0; energy = 0;

  process([input]) {
    const samples = input[0];
    if (!samples) return true;
    for (const x of samples) {
      this.sum += x; this.count++;
      if (++this.pos < this.step) continue;
      this.pos -= this.step;
      const y = Math.max(-1, Math.min(1, this.sum / this.count));
      this.sum = 0; this.count = 0;
      this.energy += y * y;
      this.frame[this.n++] = y * 32767;
      if (this.n === FRAME) {
        this.port.postMessage({ pcm: this.frame.buffer, level: Math.sqrt(this.energy / FRAME) }, [this.frame.buffer]);
        this.frame = new Int16Array(FRAME); this.n = 0; this.energy = 0;
      }
    }
    return true;
  }
}

registerProcessor("mic", Mic);
