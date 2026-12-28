type Clue = { before: string; after: string; adjacent?: boolean };
export type Case = { items: string[]; clues: Clue[]; first?: string; last?: string; attempts: number };
export const cases: readonly Case[] = [
  { items:["Bell","Ink","Letter"], clues:[{before:"Ink",after:"Letter",adjacent:true},{before:"Bell",after:"Ink"}], attempts:3 },
  { items:["Gate","Key","Footprint","Lantern"], clues:[{before:"Lantern",after:"Gate",adjacent:true},{before:"Key",after:"Footprint",adjacent:true},{before:"Gate",after:"Key"}], attempts:3 },
  { items:["Clock","Map","Thread","Stamp","Receipt"], first:"Stamp", clues:[{before:"Map",after:"Clock",adjacent:true},{before:"Clock",after:"Thread"},{before:"Receipt",after:"Map"},{before:"Stamp",after:"Receipt"}], attempts:3 },
  { items:["Mirror","Compass","Ribbon","Seal","Ticket","Photograph"], last:"Seal", clues:[{before:"Compass",after:"Ticket",adjacent:true},{before:"Ticket",after:"Mirror"},{before:"Mirror",after:"Photograph",adjacent:true},{before:"Ribbon",after:"Compass"}], attempts:3 },
  { items:["Journal","Beacon","Cipher","Parcel","Chime","Ledger","Pass"], first:"Chime", last:"Journal", clues:[{before:"Cipher",after:"Beacon",adjacent:true},{before:"Pass",after:"Ledger",adjacent:true},{before:"Ledger",after:"Cipher"},{before:"Chime",after:"Parcel",adjacent:true},{before:"Parcel",after:"Pass"}], attempts:3 },
];
export function isSolution(level: Case, order: readonly string[]): boolean {
  if (order.length !== level.items.length || new Set(order).size !== order.length ||
      order.some(item => !level.items.includes(item))) return false;
  if (level.first && order[0] !== level.first || level.last && order[order.length - 1] !== level.last) return false;
  return level.clues.every(({before,after,adjacent}) => {
    const gap = order.indexOf(after) - order.indexOf(before);
    return adjacent ? gap === 1 : gap > 0;
  });
}
export function submitOrder(level: Case, order: readonly string[], remaining: number) {
  if (!Number.isInteger(remaining) || remaining < 1 || order.length !== level.items.length ||
      new Set(order).size !== order.length || order.some(item => !level.items.includes(item))) return { result:"incomplete" as const, remaining };
  if (isSolution(level, order)) return { result:"win" as const, remaining };
  return { result:remaining === 1 ? "lost" as const : "incorrect" as const, remaining:remaining - 1 };
}
