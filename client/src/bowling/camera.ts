export const angles = ["Live", "Classic", "Follow", "Rail", "Above", "Pins", "Fixed"] as const;
export type Angle = typeof angles[number];
export type View = {x:number;y:number;z:number;tx:number;ty:number;tz:number;fov:number};

function ease(t:number) {
  const v=Math.max(0,Math.min(1,t));
  return v*v*(3-2*v);
}
export function blend(a:View,b:View,t:number):View {
  const mix=(x:number,y:number)=>x+(y-x)*t;
  return {x:mix(a.x,b.x),y:mix(a.y,b.y),z:mix(a.z,b.z),
    tx:mix(a.tx,b.tx),ty:mix(a.ty,b.ty),tz:mix(a.tz,b.tz),fov:mix(a.fov,b.fov)};
}

// Keep the target in front of the lens even after the ball enters the pit.
export function viewFor(angle:Angle,start:number,x:number,z:number,replay:boolean):View {
  const travel=72-z;
  const near=ease((travel-48)/22);
  const side=replay?-1:1;
  const chase=10+Math.log1p(Math.exp((z-3.7)*.55))/.55;
  const fixed={x:start*.53,y:2.36,z:78.3,tx:start*.53,ty:.63,tz:68.3,fov:34};
  if(angle==="Fixed")return fixed;
  if(angle==="Classic"){
    // Original continuous chase with a right-side finish on replay.
    const camX=x*.53*(1-near)+(replay?3.3:0)*near;
    const camY=2.36+(replay?-.36:.79)*near;
    return {x:camX,y:camY,z:chase,tx:camX*(1-near),
      ty:camY-1.73+near*(replay?1.42:.76),tz:chase-10,fov:34};
  }
  const follow={x:x*.53*(1-near),y:2.36+.79*near,z:chase,
    tx:x*.53*(1-near),ty:.63+1.55*near,tz:chase-10,fov:34};
  if(angle==="Follow")return follow;
  const rail={x:side*3.45,y:1.08+.84*near,z:chase-1.4,
    tx:x*(1-near),ty:.65+.65*near,tz:chase-10,fov:43};
  if(angle==="Rail")return rail;
  const above={x:0,y:8.28,z:Math.max(1.5,z+2.8),tx:0,ty:0,tz:Math.max(-1.45,z-.6),fov:53};
  if(angle==="Above")return above;
  const deck={x:side*(3.4-1.3*ease((travel-61)/17)),y:2.05,z:8.8,
    tx:0,ty:1.42,tz:-.8,fov:37};
  if(angle==="Pins")return deck;

  // A single moving shot for the delivery. Cut to the deck before impact,
  // then slowly push in while the last pins settle.
  if(travel<55){
    const middle=replay?above:rail;
    return blend(follow,middle,ease((travel-5)/23));
  }
  const push=ease((travel-55)/28);
  return {...deck,z:10.7-2.1*push,fov:39-3*push};
}

// Camera menu columns that fit the seven angles inside a lane of this size. The menu opens
// 58 px down, keeps 8 px clear below, and uses 42 px rows inside a 10 px frame.
export function menuColumns(width:number,height:number):1|2|4 {
  const fits=(columns:number)=>58+Math.ceil(angles.length/columns)*42+10+8<=height;
  return fits(1)?1:fits(2)||width<260?2:4;
}
