// The half court, basket at the top, drawn as seen by a shooter facing the basket.
// Schematic: the corners and paint are widened so every area is easy to read and tap.
export const AREAS = [
  { id: 'ft', type: 'ft', points: 1, label: 'Free throw', at: [250, 170] },
  { id: 'paint', type: 'mid', points: 2, label: 'Paint', at: [250, 92], d: 'M175 0H325V170H175Z' },
  { id: 'mid-lb', type: 'mid', points: 2, label: 'Left baseline two', at: [123, 78], d: 'M72 0H175V150H72Z' },
  { id: 'mid-lw', type: 'mid', points: 2, label: 'Left wing two', at: [134, 194], d: 'M72 150H175V286A178 150 0 0 1 72 150Z' },
  { id: 'mid-c', type: 'mid', points: 2, label: 'Top of key two', at: [250, 243], d: 'M175 170H325V286A178 150 0 0 1 175 286Z' },
  { id: 'mid-rw', type: 'mid', points: 2, label: 'Right wing two', at: [366, 194], d: 'M428 150H325V286A178 150 0 0 0 428 150Z' },
  { id: 'mid-rb', type: 'mid', points: 2, label: 'Right baseline two', at: [377, 78], d: 'M428 0H325V150H428Z' },
  { id: 'three-lc', type: 'three', points: 3, label: 'Left corner three', at: [36, 78], d: 'M0 0H72V150H0Z' },
  { id: 'three-lw', type: 'three', points: 3, label: 'Left wing three', at: [72, 312], d: 'M0 150H72A178 150 0 0 0 175 286L130 420H0Z' },
  { id: 'three-t', type: 'three', points: 3, label: 'Top three', at: [250, 355], d: 'M175 286A178 150 0 0 0 325 286L370 420H130Z' },
  { id: 'three-rw', type: 'three', points: 3, label: 'Right wing three', at: [428, 312], d: 'M500 150H428A178 150 0 0 1 325 286L370 420H500Z' },
  { id: 'three-rc', type: 'three', points: 3, label: 'Right corner three', at: [464, 78], d: 'M500 0H428V150H500Z' },
];
export const area = (id) => AREAS.find((a) => a.id === id);

// h: element helper. look(area) -> { lines: [big, small], strength: 0..1 | null, name }
// scored: a results map. Otherwise a picker, with a ring on each area that has no text.
// Court paint from dark (low) to pale (high); dark text takes over once the paint is light.
const LOW = [74, 64, 114], HIGH = [233, 226, 255];
const shade = (s) => `rgb(${LOW.map((c, i) => Math.round(c + (HIGH[i] - c) * s)).join(' ')})`;

export function courtSvg(h, { selected, onpick, look, scored = false }) {
  return h('svg', { viewBox: '-2 -2 504 424', class: 'court' + (scored ? '' : ' picker'), role: 'group', 'aria-label': 'Half court, basket at the top' },
    // The free-throw circle is drawn last so it sits on top of the paint.
    [...AREAS.slice(1), AREAS[0]].map((a) => {
      const { lines, strength, name } = look(a), [x, y] = a.at, on = selected === a.id;
      const pick = () => onpick(a.id);
      const shape = { class: 'fill', style: strength == null ? null : `fill:${shade(strength)}` };
      const draw = (attrs) => a.d ? h('path', { d: a.d, ...attrs }) : h('circle', { cx: x, cy: y, r: 33, ...attrs });
      return h('g', { class: 'area' + (on ? ' on' : '') + (strength > 0.35 ? ' pale' : ''), 'data-area': a.id, tabindex: 0, role: 'button', 'aria-pressed': String(on), 'aria-label': name, onclick: pick,
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } } },
      h('title', {}, name), draw(shape),
      scored || lines.length ? null : h('circle', { cx: x, cy: y, r: on ? 11 : 9, class: 'dot' }),
      lines.map((t, i) => h('text', { x, y: y + (lines.length === 1 ? 11 : i ? 24 : 3), class: i ? 'small' : 'big' }, t)));
    }),
    // Outline of the chosen area, on top so its neighbours do not cover it.
    AREAS.filter((a) => a.id === selected).map((a) => a.d ? h('path', { d: a.d, class: 'pick' }) : h('circle', { cx: a.at[0], cy: a.at[1], r: 33, class: 'pick' })),
    h('line', { x1: 220, x2: 280, y1: 16, y2: 16, class: 'hoop' }), h('circle', { cx: 250, cy: 30, r: 12, class: 'hoop rim' }));
}
