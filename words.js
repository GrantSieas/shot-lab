// Turns measures into plain words: what happened, what was different, and one thing to try.
// The numbers stay available underneath. Nothing here claims a cause.
import { METRICS, compare, mean, sd, MIN_PER_GROUP } from './analysis.js';
import { formAdvice } from './evidence.js';

// [what a viewer would see when the value is higher, and when it is lower, the moment that shows it]
const SEEN = {
  kneeDip: ['bent your knees less', 'sat deeper into your legs', 'dip'],
  elbowSet: ['held the ball further out before pushing', 'tucked the ball in closer before pushing', 'set'],
  elbowExt: ['finished with a straighter arm', 'finished with a more bent arm', 'release'],
  armElev: ['finished with your arm higher', 'finished with your arm lower', 'release'],
  trunkLean: ['leaned more toward the basket', 'leaned less toward the basket', 'release'],
  releaseHeight: ['let the ball go higher', 'let the ball go lower', 'release'],
  releaseAngle: ['sent the ball up more steeply', 'sent the ball out flatter', 'release'],
  entryAngle: ['dropped the ball in more steeply', 'brought the ball in flatter', 'release'],
  arcPeak: ['put more height on the ball', 'kept the ball lower', 'release'],
  dipToRelease: ['took longer from dip to release', 'went quicker from dip to release', 'release'],
  drift: ['drifted further toward the basket', 'drifted less toward the basket', 'release'],
  followHold: ['held your follow-through longer', 'dropped your hand sooner', 'release'],
  elbowFlare: ['let your elbow stick out more', 'kept your elbow in more', 'set'],
  wristOffset: ['let go further out from your head', 'let go closer to your head', 'release'],
  sideLean: ['leaned more to your shooting side', 'leaned less to your shooting side', 'release'],
  shoulderTilt: ['lifted your shooting shoulder more', 'kept your shoulders more level', 'release'],
  stance: ['stood wider', 'stood narrower', 'dip'],
  sideDrift: ['drifted more to your shooting side', 'drifted less to your shooting side', 'release'],
};
export const seen = (key, higher) => SEEN[key][higher ? 0 : 1];
export const moment = (key) => SEEN[key]?.[2] ?? 'release';

// Where the ball came down, in balls rather than centimetres. A ball is 24 cm across, and the
// estimate is good to 5 to 10 cm, so finer words would pretend to know more than it does.
export function landed(metres) {
  const far = Math.abs(metres), way = metres > 0 ? 'long' : 'short';
  if (far < 0.05) return { short: 'Centre', say: 'It came down in the middle of the rim.' };
  const size = far < 0.1 ? 'just a touch' : far < 0.18 ? 'about half a ball' : far < 0.32 ? 'about one ball' : 'more than a ball';
  return { short: way === 'long' ? 'Long' : 'Short', size, say: `It came down ${size} ${way} of the middle.` };
}
// The bands are this app's own. Below about 40° the rim looks narrow to the ball.
export function arc(degrees) {
  return degrees < 40 ? { short: 'Flat', say: 'It came in flat, which gives the ball less room to drop in.' }
    : degrees <= 52 ? { short: 'Medium', say: 'The arc was a comfortable height.' }
      : { short: 'High', say: 'It had a high arc and dropped in steeply.' };
}

const list = (parts) => parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
const num = Number.isFinite;

// One shot, against your own saved makes of the same kind. Returns short sentences.
export function readShot({ result, flight, metrics, view, makes }) {
  const happened = flight ? [landed(flight.landing).say, arc(flight.entry).say] : [];
  if (makes.length < MIN_PER_GROUP) return { happened, body: '', note: `Once you have ${MIN_PER_GROUP} saved makes from this kind of shot, this will also say what you did differently from them. You have ${makes.length}.` };
  const odd = METRICS[view].filter((d) => !d.rough && num(metrics[d.key])).map((d) => {
    const own = makes.map((m) => m.metrics[d.key]).filter(num), spread = sd(own);
    return own.length >= MIN_PER_GROUP && spread ? { key: d.key, z: (metrics[d.key] - mean(own)) / spread } : null;
  }).filter((x) => x && Math.abs(x.z) > 2).sort((a, b) => Math.abs(b.z) - Math.abs(a.z)).slice(0, 2);
  if (!odd.length) return { happened, body: 'Your body did what it does on your makes.', note: result === 'miss' ? 'So there is nothing to fix from this one. Good shooters miss too.' : '' };
  return { happened, key: odd[0].key, body: `Compared with your usual makes, you ${list(odd.map((x) => seen(x.key, x.z > 0)))}.`, note: 'One shot can be a one-off. It matters if it keeps happening.' };
}

