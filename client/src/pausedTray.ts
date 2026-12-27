/**
 * Placement of the lobby's floating paused-game tray. It never takes part in the
 * lobby layout, so the Game Arena header looks the same with or without paused games.
 */
export const PAUSED_TRAY_PADDING = 6;
const EDGE = 8;
const GAP = 6;
const MIN_CARD = 176;
const MAX_CARD = 230;

export function pausedTray({ width, footerWidth, footerHeight, count, rowHeight }: {
  width: number; footerWidth: number; footerHeight: number; count: number; rowHeight: number;
}) {
  const chrome = 2 * (PAUSED_TRAY_PADDING + 1);
  // Share the footer's row when the space left of its buttons shows one card, or two, in full.
  const besideRoom = width - footerWidth - EDGE * 3;
  const needed = count > 1 ? 2 * MIN_CARD + GAP : MAX_CARD;
  const beside = footerWidth > 0 && besideRoom >= needed + chrome;
  const room = (beside ? besideRoom : width - EDGE * 2) - chrome;
  const cardWidth = Math.max(0, Math.min(MAX_CARD, room, Math.max(MIN_CARD, Math.floor((room - GAP) / 2))));
  const content = count * cardWidth + Math.max(0, count - 1) * GAP;
  const trayWidth = Math.min(content, room) + chrome;
  const bottom = beside ? PAUSED_TRAY_PADDING : footerHeight + 4;
  // Extra scroll room so the last row of tiles can always be moved above the tray.
  const clearance = count ? Math.max(0, bottom + rowHeight + chrome + 4 - footerHeight) : 0;
  return { beside, cardWidth, width: trayWidth, bottom, left: beside ? EDGE : Math.floor((width - trayWidth) / 2), clearance };
}
