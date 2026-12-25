// SPDX-License-Identifier: 0BSD
// Recognize the navigation arrows and menu in the release Firefox toolbar.
// Use guest pixels so host browser zoom and device scale do not move the icons.
export function toolbarVisible(canvas) {
  const width = 128, height = Math.min(144, canvas.height);
  if (canvas.width < width * 2 || height < 20) return false;
  const ctx = new OffscreenCanvas(width * 2, height).getContext('2d');
  ctx.drawImage(canvas, 0, 0, width, height, 0, 0, width, height);
  ctx.drawImage(canvas, canvas.width - width, 0, width, height, width, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width * 2, height).data;
  const light = (x, y) => {
    const i = (y * width * 2 + x) * 4;
    return (pixels[i] + 2 * pixels[i + 1] + pixels[i + 2]) / 4;
  };
  function arrow(x, y, step) {
    const paper = light(x - 3 * step, y);
    const mark = (dx, dy) => Math.abs(light(x + dx * step, y + dy) - paper) > 48;
    return mark(0, 0) && mark(5, 0) && mark(12, 0) && mark(3, -3) && mark(3, 3)
      && !mark(9, -3) && !mark(9, 3) && !mark(15, 0);
  }
  function menu(y) {
    for (let x = width + 2; x < 2 * width - 13; x++) {
      const paper = light(x - 2, y);
      const mark = (dx, dy) => Math.abs(light(x + dx, y + dy) - paper) > 64;
      if ([0, 4, 8].every(dy => mark(0, dy) && mark(5, dy) && mark(11, dy) && !mark(12, dy))
        && !mark(5, 2) && !mark(5, 6)) return true;
    }
    return false;
  }
  for (let y = 6; y < height - 5; y++) {
    for (let x = 3; x < width - 53; x++) {
      if (arrow(x, y, 1) && arrow(x + 49, y, -1) && menu(y - 5)) return true;
    }
  }
  return false;
}
