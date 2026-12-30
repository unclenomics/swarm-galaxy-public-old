import type { AudioOutput } from "../../../../../../../packages/contracts/src/galaxy/board/devices/index";

export interface DeviceAudioPlayer {
  route(output: AudioOutput): void;
  play(): Promise<void>;
  pause(): Promise<void>;
  close(): Promise<void>;
}

export function createPlayer(): DeviceAudioPlayer {
  const context = new AudioContext();
  const loop = context.createBuffer(2, context.sampleRate * 4, context.sampleRate);
  const notes = [220, 330, 440, 494, 392, 330, 294, 247];
  for (let i = 0; i < loop.length; i++) {
    const time = i / context.sampleRate;
    const note = notes[Math.floor(time * 2)]!;
    const tone = Math.sin(2 * Math.PI * note * time) * Math.sin(Math.PI * (time % 0.5) * 2) * 0.09;
    loop.getChannelData(0)[i] = tone;
    loop.getChannelData(1)[i] = tone;
  }
  const source = context.createBufferSource();
  source.buffer = loop;
  source.loop = true;

  const speakers = context.createGain();
  const wired = context.createGain();
  const bluetooth = context.createGain();
  const bluetoothTone = context.createBiquadFilter();
  bluetoothTone.type = "lowpass";
  bluetoothTone.frequency.value = 5200;

  source.connect(speakers).connect(context.destination);
  source.connect(wired).connect(context.destination);
  source.connect(bluetoothTone).connect(bluetooth).connect(context.destination);

  speakers.gain.value = 1;
  wired.gain.value = 0;
  bluetooth.gain.value = 0;
  source.start();

  return {
    route(output: AudioOutput) {
      speakers.gain.value = output === "speakers" ? 1 : 0;
      wired.gain.value = output === "wired" ? 0.72 : 0;
      bluetooth.gain.value = output === "bluetooth" ? 0.62 : 0;
    },
    play: () => context.resume(),
    pause: () => context.suspend(),
    close: () => context.close(),
  };
}
