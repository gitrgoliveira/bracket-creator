import { describe, it, expect } from 'vitest';
import { cssBlock, readStylesheet } from './helpers/source.js';

// WCAG 1.4.3 (4.5:1) for the two places amber met a colour it could not be read
// against: the announcement banner's white text, and a projected time on the
// navy "Your next match" card. The banner's bell, an icon, needs 3:1 (1.4.11).
const css = readStylesheet();

// A colour token's channels and alpha, from its :root declaration.
const token = (name) => {
  const value = new RegExp(`^\\s*${name}:\\s*([^;]+);`, 'm').exec(css)[1].trim();
  if (value.startsWith('#')) {
    return { rgb: [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)), a: 1 };
  }
  const [r, g, b, a] = value.match(/[\d.]+/g).map(Number);
  return { rgb: [r, g, b], a };
};

const over = (top, under) => top.rgb.map((c, i) => c * top.a + under[i] * (1 - top.a));

const luminance = (rgb) => {
  const [r, g, b] = rgb.map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (one, other) => {
  const [dark, light] = [luminance(one), luminance(other)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
};

const tokenOf = (selector, property) =>
  new RegExp(`^\\s*${property}:\\s*var\\((--[\\w-]+)\\);`, 'm').exec(cssBlock(css, selector))?.[1];

describe('the announcement banner', () => {
  const banner = token(tokenOf('.announcement-banner', 'background')).rgb;
  const text = token('--accent-fg').rgb;

  it('keeps its message readable', () => {
    expect(contrast(text, banner)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the time-left badge readable over its own fill', () => {
    const fill = token(tokenOf('.announcement-banner__badge', 'background'));
    expect(contrast(text, over(fill, banner))).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the notification bell visible while notifications are off', () => {
    const bell = token(tokenOf('.ann-bell-btn', 'color'));
    expect(contrast(over(bell, banner), banner)).toBeGreaterThanOrEqual(3);
  });
});

describe('a projected time on the "Your next match" card', () => {
  it('takes the card\'s own text colour, which reads on the chip it sits in', () => {
    expect(cssBlock(css, '.my-match .pace-projected')).toMatch(/color:\s*inherit/);
    const card = token(tokenOf('.my-match', 'background')).rgb;
    const chip = over(token(tokenOf('.my-match__chip', 'background')), card);
    expect(contrast(token(tokenOf('.my-match', 'color')).rgb, chip)).toBeGreaterThanOrEqual(4.5);
  });
});
