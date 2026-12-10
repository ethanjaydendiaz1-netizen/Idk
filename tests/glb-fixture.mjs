// Builds small glTF 2.0 binaries for tests, shaped like a Sketchfab export: a root node turned -90° about X and scaled, holding one
// box per piece named like "King_White". Only white pieces, so the 3D board must darken copies for black.
const ROLES = [['King', 1.0], ['Queen', 0.9], ['Rook', 0.55], ['Bishop', 0.75], ['Knight', 0.65], ['Pawn', 0.45]];
function box() {
  const p = [], n = [], idx = [];
  const faces = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]]];
  for (const [nm, u, v] of faces) {
    const base = p.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      for (let k = 0; k < 3; k++) { p.push(0.5 * nm[k] + 0.5 * a * u[k] + 0.5 * b * v[k] + (k === 2 ? 0.5 : 0)); n.push(nm[k]); } // z from 0 to 1 (Z-up)
    }
    const c = [base, base + 1, base + 2, base, base + 2, base + 3];
    // keep counter-clockwise winding seen from outside
    const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    idx.push(...(cross[0] * nm[0] + cross[1] * nm[1] + cross[2] * nm[2] > 0 ? c : [c[0], c[2], c[1], c[3], c[5], c[4]]));
  }
  return { p: new Float32Array(p), n: new Float32Array(n), i: new Uint16Array(idx) };
}
export function makeGlb({ extraJson = {}, names } = {}) {
  const b = box();
  const bin = Buffer.concat([Buffer.from(b.p.buffer), Buffer.from(b.n.buffer), Buffer.from(b.i.buffer)]);
  const pad = (buf, fill) => Buffer.concat([buf, Buffer.alloc((4 - (buf.length % 4)) % 4, fill)]);
  const pieces = ROLES.map(([r, h], i) => ({ name: names?.[i] ?? `${r}_White`, mesh: 0, scale: [0.4, 0.4, h], translation: [i * 0.6, 0, 0] }));
  const s = Math.SQRT1_2;
  const json = {
    asset: { version: '2.0', generator: 'ucrn test fixture' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Sketchfab_model', rotation: [-s, 0, 0, s], scale: [100, 100, 100], children: pieces.map((_, i) => i + 1) }, ...pieces],
    meshes: [{ name: 'box', primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ name: 'ivory', pbrMetallicRoughness: { baseColorFactor: [0.93, 0.88, 0.78, 1], metallicFactor: 0, roughnessFactor: 0.4 } }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: b.p.byteLength }, { buffer: 0, byteOffset: b.p.byteLength, byteLength: b.n.byteLength },
      { buffer: 0, byteOffset: b.p.byteLength + b.n.byteLength, byteLength: b.i.byteLength }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: b.p.length / 3, type: 'VEC3', min: [-0.5, -0.5, 0], max: [0.5, 0.5, 1] },
      { bufferView: 1, componentType: 5126, count: b.n.length / 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: b.i.length, type: 'SCALAR' }],
    ...extraJson,
  };
  const j = pad(Buffer.from(JSON.stringify(json)), 0x20), d = pad(bin, 0);
  const head = Buffer.alloc(12); head.write('glTF', 0, 'latin1'); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + j.length + 8 + d.length, 8);
  const ch = (len, type) => { const c = Buffer.alloc(8); c.writeUInt32LE(len, 0); c.writeUInt32LE(type, 4); return c; };
  return Buffer.concat([head, ch(j.length, 0x4e4f534a), j, ch(d.length, 0x004e4942), d]);
}
