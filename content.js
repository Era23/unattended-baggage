// Loads the items and hints from the text files in data/.
// To change them, edit those files: one entry per line.
import { readFileSync } from 'node:fs';

const lines = (file) => readFileSync(new URL(`./data/${file}`, import.meta.url), 'utf8')
  .split('\n').map((line) => line.trim()).filter(Boolean);

// "🛹 Skate|board": a picture, a space, then the name. "|" marks where a long word may split.
const items = (file) => lines(file).map((line) => {
  const [icon, ...name] = line.split(' ');
  // Dropping the invisible "show in colour" mark lets the outline icon font draw it.
  return { icon: icon.replaceAll('\uFE0F', ''), name: name.join(' ').replaceAll('|', '­') };
});

// "Quiet / Loud": the two ends of a slider.
const hints = (file) => lines(file).map((line) => line.split(' / '));

export const ITEMS = items('items.txt');
export const ADULT_ITEMS = items('items-18plus.txt');
export const SLIDERS = hints('hints.txt');
export const ADULT_SLIDERS = hints('hints-18plus.txt');
