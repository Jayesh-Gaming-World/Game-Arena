// The server sends one neutral line to both seats; word it for whoever is reading.
// Each pair is [reader has the next shot, rival has it].
const TURNS = new Map<string, [string, string]>([
  ["Solids break", ["You break", "Rival breaks"]],
  ["Turn over", ["Rival missed — your shot", "You missed — Rival’s shot"]],
  ["Scratch", ["Rival scratched — your shot", "You scratched — Rival’s shot"]],
  ["No contact", ["Rival hit nothing — your shot", "You hit nothing — Rival’s shot"]],
  [
    "Wrong ball first",
    ["Rival hit the wrong ball — your shot", "You hit the wrong ball — Rival’s shot"],
  ],
  [
    "Time expired",
    ["Rival ran out of time — your shot", "You ran out of time — Rival’s shot"],
  ],
  ["Solids continue", ["You potted — shoot again", "Rival potted — shoots again"]],
  ["Stripes continue", ["You potted — shoot again", "Rival potted — shoots again"]],
]);

// The 8-ball ends the rack without passing the turn, so go by the winner.
// Each pair is [reader won, rival won].
const RESULTS = new Map<string, [string, string]>([
  ["Clean 8 ball", ["You sank the 8 cleanly", "Rival sank the 8 cleanly"]],
  ["Foul on the 8 ball", ["Rival fouled on the 8", "You fouled on the 8"]],
]);

export function poolMessage(message: string, mine: boolean, won: boolean) {
  return (
    TURNS.get(message)?.[mine ? 0 : 1] ??
    RESULTS.get(message)?.[won ? 0 : 1] ??
    message
  );
}
