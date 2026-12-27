export type HyperPuckV2Props = {
  /** True while the arena holds play (loading, a dialog, or the game is not on screen). */
  blocked: boolean;
  onExit: () => void;
  name: string;
  onSettings: () => void;
  onFeedback: () => void;
};
