// SVG filters that give drawn pieces depth: a bevel lit from the top left, a specular sheen and a contact shadow ("sculpted",
// on every drawn set unless Flat pieces is on), and three material finishes made of noise textures inside each piece: carved
// boxwood and ebony, Carrara and Nero Marquina marble, cast silver and blackened iron. They are SVG filter primitives, drawn by
// the browser at any size; no image is downloaded. Rendered once, hidden, at the root of the page (app.tsx), and used from
// CSS as filter: url(#id) (looks.css).
const light = (az = 225, el = 52) => `<feDistantLight azimuth="${az}" elevation="${el}"/>`;
// Common tail: bevel lighting over `tex`, specular sheen, contact shadow.
function lit(tex: string, { scale = 3.2, spec = .7, exp = 22, k = .55, blur = 1.5, diffuse = true }: { scale?: number; spec?: number; exp?: number; k?: number; blur?: number; diffuse?: boolean } = {}) {
  return `<feGaussianBlur in="SourceAlpha" stdDeviation="${blur / 85}" result="b"/>` +
    (diffuse ? `<feDiffuseLighting in="b" surfaceScale="${scale}" diffuseConstant="1.18" lighting-color="#fff" result="d">${light(225, 62)}</feDiffuseLighting>
     <feComposite in="d" in2="SourceAlpha" operator="in" result="d2"/><feBlend in="${tex}" in2="d2" mode="multiply" result="lit"/>` : `<feMerge result="lit"><feMergeNode in="${tex}"/></feMerge>`) +
    `<feSpecularLighting in="b" surfaceScale="${scale}" specularConstant="${spec}" specularExponent="${exp}" lighting-color="#fff" result="s">${light(225, 48)}</feSpecularLighting>
     <feComposite in="s" in2="SourceAlpha" operator="in" result="s2"/>
     <feComposite in="s2" in2="lit" operator="arithmetic" k2="${k}" k3="1" result="shine"/>
     <feGaussianBlur in="SourceAlpha" stdDeviation=".026" result="sh"/><feOffset in="sh" dx=".014" dy=".03" result="sho"/>
     <feComponentTransfer in="sho" result="shadow"><feFuncA type="linear" slope=".45"/></feComponentTransfer>
     <feMerge><feMergeNode in="shadow"/><feMergeNode in="shine"/></feMerge>`;
}
// A texture from noise, tinted by a colour matrix, kept inside the piece and multiplied (or screened) onto it.
const texture = (noise: string, matrix: string, mode = 'multiply') => `${noise}<feColorMatrix type="matrix" values="${matrix}" result="tc"/>
  <feComposite in="tc" in2="SourceAlpha" operator="in" result="tm"/><feBlend in="tm" in2="SourceGraphic" mode="${mode}" result="tex"/>`;
const F = (id: string, body: string) => `<filter id="${id}" x="-15%" y="-15%" width="130%" height="140%" color-interpolation-filters="sRGB" primitiveUnits="objectBoundingBox">${body}</filter>`;
const grain = (s: number) => `<feTurbulence type="fractalNoise" baseFrequency="1 20" numOctaves="3" seed="${s}"/>`;
const veins = (s: number) => `<feTurbulence type="turbulence" baseFrequency="2.7" numOctaves="4" seed="${s}"/>`;
const brushed = `<feTurbulence type="fractalNoise" baseFrequency="76 3" numOctaves="2" seed="5"/>`;
export const FILTERS = [
  // Every drawn piece: bevel, sheen and shadow, colours unchanged.
  F('ucrn-sculpt', `<feMerge result="tex"><feMergeNode in="SourceGraphic"/></feMerge>${lit('tex')}`),
  // Carved boxwood (white side: the white piece tinted pale yellow with darker grain) and ebony (black side: faint grain).
  F('ucrn-boxwood', texture(grain(7), '0 0 0 .22 .76  0 0 0 .2 .62  0 0 0 .16 .36  0 0 0 0 1') + lit('tex', { spec: .5, exp: 16, k: .45 })),
  F('ucrn-ebony', texture(grain(9), '0 0 0 .2 0  0 0 0 .14 0  0 0 0 .1 0  0 0 0 0 1', 'screen') + lit('tex', { spec: .8, exp: 26, k: .6 })),
  // Carrara (white: grey veins) and Nero Marquina (black: white veins).
  F('ucrn-carrara', texture(veins(3), '0 0 0 -.75 1  0 0 0 -.75 1  0 0 0 -.7 1  0 0 0 0 1') + lit('tex', { spec: 1, exp: 36, k: .7 })),
  F('ucrn-nero', texture(veins(4), '0 0 0 -1.5 .42  0 0 0 -1.5 .42  0 0 0 -1.5 .42  0 0 0 0 1', 'screen') + lit('tex', { spec: 1, exp: 36, k: .7 })),
  // Cast silver (white) and blackened iron (black): brushed lines and hard highlights.
  F('ucrn-silver', texture(brushed, '0 0 0 .22 .5  0 0 0 .22 .52  0 0 0 .22 .56  0 0 0 0 1') + lit('tex', { scale: 4.5, spec: .65, exp: 18, k: .45, blur: 1.2 })),
  F('ucrn-iron', texture(brushed, '0 0 0 .16 0  0 0 0 .16 0  0 0 0 .18 0  0 0 0 0 1', 'screen') + lit('tex', { scale: 5, spec: 1.2, exp: 12, k: .75, blur: 1.2 })),
];
export const PIECE_FILTERS = `<svg width="0" height="0" aria-hidden="true" focusable="false"><defs>${FILTERS.join('')}</defs></svg>`;
