/** Watches how long frames take and says what share of the full resolution to draw at.
 *  A cut that doesn't make frames faster is undone: something other than pixels, such as a battery saver, sets the speed. */
export function pacer() {
  let scale = 1, before = 0, rest = 0, done = false, list: number[] = [];
  return (ms: number) => {
    if (ms > 250 || done || rest-- > 0) return scale;
    list.push(ms); if (list.length < 90) return scale;
    const middle = list.sort((a, b) => a - b)[45]; list = [];
    if (before && middle > before * 0.9) { scale /= 0.75; done = true; }
    else if (middle > 24 && scale > 0.5) { scale *= 0.75; before = middle; rest = 30; }
    else before = 0;
    return scale;
  };
}
