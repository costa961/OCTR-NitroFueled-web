// An online session where two play and each sees only their own picture, as large as the screen: the game draws one twice as wide, whose
// halves are the two players' (it does so by itself when the screen is that wide); the host's page shows the left one, the friend's gets the right
// one. While the game is one picture (menus, a race alone) both see its middle. What the game lays over the picture, for a 16:9 screen, is put
// back here: a player's panels in their half, and what is for both (the menus, the results, the map between them) in each half.
/** a draw's copies, each [by, to, low, high]: x becomes x * by + to, and only what falls from low to high is seen; -1 to 1 */
const ALONE = [[0.5, 0, -1, 1]], BOTH = [[0.5, -0.5, -1, 0], [0.5, 0.5, 0, 1]], LEFT = [[0.5, -0.25, -1, 0]], RIGHT = [[0.5, 0.25, 0, 1]]
const MAP = 0.13, BETWEEN = [[0.5, -MAP / 2, -MAP, 0], [0.5, MAP / 2, 0, MAP]] // the map and the racers on it, at the side of each half towards the other
const OWN = [[0.5, -0.25, -0.75, -0.25], [0.5, 0.25, 0.25, 0.75]] // whose it is, is told by where it comes out
const BESIDE = [[1, -0.25, -0.75, -0.25], [1, 0.25, 0.25, 0.75]], BESIDE_BOTH = [[1, -0.5, -1, 0], [1, 0.5, 0, 1]]
export function split() {
  let two = false, more = false, menu = false, wide = false, panels = false, film = false
  return {
    /** a panel, by the part of a 16:9 picture it takes: [left, bottom, right, top], or null; relic: a relic race for two, whose crates are counted
     *  at the top between the two */
    panel(at, relic = false) {
      if (!two || film) return ALONE
      panels = true; if (!at) return menu ? BOTH : OWN
      const [left, bottom, right, top] = at
      if (right - left < 0.01 && top - bottom > 1.9) return [] // the line between the two
      if (left < -0.98 && right > 0.98) { wide = true; return BOTH } // a menu's
      if (menu) return BOTH
      if (left > -0.11 && right < 0.11 && Math.abs(bottom + top) < 1) return BETWEEN
      if (relic && bottom > 0.6 && left > -0.25 && right < 0.25) return BOTH
      if (right <= 0.02) return LEFT
      if (left >= -0.02) return RIGHT
      return left < -0.45 || right > 0.15 ? BOTH : BETWEEN
    },
    /** something else drawn after the panels (the fruit beside its number, a relic race's crate), which the game has made as narrow as they are: where to, or null when it is of the scene */
    beside: (relic = false) => (!two || film || !panels ? null : menu || relic ? BESIDE_BOTH : BESIDE),
    /** a film is on, one for both, in the middle of the picture (gpu.mjs) */
    film() { film = true },
    /** the part of the picture for the host (0) and for the friend (1): [where it starts, how much of the width] */
    region: (whose) => more ? [0, 1] : [two && !film ? whose / 2 : 0.25, 0.5],
    /** a new picture, with so many players in it */
    next(sharing) { two = sharing === 2; more = sharing > 2; menu = wide; wide = panels = film = false } }
}
/** the letters taken in a CTR challenge, which the game shows in the first player's half, over the fruit. at: the part of the picture one takes, or
 *  null; own: each player has a picture of their own -> where to, as above and how much higher, or null to leave it (in the results they are elsewhere) */
export function letters(at, own) {
  if (!at) return null
  const wide = own ? 2 : 1, x = (at[0] + at[2]) / 2 * wide, y = (at[1] + at[3]) / 2, T = 0.33 // where the middle one is, to the left
  if (Math.abs(x + T) > 0.17 || y < 0.4) return null
  return own ? [[1, T / 2 - 0.5, -1, 0], [1, T / 2 + 0.5, 0, 1]] : [[1, T, -1, 1, -y / 3]] // at the top of each picture; or below the fruit, between the two halves
}
