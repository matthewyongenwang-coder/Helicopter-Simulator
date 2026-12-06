/** Which face of a vehicle a shot from (fromX, fromZ) meets: the vehicle at (x, z), nose on `heading`. */
export type ArmourFace = 'front' | 'side' | 'rear';

export function armourFace(fromX: number, fromZ: number, x: number, z: number, heading: number): ArmourFace {
  const ang = Math.atan2(fromX - x, -(fromZ - z)) - heading;
  const off = Math.abs(Math.atan2(Math.sin(ang), Math.cos(ang)));
  return off < Math.PI / 4 ? 'front' : off > (3 * Math.PI) / 4 ? 'rear' : 'side';
}
