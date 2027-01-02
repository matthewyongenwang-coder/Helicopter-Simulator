/** Played with fingers: a phone or a tablet. A laptop with a touch screen keeps its keyboard and mouse. `?touch=1` or `?touch=0` decides by hand. */
export const TOUCH = ((): boolean => {
  if (typeof matchMedia !== 'function' || typeof location === 'undefined') return false;
  const asked = new URLSearchParams(location.search).get('touch');
  return asked ? asked === '1' : matchMedia('(pointer: coarse)').matches;
})();
