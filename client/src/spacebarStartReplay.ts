// Shared Spacebar "start" / "replay" shortcut for every Game Arena game.
//
// A game tells the helper whether its start/ready screen or its finished/game-over screen is
// showing. While one of those is showing, a fresh Space press runs the same action as the
// Start / Play again button. The press (and any auto-repeat or key-up that belongs to it) is
// swallowed in the capture phase, so it never reaches the game's own Space controls
// (shoot, throw, roll, boost, fire...) on the first frame of play.

export type SpacebarEventLike = {
  code?: string;
  key?: string;
  repeat?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  target?: unknown;
  preventDefault?: () => void;
  stopPropagation?: () => void;
  stopImmediatePropagation?: () => void;
};

type ElementLike = {
  tagName?: string;
  isContentEditable?: boolean;
  parentElement?: ElementLike | null;
  closest?: (selector: string) => unknown;
  getAttribute?: (name: string) => string | null;
};

export function isSpacebar(event: SpacebarEventLike): boolean {
  return event.code === "Space" || event.key === " " || event.key === "Spacebar";
}

function asElement(target: unknown): ElementLike | null {
  return target && typeof target === "object" ? (target as ElementLike) : null;
}

/** True when the key press belongs to a text field, dropdown or editable area. */
export function isTypingTarget(target: unknown): boolean {
  let node = asElement(target);
  for (let depth = 0; node && depth < 50; depth += 1) {
    const tag = (node.tagName ?? "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (node.isContentEditable) return true;
    const editable = node.getAttribute?.("contenteditable");
    if (editable !== undefined && editable !== null && editable !== "false") return true;
    node = node.parentElement ?? null;
  }
  return false;
}

const spaceControlRoles = new Set([
  "button", "checkbox", "combobox", "gridcell", "link", "listbox", "menuitem",
  "menuitemcheckbox", "menuitemradio", "option", "radio", "scrollbar", "searchbox",
  "slider", "spinbutton", "switch", "tab", "textbox", "treeitem",
]);

/** A focused control owns its keyboard input, including a Start / Play again button. */
function isInteractiveTarget(target: unknown): boolean {
  if (isTypingTarget(target)) return true;
  let node = asElement(target);
  for (let depth = 0; node && depth < 50; depth += 1) {
    const tag = (node.tagName ?? "").toUpperCase();
    if (["BUTTON", "A", "AREA", "SUMMARY", "OPTION"].includes(tag)) return true;
    const roles = node.getAttribute?.("role")?.toLowerCase().split(/\s+/) ?? [];
    if (roles.some(role => spaceControlRoles.has(role))) return true;
    node = node.parentElement ?? null;
  }
  return false;
}

type DocumentLike = {
  activeElement?: unknown;
  querySelectorAll?: (selector: string) => ArrayLike<unknown>;
};

function isVisible(node: unknown): boolean {
  const element = node as { getClientRects?: () => { length: number }; ownerDocument?: { defaultView?: { getComputedStyle?: (el: unknown) => { visibility?: string; display?: string } } | null } } | null;
  if (!element) return false;
  if (typeof element.getClientRects === "function" && element.getClientRects().length === 0) return false;
  const style = element.ownerDocument?.defaultView?.getComputedStyle?.(element);
  if (style && (style.visibility === "hidden" || style.display === "none")) return false;
  return true;
}

/** True when a dialog/modal (Feedback, Settings, AC Info, sign-in, How to play, loading gate...) is open. */
export function isDialogOpen(doc: DocumentLike | null | undefined): boolean {
  if (!doc?.querySelectorAll) return false;
  const dialogs = doc.querySelectorAll('[aria-modal="true"], [role="dialog"]');
  for (let i = 0; i < dialogs.length; i += 1) {
    if (isVisible(dialogs[i])) return true;
  }
  return false;
}

export type SpacebarGuardOptions = {
  /** The game's own "input blocked" flag (loading, hidden behind the leaderboard, a panel open). */
  blocked?: boolean;
  doc?: DocumentLike | null;
};

/** Decides whether a Space keydown may start or replay the game. */
export function canUseSpacebarShortcut(event: SpacebarEventLike, options: SpacebarGuardOptions = {}): boolean {
  if (!isSpacebar(event)) return false;
  if (event.repeat) return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (options.blocked) return false;
  if (isInteractiveTarget(event.target)) return false;
  const doc = options.doc === undefined ? (typeof document === "undefined" ? null : (document as unknown as DocumentLike)) : options.doc;
  if (doc && isInteractiveTarget(doc.activeElement)) return false;
  if (isDialogOpen(doc)) return false;
  return true;
}

export type SpacebarControllerOptions = {
  /** True while the start/ready or finished/game-over screen is showing. */
  isActive: () => boolean;
  isBlocked?: () => boolean;
  onAction: () => void;
  doc?: () => DocumentLike | null;
};

/**
 * Keyboard state machine shared by all games. Feed it window keydown/keyup events (capture phase).
 * Returns true when the event was consumed.
 */
export function createSpacebarStartReplay(options: SpacebarControllerOptions) {
  // Set while the Space press that started/replayed the game is still held down.
  let holding = false;

  const swallow = (event: SpacebarEventLike) => {
    event.preventDefault?.();
    event.stopPropagation?.();
    event.stopImmediatePropagation?.();
  };

  return {
    get holding() {
      return holding;
    },
    keyDown(event: SpacebarEventLike): boolean {
      if (!isSpacebar(event)) return false;
      if (holding) {
        // Auto-repeat (or a second keydown) of the press that started the game: keep it away from play.
        swallow(event);
        return true;
      }
      if (!options.isActive()) return false;
      const doc = options.doc ? options.doc() : undefined;
      if (!canUseSpacebarShortcut(event, { blocked: options.isBlocked?.() ?? false, ...(doc !== undefined ? { doc } : {}) })) {
        return false;
      }
      holding = true;
      swallow(event);
      options.onAction();
      return true;
    },
    keyUp(event: SpacebarEventLike): boolean {
      if (!holding || !isSpacebar(event)) return false;
      holding = false;
      // Buttons activate on Space key-up in some browsers; the press already did its job.
      swallow(event);
      return true;
    },
    reset() {
      holding = false;
    },
  };
}
