// jsdom decodes no pictures and draws on no canvas. stubPictures stands in for
// both and records what a preview drew: `drawn` holds one entry per drawImage,
// and `closed` the files whose decoded picture was freed. A file named broken*
// is not a readable picture.
import { vi } from 'vitest';

export function stubPictures({ width = 400, height = 200 } = {}) {
  const drawn = [];
  const closed = [];
  const realCreate = globalThis.createImageBitmap;
  globalThis.createImageBitmap = vi.fn(async (file) => {
    if (file.name.startsWith('broken')) throw new Error('The source image could not be decoded.');
    return { width, height, file: file.name, close: () => closed.push(file.name) };
  });
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext() {
    return { drawImage: (picture, x, y, w, h) => drawn.push({ file: picture.file, canvas: this, w, h }) };
  });
  return {
    drawn,
    closed,
    restore() {
      globalThis.createImageBitmap = realCreate;
      context.mockRestore();
    },
  };
}
