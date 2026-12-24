// "What the camera should see" pictures shown before a clip is loaded.
const D = Math.PI / 180;
// Angles are measured from straight down, positive towards the direction of travel (right).
function person(x, y, s, a, op = 1) {
  const go = (p, ang, l) => [p[0] + Math.sin(ang * D) * l * s, p[1] + Math.cos(ang * D) * l * s];
  const hip = [x, y], neck = go(hip, 180 - a.lean, 52), head = go(neck, 180 - a.lean * .6, 23);
  const limb = (o, a1, l1, a2, l2, w, foot) => { const m = go(o, a1, l1), e = go(m, a2, l2), f = foot != null ? go(e, foot, 15) : null;
    return `<polyline points="${[o, m, e, ...(f ? [f] : [])].map(p => p.map(n => n.toFixed(1))).join(' ')}" stroke-width="${w * s}"/>`; };
  return `<g opacity="${op}" fill="none" stroke-linecap="round" stroke-linejoin="round"><g stroke="#8b8e8b">${limb(neck, a.arm2[0], 28, a.arm2[1], 27, 9)}${limb(hip, a.leg2[0], 45, a.leg2[1], 45, 13, a.leg2[2] ?? 90)}</g>
  <g stroke="#fff">${limb(hip, a.leg1[0], 45, a.leg1[1], 45, 14, a.leg1[2] ?? 90)}<line x1="${hip[0]}" y1="${hip[1]}" x2="${neck[0]}" y2="${neck[1]}" stroke-width="${23 * s}" stroke="#3ddc6f"/>${limb(neck, a.arm1[0], 28, a.arm1[1], 27, 9.5)}</g><circle cx="${head[0]}" cy="${head[1]}" r="${12.5 * s}" fill="#fff"/></g>`;
}
const cone = x => `<path d="M${x - 13} 372l9-32h8l9 32z" fill="#3ddc6f"/><path d="M${x - 18} 372h36v6h-36z" fill="#259048"/>`;
const text = (x, y, t, o = '') => `<text x="${x}" y="${y}" fill="#fff" font-family="Barlow,sans-serif" font-weight="600" font-size="22" text-anchor="middle" ${o}>${t}</text>`;
const stage = body => `<ellipse cx="400" cy="380" rx="330" ry="20" fill="#3ddc6f" opacity=".09"/>${body}`;
const span = (x1, x2, y, t) => `<path d="M${x1} ${y}H${x2}M${x1} ${y - 9}v18M${x2} ${y - 9}v18" stroke="#3ddc6f" stroke-width="4"/>${text((x1 + x2) / 2, y - 14, t)}`;
const stand = { lean: 0, leg1: [2, 0], leg2: [-3, -3], arm1: [6, 10], arm2: [-8, -4] };
export const scenes = {
  sprint: u => stage(`<path d="M130 90V372M670 90V372" stroke="#3ddc6f" stroke-width="3" stroke-dasharray="10 8"/>${cone(130)}${cone(670)}${span(130, 670, 90, u + ' between cones')}
   ${person(400, 262, 1.35, { lean: 14, leg1: [72, 8, 100], leg2: [-32, -68, -10], arm1: [-58, 30], arm2: [42, 130] })}`),
  vertical: () => stage(`${person(270, 254, 1.3, stand, .55)}${person(430, 160, 1.3, { lean: 0, leg1: [4, -6, 30], leg2: [-6, -12, 25], arm1: [168, 178], arm2: [158, 172] })}
   <path d="M350 372H510" stroke="#8b8e8b" stroke-width="4" stroke-dasharray="8 8"/><path d="M540 366V292M528 304l12-14 12 14" fill="none" stroke="#3ddc6f" stroke-width="5"/>${text(646, 326, 'time off the floor')}`),
  broad: u => stage(`${person(170, 268, 1.25, { lean: 42, leg1: [38, -24], leg2: [32, -28], arm1: [-62, -50], arm2: [-52, -42] }, .55)}${person(370, 208, 1.25, { lean: 24, leg1: [52, 12, 100], leg2: [42, 4, 95], arm1: [120, 125], arm2: [105, 112] }, .8)}${person(590, 280, 1.25, { lean: 38, leg1: [80, 14], leg2: [72, 8], arm1: [75, 85], arm2: [62, 72] })}
   <path d="M190 392H670M190 382v20M670 382v20" stroke="#3ddc6f" stroke-width="5"/>${text(430, 430, 'tape of known length, along the jump')}`)
};
