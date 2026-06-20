// public/board-data.js

/**
 * Ludo board configuration and coordinate system.
 * The board coordinates are based on a 15x15 grid.
 * Base canvas resolution is 600x600 px (each grid block is 40x40 px).
 */

const BOARD_CELLS = [
  // 0 - 4: Top-right arm (running down)
  { x: 8, y: 1 }, { x: 8, y: 2 }, { x: 8, y: 3 }, { x: 8, y: 4 }, { x: 8, y: 5 },
  // 5 - 10: Right arm top lane
  { x: 9, y: 6 }, { x: 10, y: 6 }, { x: 11, y: 6 }, { x: 12, y: 6 }, { x: 13, y: 6 }, { x: 14, y: 6 },
  // 11: Right edge center
  { x: 14, y: 7 },
  // 12 - 17: Right arm bottom lane
  { x: 14, y: 8 }, { x: 13, y: 8 }, { x: 12, y: 8 }, { x: 11, y: 8 }, { x: 10, y: 8 }, { x: 9, y: 8 },
  // 18 - 23: Bottom arm right lane
  { x: 8, y: 9 }, { x: 8, y: 10 }, { x: 8, y: 11 }, { x: 8, y: 12 }, { x: 8, y: 13 }, { x: 8, y: 14 },
  // 24: Bottom edge center
  { x: 7, y: 14 },
  // 25 - 30: Bottom arm left lane
  { x: 6, y: 14 }, { x: 6, y: 13 }, { x: 6, y: 12 }, { x: 6, y: 11 }, { x: 6, y: 10 }, { x: 6, y: 9 },
  // 31 - 36: Left arm bottom lane
  { x: 5, y: 8 }, { x: 4, y: 8 }, { x: 3, y: 8 }, { x: 2, y: 8 }, { x: 1, y: 8 }, { x: 0, y: 8 },
  // 37: Left edge center
  { x: 0, y: 7 },
  // 38 - 43: Left arm top lane
  { x: 0, y: 6 }, { x: 1, y: 6 }, { x: 2, y: 6 }, { x: 3, y: 6 }, { x: 4, y: 6 }, { x: 5, y: 6 },
  // 44 - 49: Top arm left lane
  { x: 6, y: 5 }, { x: 6, y: 4 }, { x: 6, y: 3 }, { x: 6, y: 2 }, { x: 6, y: 1 }, { x: 6, y: 0 },
  // 50: Top edge center
  { x: 7, y: 0 },
  // 51: Top arm right lane top cell
  { x: 8, y: 0 }
];

// Globally safe cells on the 52-cell track
const SAFE_CELL_INDICES = [0, 8, 13, 21, 26, 34, 39, 47];

// Player configuration (Color, start Index, base positions and home stretches)
const PLAYERS_SETUP = {
  // Red Player
  0: {
    color: '#e74c3c',
    name: 'Red',
    startIndex: 0,
    baseSlots: [
      { x: 10.5, y: 1.5 },
      { x: 12.5, y: 1.5 },
      { x: 10.5, y: 3.5 },
      { x: 12.5, y: 3.5 }
    ],
    homeStretch: [
      { x: 7, y: 1 },
      { x: 7, y: 2 },
      { x: 7, y: 3 },
      { x: 7, y: 4 },
      { x: 7, y: 5 }
    ]
  },
  // Blue Player
  1: {
    color: '#3498db',
    name: 'Blue',
    startIndex: 13,
    baseSlots: [
      { x: 1.5, y: 1.5 },
      { x: 3.5, y: 1.5 },
      { x: 1.5, y: 3.5 },
      { x: 3.5, y: 3.5 }
    ],
    homeStretch: [
      { x: 13, y: 7 },
      { x: 12, y: 7 },
      { x: 11, y: 7 },
      { x: 10, y: 7 },
      { x: 9, y: 7 }
    ]
  },
  // Green Player
  2: {
    color: '#2ecc71',
    name: 'Green',
    startIndex: 26,
    baseSlots: [
      { x: 1.5, y: 10.5 },
      { x: 3.5, y: 10.5 },
      { x: 1.5, y: 12.5 },
      { x: 3.5, y: 12.5 }
    ],
    homeStretch: [
      { x: 7, y: 13 },
      { x: 7, y: 12 },
      { x: 7, y: 11 },
      { x: 7, y: 10 },
      { x: 7, y: 9 }
    ]
  },
  // Yellow Player
  3: {
    color: '#f1c40f',
    name: 'Yellow',
    startIndex: 39,
    baseSlots: [
      { x: 10.5, y: 10.5 },
      { x: 12.5, y: 10.5 },
      { x: 10.5, y: 12.5 },
      { x: 12.5, y: 12.5 }
    ],
    homeStretch: [
      { x: 1, y: 7 },
      { x: 2, y: 7 },
      { x: 3, y: 7 },
      { x: 4, y: 7 },
      { x: 5, y: 7 }
    ]
  }
};

// Map center triangle finishing positions for players
const HOME_CENTER_TRIANGLES = {
  0: { p1: { x: 6, y: 6 }, p2: { x: 9, y: 6 }, p3: { x: 7.5, y: 7.5 } }, // Red center (Top)
  1: { p1: { x: 9, y: 6 }, p2: { x: 9, y: 9 }, p3: { x: 7.5, y: 7.5 } }, // Blue center (Right)
  2: { p1: { x: 6, y: 9 }, p2: { x: 9, y: 9 }, p3: { x: 7.5, y: 7.5 } }, // Green center (Bottom)
  3: { p1: { x: 6, y: 6 }, p2: { x: 6, y: 9 }, p3: { x: 7.5, y: 7.5 } }  // Yellow center (Left)
};

if (typeof module !== 'undefined') {
  module.exports = { BOARD_CELLS, SAFE_CELL_INDICES, PLAYERS_SETUP, HOME_CENTER_TRIANGLES };
}
