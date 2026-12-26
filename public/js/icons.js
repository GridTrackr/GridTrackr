// One line icon per fuel, all drawn on the same 24-unit grid with the same line weight.
const blades = (y) => `<circle cx="12" cy="${y}" r="1.5"/><path d="M10.5 ${y}H4.2"/><path d="m12.75 ${y - 1.3} 3.15-5.45"/><path d="m12.75 ${y + 1.3} 3.15 5.45"/>`;
const wave = (y) => `<path d="M3 ${y}c1.5 0 1.5-1.4 3-1.4s1.5 1.4 3 1.4 1.5-1.4 3-1.4 1.5 1.4 3 1.4 1.5-1.4 3-1.4 1.5 1.4 3 1.4"/>`;
const DOTS = '<circle cx="12" cy="12" r="9"/><path d="M8 12h.01M12 12h.01M16 12h.01" stroke-width="2.200"/>';
const SHAPES = {
  nuclear: '<circle cx="12" cy="12" r="1.2"/><ellipse cx="12" cy="12" rx="10" ry="4"/><ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(120 12 12)"/>',
  lignite: '<path d="m12 3.5 9 4.5-9 4.5L3 8z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16 9 4.5 9-4.5"/>',
  coal: '<path d="M8 4h7l5.5 5.5-2 8.5L11 20.5 4.5 17l-1-7.500z"/><path d="m3.500 9.500 6 2L15 4M9.500 11.500l1.500 9M9.500 11.500l9 6.500"/>',
  gas: '<path d="M12 2.500c.5 4 6.500 6.500 6.500 12a6.500 6.500 0 0 1-13 0c0-2.500 1.200-4.300 2.700-5.800.3 1.500 1 2.300 2 2.800C9.700 8 10.500 5 12 2.500z"/>',
  oil: '<path d="M5.500 3.500h13M5.500 20.500h13M6.500 3.500v17M17.500 3.500v17M6.500 9.200h11M6.500 14.800h11"/>',
  thermal: '<path d="M3 20.500h18M4.500 20.500V12l5 3.200V12l5 3.200V4h4.500v16.500"/>',
  biomass: '<path d="M4.500 20.500c1-5 4-8.500 9-10.500"/><path d="M6.700 16.200C4.500 9.500 10 4 20 3.500c.5 10-4 16-13.300 12.700z"/>',
  hydro: '<path d="M12 3c3.500 4.200 6.300 7.500 6.300 11.200a6.300 6.300 0 0 1-12.600 0C5.700 10.500 8.500 7.200 12 3z"/>',
  pumped_storage: `<path d="M8 13V3.500M5 6.500l3-3 3 3M16 3.500V13M13 10l3 3 3-3"/>${wave(19)}`,
  wind_onshore: `${blades(8.500)}<path d="M12 10v11M7.500 21h9"/>`,
  wind_offshore: `${blades(8)}<path d="M12 9.500V17"/>${wave(20.500)}`,
  wind: `${blades(9)}<path d="M12 10.500V21.500"/>`,
  solar: '<circle cx="12" cy="12" r="4.200"/><path d="M12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400"/>',
  geothermal: '<path d="M3 20.500h18"/><path d="M7 16.500c-2-2.500 2-4 0-6.500M12 16.500c-2.500-3.800 2.500-6.700 0-11M17 16.500c-2-2.500 2-4 0-6.500"/>',
  storage: '<rect x="2.500" y="7" width="16.500" height="10" rx="2"/><path d="M21.500 10.500v3M6.500 10.500v3M10.500 10.500v3"/>',
  renewable: '<path d="M12 21v-9"/><path d="M12 14C6.500 14 4 11 4 6c5 0 8 2.500 8 8z"/><path d="M12 11c0-4.500 2.500-7 8-7 0 5-2.500 7.500-8 7.500"/>',
  waste: '<path d="M4.500 6.500h15M9 6.500V4h6v2.500M6.500 6.500l1 14h9l1-14M10.300 10.500v6M13.700 10.500v6"/>',
  oil_shale: '<path d="M3 6.500h18M3 12h18M3 17.500h18"/><path d="M8 6.500V12M15 6.500V12M11.500 12v5.500M18 12v5.500M5.500 12v5.500"/>',
  other: DOTS, rest: DOTS, total: DOTS,
};
export const icon = (fuel) => `<svg class="fi" viewBox="0 0 24 24" aria-hidden="true">${SHAPES[fuel] || DOTS}</svg>`;
