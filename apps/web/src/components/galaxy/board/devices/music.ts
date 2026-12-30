export function createPlayer() {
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
  const headphones = context.createGain();
  source.connect(speakers).connect(context.destination);
  source.connect(headphones).connect(context.destination);
  source.start();
  return {
    route(useHeadphones: boolean) {
      speakers.gain.value = useHeadphones ? 0 : 1;
      headphones.gain.value = useHeadphones ? 0.65 : 0;
    },
    play: () => context.resume(),
    pause: () => context.suspend(),
    close: () => context.close(),
  };
}
