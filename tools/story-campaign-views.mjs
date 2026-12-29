// Feedback #259: the default remains all three existing views; validate every
// requested shard so a misspelled filter cannot turn a check into a green no-op.
export const STORY_VIEWS = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, touch: true },
  { name: "landscape", viewport: { width: 844, height: 390 }, touch: true, layoutOnly:true },
];

export function selectStoryViews(requested) {
  if (requested === undefined) return STORY_VIEWS;
  const names = requested.split(",");
  if (names.some(name => !STORY_VIEWS.some(view => view.name === name)) ||
      new Set(names).size !== names.length) {
    throw new Error("Unknown or duplicate STORY_VIEWS selection: " + JSON.stringify(requested));
  }
  return STORY_VIEWS.filter(view => names.includes(view.name));
}
