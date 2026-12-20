declare const registerProcessor: (name: string, processor: unknown) => void;
declare const AudioWorkletProcessor: new () => { readonly port: MessagePort };

const BLOCK = 1_600; // 100 ms à 16 kHz

/** Mélange les canaux en mono et envoie des blocs PCM 16 bits. */
class Pcm extends AudioWorkletProcessor {
  private block = new Int16Array(BLOCK);
  private filled = 0;

  process([channels]: Float32Array[][]): boolean {
    const length = channels?.[0]?.length ?? 0;
    for (let i = 0; i < length; i += 1) {
      let sum = 0;
      for (const channel of channels!) sum += channel[i] ?? 0;
      const sample = Math.max(-1, Math.min(1, sum / channels!.length));
      this.block[this.filled++] = sample * 32_767;
      if (this.filled === BLOCK) {
        this.port.postMessage(this.block.buffer, [this.block.buffer]);
        this.block = new Int16Array(BLOCK);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('pcm', Pcm);