// The chance of a split at least this uneven if long and short were equally likely.
export function splitChance(k, n) {
  let ways = 1, sum = 0; const most = Math.max(k, n - k);
  for (let i = 0; i <= n; i++) { if (i >= most) sum += ways; ways = ways * (n - i) / (i + 1); }
  return Math.min(1, 2 * sum / 2 ** n);
}
const oneIn = (p) => p < 0.001 ? 'less than 1 time in 1,000' : `about 1 time in ${Math.round(1 / p)}`;
const SURE = 0.025; // two questions are asked each time, so each gets half of the usual 5%
const MIN_TRACED = 7; // fewer misses than this can never be clear enough

// The whole session in one thing to work on. `today` are its marked shots, `saved` earlier ones
// of the same kind, both with metrics; landing is in cm.
export function readSession({ today, saved, view }) {
  const misses = today.filter((s) => s.result === 'miss'), landings = misses.map((s) => s.metrics.landing).filter(num);
  const long = landings.filter((x) => x > 0).length, n = landings.length, k = Math.max(long, n - long), p = n ? splitChance(k, n) : 1;
  if (n >= MIN_TRACED && p < SURE) {
    const way = long === k ? 'long' : 'short';
    return { key: 'miss', dir: way, head: `Your misses went ${way}`, body: `${k} of ${n} came down ${way === 'long' ? 'past' : 'before'} the middle of the rim.`,
      cue: way === 'long' ? 'Soften the finish. Picture the ball dropping just over the front of the rim.' : 'Let your legs do more. Picture the ball dropping onto the back half of the rim.',
      sure: `If long and short were equally likely, a split this uneven would turn up ${oneIn(p)}. It shows where your misses went, not why. The tip is coaching sense, not a research finding.` };
  }
  const all = [...saved, ...today], rows = compare(all, view), made = all.filter((s) => s.result === 'make').length, missed = all.filter((s) => s.result === 'miss').length;
  const found = rows.filter((r) => r.testable && r.p < SURE).sort((a, b) => Math.abs(b.g) - Math.abs(a.g))[0];
  if (found) {
    const higher = mean(found.makes) > mean(found.misses), advice = formAdvice(found.def.key, higher);
    return { key: found.def.key, head: `On your makes, you ${seen(found.def.key, higher)}`, body: `That is what most separates your ${found.makes.length} makes from your ${found.misses.length} misses on this kind of shot.`, cue: advice.text, source: advice.source,
      sure: `A gap like this would turn up by chance ${oneIn(found.p)}, allowing for all the things measured. It went along with making shots, which does not prove it caused them. Research on it: ${advice.strength[0].toLowerCase()}${advice.strength.slice(1)}` };
  }
  const wait = [];
  if (made < MIN_PER_GROUP || missed < MIN_PER_GROUP) wait.push(`${MIN_PER_GROUP} makes and ${MIN_PER_GROUP} misses of this shot, to compare them (you have ${made} and ${missed})`);
  if (view === 'side' && n < MIN_TRACED) wait.push(`${MIN_TRACED} traced misses in one session, to see if they lean long or short (today had ${n})`);
  return { key: null, head: 'Nothing to change yet', body: wait.length ? 'There are not enough shots to say anything fair.' : 'Your makes and misses looked alike today. The difference was probably aim, touch or luck, which a camera cannot see.',
    cue: 'Keep your eyes on the rim and shoot the same way.', sure: wait.length ? `What helps most is ${list(wait)}.` : 'No clear difference does not mean there is none. More shots make small differences easier to see.' };
}
