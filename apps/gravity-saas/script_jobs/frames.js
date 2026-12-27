// Original blocking sketches for the fictional harbour script. Never presented as captured media.
const scenes = [
  "dusk_approach",
  "signal_lantern",
  "through_the_pass",
  "harbour_turn",
  "first_light",
  "home_port",
];
const palettes = [
  ["#ffa579", "#ffd8a3", "#ad6263", "#61435a", "#262d41"],
  ["#b95e58", "#ffce83", "#813f4a", "#552f45", "#271f33"],
  ["#87bdba", "#fff3c8", "#407c82", "#275561", "#112e3a"],
  ["#83a6c1", "#cce7da", "#4f7288", "#27455f", "#162f45"],
  ["#e6b380", "#fff3c4", "#b37960", "#845254", "#4d3442"],
  ["#9caca4", "#fae6bf", "#638380", "#345554", "#1b3741"],
];

export function frame(shot) {
  const scene = scenes.indexOf(shot.input.scenario);
  const [sky, sun, haze, rock, ink] = palettes[scene] || palettes[2];
  const camera = shot.edit.camera.toLowerCase();
  const zoom = camera.includes("close") ? 1.8 : camera.includes("medium") ? 1.28 : 1;
  const x = scene % 2 === 0 ? 420 : 212;
  const y = 143;
  const boat = scene === 2 ? 303 : scene === 5 ? 420 : 174;
  const sea = Array.from(
    { length: 52 },
    (_, i) =>
      '<path d="M' +
      ((239 * i) % 640) +
      " " +
      (222 + ((i * 19) % 79)) +
      "h" +
      (8 + ((i * 11) % 56)) +
      '"/>',
  ).join("");
  const sceneArt = `<g transform="translate(${x} ${y}) scale(${zoom}) translate(${-x} ${-y})">
    <path fill="${sky}" d="M0 0H640V320H0Z"/>
    <circle cx="${x - 95}" cy="141" r="73" fill="${sun}"/>
    <path fill="${sun}" opacity=".62" d="M0 65h90l13 5h73l12 4H0ZM427 100l92-6 20-8h101v14zM191 41h43l15 4h76l9 3H172Z"/>
    <path fill="${haze}" d="M0 122l48-18 45 22 31 2 46 42 37 3 40 20 66-30 20 4 75-41 40 10 40-27 45 17 23-9 46-35 38-4v150H0Z"/>
    <path fill="${rock}" d="M0 127l82 26 42 1 49 46 60 14h118l45-18 42-31 36-6 29-15 44 3 93-32v126H0Z"/>
    <path fill="${haze}" d="M0 217H640V320H0Z"/>
    <g stroke="${sun}" stroke-width="1.7" opacity=".55">${sea}</g>
    <path fill="${sun}" opacity=".7" transform="translate(${x - 94},217)" d="M-75 0H76L45 4H-28L31 9H-51L-14 12H38L-5 17H42L-19 20H18L-7 25H-34L-6 30H30L-18 32H10L6 38H-16L-28 26L-39 18Z"/>
    <g transform="translate(${x} 0)">
      <path d="M-6 104L-217 45V117Z" fill="${sun}" opacity=".52"/>
      <path fill="${ink}" d="M-90 217l44-39 54-6 49-20 26 3 17 13 40-15 52-22 48 15 43 35 191 72-162-23h-90l-41-9-65 1-50-6-30 4-63-5Z"/>
      <path fill="${rock}" d="M-57 196l17-15 49-6 38-16-32 25-24-2-14 10ZM27 203l33-35 15-4 10 1-24 9-11 14Z"/>
      <path fill="${ink}" d="M-18 184l8-69h-7v-6h5V98l-3-1L-1 86v-8h2v8l14 11-3 1v11h5v6h-7l9 68Z"/>
      <path fill="${sun}" d="M-8 117h6l-3 63h-11ZM-9 99H9v9H-9Z"/>
      <path fill="${ink}" d="M-11 136h15v9h-16ZM13 160l24-16 18 13v16H13Z"/>
      <path fill="${sun}" d="M24 159h5v6h-5Zm10 0h5v6h-5Z"/>
    </g>
    <g transform="translate(${boat} 248)" fill="${ink}">
      <path d="M-45 0l83 1-17 11h-53zM-3-4v-79h3v79ZM-8-69l-32 60h32ZM4-61L32-8H4Z"/>
      <path d="M-11-58L-33-14H-12Z" fill="${sun}"/>
      <path d="M-62 14H46l-19 3H-5L16 21h-45l21-3Z"/>
    </g>
    <g fill="none" stroke="${ink}" stroke-width="2.2"><path d="M80 87q11-2 16 5 4-9 13-10M113 67q7 0 12 5 3-8 12-9M348 65q8-1 12 6 1-7 11-10"/></g>
    <path fill="${ink}" d="M0 161l52 18 33 28 11 5 15 20H0ZM640 190L574 223 500 240 486 250 640 240Z"/>
  </g>`;
  const guide = `<path fill="#223b3b" d="M0 0h640v320H0z"/>
    <path d="M213 0v320M427 0v320M0 107h640M0 213h640" stroke="#53716d" stroke-dasharray="5 6"/>
    <g transform="translate(320 160) scale(${zoom})"><circle cy="-24" r="28" fill="#92b9a9"/>
    <path fill="#638a7e" d="M-61 59q0-50 61-50t61 50Z"/></g>`;
  return `<svg viewBox="0 0 640 320" aria-hidden="true" focusable="false">
    ${scene < 0 ? guide : sceneArt}
    <path fill="none" stroke="white" stroke-width="1.7" opacity=".75" d="M20 44V20h26M594 20h26v24M20 276v24h26M594 300h26v-24"/>
  </svg>`;
}
