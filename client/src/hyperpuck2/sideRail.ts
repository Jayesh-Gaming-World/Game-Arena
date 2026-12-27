/** Left HUD column beside the vertical table on wide screens (desktop, landscape). */
export type SideRail = {
  /** Wide screens put the score, controls and boosts in a column beside the table. */
  beside: boolean;
  /** Short landscape windows use the narrower column. */
  short: boolean;
  /** Gap from the table's center to the column's right edge. */
  sideGap: number;
  /** How far the column, table and cards slide right so the column stays on screen. */
  railShift: number;
  /** Column width, narrowed only when sliding further would push the card off the right edge. */
  railWidth: number;
};

/** Smallest gap kept between the column and the left edge of the window. */
export const RAIL_EDGE = 8;

export function sideRail(windowWidth: number, windowHeight: number, tableWidth: number): SideRail {
  const short = windowHeight <= 500 && windowWidth > windowHeight;
  // The table is always vertical. On wide screens (desktop, landscape) the score, controls and
  // boosts move to a column beside it, so the upright table can use the full height.
  const beside = windowWidth > windowHeight;
  // Gap from the table's left edge to the side column. Start, pause and result cards are up to
  // 340 wide and centered, so on a narrow upright table (landscape) the column steps further
  // left to stay clear of them.
  const cardHalf = Math.min(340, windowWidth - 20) / 2;
  const sideGap = Math.max((tableWidth || 0) / 2 + (short ? 12 : 18), Math.ceil(cardHalf + 36));
  // On narrower wide screens the column's left edge (window/2 - sideGap - columnWidth) would run
  // off-screen. Slide the column, the table and the cards right together by just enough to keep
  // the column at least 8px inside the window, so the gaps between them never change.
  const columnWidth = short ? 196 : 228;
  const columnLeft = windowWidth / 2 - sideGap - columnWidth;
  const wantedShift = beside && tableWidth ? Math.max(0, Math.ceil(RAIL_EDGE - columnLeft)) : 0;
  // Never slide so far that the centered start, pause or result card (or the table) runs past the
  // right edge; whatever the column still lacks on the left comes from narrowing the column.
  const roomRight = Math.floor(windowWidth / 2 - Math.max(cardHalf, (tableWidth || 0) / 2) - RAIL_EDGE);
  const railShift = Math.min(wantedShift, Math.max(0, roomRight));
  const railWidth = columnWidth - Math.max(0, wantedShift - railShift);
  return { beside, short, sideGap, railShift, railWidth };
}
