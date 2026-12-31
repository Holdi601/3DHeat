/**
 * A made-up Tacview recording for the World map's probes: aircraft, a helicopter,
 * tanks and people over the Swiss plain, 120 units, two minutes.
 */

// A plain, where the ground is as high as the recording says (434 m).
export const LON = 7.1;
export const LAT = 46.98;
/** Two minutes at two samples a second. */
export function recording() {
  const kx = 111_320 * Math.cos((LAT * Math.PI) / 180);
  const lines = ['FileType=text/acmi/tacview', 'FileVersion=2.2', '0,ReferenceTime=2027-01-01T10:00:00Z', `0,ReferenceLongitude=${LON}`, `0,ReferenceLatitude=${LAT}`, '0,Title=Made up over the plain'];
  const units = [];
  const jets = ['F-16C', 'MiG-29S', 'F-15C', 'Su-27'];
  for (let i = 0; i < 60; i++) units.push({ id: `a${(i + 16).toString(16)}`, name: jets[i % 4], type: 'Air+FixedWing', pilot: `Pilot ${i + 1}`, side: i % 2, r: 3000 + i * 260, w: 190 / (3000 + i * 260), h: 4600 + (i % 12) * 220, p: i * 0.7 });
  units.push({ id: 'b01', name: 'AH-64D', type: 'Air+Rotorcraft', pilot: 'Heli', side: 0, r: 900, w: 45 / 900, h: 3000, p: 0 });
  for (let i = 0; i < 40; i++) units.push({ id: `c${(i + 16).toString(16)}`, name: i % 2 ? 'T-72B' : 'M-1 Abrams', type: 'Ground+Heavy+Armor+Vehicle+Tank', pilot: `Tank ${i + 1}`, side: i % 2, r: 400 + i * 30, w: 8 / (400 + i * 30), h: 434, p: i * 0.2 });
  for (let i = 0; i < 19; i++) units.push({ id: `d${(i + 16).toString(16)}`, name: 'Infantry', type: 'Ground+Light+Human+Infantry', pilot: `Soldier ${i + 1}`, side: i % 2, r: 60 + i * 6, w: 1.4 / (60 + i * 6), h: 434, p: i });
  for (let k = 0; k <= 240; k++) {
    const t = k / 2;
    lines.push(`#${t}`);
    for (const u of units) {
      const a = u.p + u.w * t;
      const lon = (Math.cos(a) * u.r) / kx;
      const lat = (Math.sin(a) * u.r) / 111_320;
      // Turning left: heading along the tangent.
      const yaw = (((-a * 180) / Math.PI) % 360 + 360) % 360;
      const roll = u.type.startsWith('Air+Fixed') ? -Math.min(60, (Math.atan((190 * u.w) / 9.8) * 180) / Math.PI) : 0;
      const pose = u.type.startsWith('Air') ? `|${roll.toFixed(1)}|0|${yaw.toFixed(2)}` : `|0|0|${yaw.toFixed(2)}`;
      lines.push(`${u.id},T=${lon.toFixed(7)}|${lat.toFixed(7)}|${u.h}${pose}${k ? '' : `,Type=${u.type},Name=${u.name},Pilot=${u.pilot},Coalition=${u.side ? 'Enemies' : 'Allies'},Color=${u.side ? 'Red' : 'Blue'}`}`);
    }
    // From the fourth second on: tank 1 fires east every four seconds, and a missile flies a wide circle.
    const at = (id, x, y, h, more) => lines.push(`${id},T=${(x / kx).toFixed(7)}|${(y / 111_320).toFixed(7)}|${h}${more}`);
    const n = Math.floor(t / 4);
    const s = t - n * 4;
    const gun = [400 * Math.cos(0.02 * n * 4), 400 * Math.sin(0.02 * n * 4)];
    if (n > 0 && s < 1.5) at(`e${(n + 16).toString(16)}`, gun[0] + 5 + s * 500, gun[1], 436, s ? '' : ',Type=Weapon+Projectile+Shell,Name=120mm,Coalition=Allies,Color=Blue');
    if (n > 0 && s === 1.5) {
      lines.push(`-e${(n + 16).toString(16)}`);
      at(`f${(n + 16).toString(16)}`, gun[0] + 5 + s * 500, gun[1], 434, ',Type=Misc+Explosion,Name=Explosion');
    }
    if (n > 0 && s === 3) lines.push(`-f${(n + 16).toString(16)}`);
    if (t >= 4 && t <= 110) at('b77', 2500 * Math.cos(t * 0.25), 2500 * Math.sin(t * 0.25), 3500, t === 4 ? ',Type=Weapon+Missile,Name=AIM-120C,Coalition=Enemies,Color=Red' : '');
  }
  return lines.join('\n');
}
