// What the feedback leans on. Reviewed December 2026. To update: change the text, source
// and strength together. Strength describes the research, not how clear your own data is.
const PMC = (id) => `https://pmc.ncbi.nlm.nih.gov/articles/${id}/`;
export const SOURCES = {
  fatigue: { name: 'Li et al., 2025 meta-analysis', url: PMC('PMC11897034') },
  pros: { name: 'Cabarkapa et al., 2022, 10 professionals', url: PMC('PMC9590067') },
  threes: { name: 'Cabarkapa et al., 2026, 24 players', url: PMC('PMC12935449') },
  freeThrows: { name: 'Cabarkapa et al., 2023, 34 players', url: PMC('PMC10436204') },
  cues: { name: 'Luo et al., 2025, 30 players', url: PMC('PMC12517065') },
  release: { name: 'Amaro et al., 2025, 18 players', url: PMC('PMC12641682') },
};

// Mean and SD of the knee angle at the bottom of the dip, by shot type (SOURCES.pros).
export const TYPICAL = { ft: { knee: [122, 9] }, mid: { knee: [117, 7] }, three: { knee: [113, 7] } };

const OWN = 'Your own data only: no good research on this measure.';
// [try this if your makes are higher, if your makes are lower, evidence, source]
const FORM = {
  kneeDip: ['Stay a little taller. Dip just enough to feel springy.', 'Sit a little deeper, then ride your legs up through the shot.', 'Mixed: studies disagree on how much knee bend matters.', 'threes'],
  elbowSet: ['Give the ball a little more room in front of you before you push.', 'Bring the ball in a little closer before you push.', 'Weak: studies disagree, and this app reads elbows only roughly.', 'pros'],
  elbowExt: ['Reach all the way out, as if you could drop your hand in the rim.', 'Finish relaxed, without locking the arm.', 'Weak: this app reads elbows only roughly.', 'freeThrows'],
  armElev: ['Finish tall, reaching up over the rim.', 'Finish reaching out toward the rim rather than straight up.', OWN],
  trunkLean: ['Let your body stay a touch further forward at release.', 'Stay more upright at release.', 'Limited: better free-throw shooters leaned forward less in one study.', 'freeThrows'],
  releaseHeight: ['Release higher, at the top of your reach.', 'Do not force extra height. Release where it feels natural.', 'Mixed: makes were slightly higher in one study and slightly lower in another.', 'release'],
  releaseAngle: ['Send the ball up and over a tall defender.', 'Send the ball on a slightly lower line to the rim.', 'Weak: a 2025 study found no angle difference between makes and misses.', 'release'],
  entryAngle: ['Picture the ball dropping into the hoop from above.', 'Send the ball on a slightly lower line to the rim.', OWN],
  arcPeak: ['Send the ball up and over a tall defender.', 'Send the ball on a slightly lower line to the rim.', OWN],
  dipToRelease: ['Take a little more time from dip to release.', 'Move from dip to release a little quicker.', OWN],
  drift: ['Let your jump carry you slightly forward.', 'Land closer to where you took off.', OWN],
  followHold: ['Hold your follow-through until the ball reaches the rim.', 'Let your follow-through relax sooner.', OWN],
  elbowFlare: ['Let your elbow sit slightly further out.', 'Bring your elbow in under the ball.', OWN],
  wristOffset: ['Release slightly further outside your shoulder.', 'Release closer to in line with your shoulder.', OWN],
  sideLean: ['Your makes lean slightly more toward your shooting side. Let that happen.', 'Stay straighter, without leaning toward your shooting side.', OWN],
  shoulderTilt: ['Let your shooting shoulder rise a little more.', 'Keep your shoulders more level.', OWN],
  stance: ['Set your feet slightly wider.', 'Set your feet slightly closer together.', 'Limited: better three-point shooters stood wider in one study.', 'threes'],
  sideDrift: ['Your makes drift slightly more toward your shooting side. Do not fight it.', 'Jump straight up, without drifting toward your shooting side.', OWN],
};
export function formAdvice(key, makesHigher) {
  const [up, down, strength, source] = FORM[key];
  return { text: makesHigher ? up : down, strength, source };
}
