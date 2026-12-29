// Keep all four secondary actions in a dedicated strip, never over the bowling lane.
// The camera and maximize controls are at y=10 with height 38.
export const actionRailTop = 54;
export const actionRailRight = 8;
export const actionRailGap = 4;
export const actionHeight = 44;

// A narrow portrait stage gains just enough height to keep four 44px controls
// in a single column; a two-column rail would eat too much of the playable width.
export const portraitStageMinHeight = actionRailTop + 4 * actionHeight + 3 * actionRailGap + actionRailRight + 6;

export function stageActionLayout(width: number, height: number) {
  const verticalHeight = actionRailTop + 4 * actionHeight + 3 * actionRailGap + actionRailRight;
  const columns = height >= verticalHeight ? 1 : 2;
  const compact = width < 560 || columns === 2;
  const buttonWidth = compact ? 48 : 70;
  const railWidth = columns * buttonWidth + (columns - 1) * actionRailGap;
  return { compact, columns, buttonWidth, railWidth, reservedWidth: railWidth + 2 * actionRailRight };
}
