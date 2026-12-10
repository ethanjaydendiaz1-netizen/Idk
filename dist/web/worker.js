// Runs the match off the page's thread so the AI's planning never stalls
// drawing. Messages in: {type:'start', opts} | {type:'input', input:{drive,turn,hold}} | {type:'fire'} |
// {type:'pause', paused} | {type:'thoughts', on}. Out: snapshots.
import { Match } from './engine.js';

let match = null, input = {}, paused = false, thoughts = false, fire = false, speed = 1;
let last = 0, acc = 0, timer = 0;
const DT = 1000 / 60;

function loop() {
  const now = performance.now();
  acc += Math.min(now - last, 100); last = now;
  if (match && !paused) {
    let n = 0;
    // Never build a backlog: if the AIs cannot keep up, the game slows down
    // smoothly instead of freezing to catch up in bursts.
    if (acc > 3 * DT / speed) acc = 3 * DT / speed;
    const t0 = performance.now();
    while (acc >= DT / speed && n < 4 * speed && (n === 0 || performance.now() - t0 < 12)) {
      // a tap of the fire key counts once even if it was released between ticks
      const t = match.world.tanks[0], gatling = t.weapon && t.weapon.type === 'gatling';
      match.step({ drive: input.drive, turn: input.turn, fire: fire || (input.hold && gatling) });
      fire = false; acc -= DT / speed; n++;
    }
    if (n) postMessage(match.snapshot(thoughts));
  } else acc = 0;
  timer = setTimeout(loop, 4);
}

onmessage = (e) => {
  const m = e.data;
  if (m.type === 'start') { match = new Match(m.opts); paused = false; last = performance.now(); acc = 0; postMessage(match.snapshot(thoughts)); if (!timer) loop(); }
  else if (m.type === 'input') input = m.input;
  else if (m.type === 'fire') fire = true;
  else if (m.type === 'pause') paused = m.paused;
  else if (m.type === 'thoughts') thoughts = m.on;
  else if (m.type === 'speed') speed = m.speed;
};
