// The red asterisk (field__label--required) is the one sign of a field that
// must be filled in: a field without it is optional, and no words say so.
// These read a mounted form back as the two lists that must agree.
const text = (el) => el.textContent.trim().replace(/\s+/g, ' ');

// Every marked label, in the order drawn.
export const marked = (root) => [...root.querySelectorAll('.field__label--required')].map(text);

const SAYS_REQUIRED = '[required], [aria-required="true"], [aria-description="Required"]';

// The label of every control that says it is required, in the order drawn.
export function required(root) {
  return [...root.querySelectorAll(SAYS_REQUIRED)].map((el) => {
    const by = el.getAttribute('aria-labelledby');
    if (by) return text(root.ownerDocument.getElementById(by));
    const forLabel = el.id && root.querySelector(`label[for="${el.id}"]`);
    if (forLabel) return text(forLabel);
    const wrap = el.closest('label, .backup-choice') || el.closest('.field');
    return text(wrap.querySelector('.field__label, .field__label--required') || wrap);
  });
}

// Labels, titles, hints and placeholders that say "optional" in words.
export function saysOptional(root) {
  const words = [...root.querySelectorAll('label, legend, .field__label, .field__hint, .card__title, .tform-section__title')].map(text);
  const placeholders = [...root.querySelectorAll('[placeholder]')].map((el) => el.placeholder);
  return [...words, ...placeholders].filter((s) => /optional/i.test(s));
}
