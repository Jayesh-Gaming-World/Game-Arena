// Keep the web play surface and native header in agreement on rotation.
export function matchBars(
  width: number,
  queue: boolean,
  score: boolean,
  lobbyTop?: number,
) {
  const beside = queue && score && width >= 560;
  const height = (queue ? 46 : 0) + (score && !beside ? 40 : 0);
  // The lobby has its player and wallet controls in the corners. Below
  // laptop width the queue needs its own row beneath them.
  const top = queue && lobbyTop !== undefined && width < 980 ? lobbyTop : 0;
  return { beside, height, top, lobbySpace: top ? height : 0 };
}

// Each touch row is at least 44px. Budget the score line and two instruction
// lines before sizing the 360 × 500 field so a late message cannot push the
// final row off a phone screen. Short landscape keeps the controls alongside.
export function clubLayout(
  width: number,
  height: number,
  full: boolean,
  queued: boolean,
  kind: "pool" | "spin" | "arrow" | "golf",
) {
  const wide = width >= 680 || (width > height && width >= 520);
  const compact = height < 520;
  const available = height - matchBars(width, queued, false).height;
  const chrome = full
    ? 12
    : width <= 640 || height <= 500
      ? 76
      : width >= 981
        ? 146
        : 184;
  const rows = kind === "pool" ? 3 : kind === "arrow" ? 1 : 2;
  const controls = wide ? 0 : 14 + 24 + 34 + (rows + 1) * 6 + rows * 44;
  const fieldHeight = Math.max(160, available - chrome - controls);
  const maxWidth = wide
    ? Math.min(width, full || width >= 981 ? width : 960) -
      (compact ? 262 : 340)
    : width - (full ? 10 : 26);
  const fieldWidth = Math.floor(Math.min(maxWidth, (fieldHeight * 360) / 500));
  return { wide, compact, fieldWidth, tight: wide && available - chrome < 240 };
}
