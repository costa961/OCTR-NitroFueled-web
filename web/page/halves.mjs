// An online session where two play and each sees only their own picture, as large as the screen: the game draws one twice as wide, whose
// halves are the two players' (it does so by itself when the screen is that wide); the host's page shows the left one, the friend's gets the right
// one. While the game is one picture (menus, a race alone) both see its middle. What the game lays over the picture, for a 16:9 screen, is put
// back here: a player's panels in their half, and what is for both (the menus, the results, the map between them) in each half.
/** a draw's copies, each [by, to, low, high]: x becomes x * by + to, and only what falls from low to high is seen; -1 to 1 */
const ALONE = [[0.5, 0, -1, 1]], BOTH = [[0.5, -0.5, -1, 0], [0.5, 0.5, 0, 1]], LEFT = [[0.5, -0.25, -1, 0]], RIGHT = [[0.5, 0.25, 0, 1]]
const MAP = 0.13, BETWEEN = [[0.5, -MAP / 2, -MAP, 0], [0.5, MAP / 2, 0, MAP]] // the map and the racers on it, at the side of each half towards the other
const OWN = [[0.5, -0.25, -0.75, -0.25], [0.5, 0.25, 0.25, 0.75]] // whose it is, is told by where it comes out
const BESIDE = [[1, -0.25, -0.75, -0.25], [1, 0.25, 0.25, 0.75]], BESIDE_BOTH = [[1, -0.5, -1, 0], [1, 0.5, 0, 1]]
const CLOCK = [[0.5, -0.065, -0.16, 0], [0.5, 0.08, 0, 0.16]] // a battle's time, with the watch at its left, there too
const middle = (at) => (at[0] + at[2]) / 2
/** what stands over a kart of the scene (an arrow, a name): as narrow as the panels, but where that kart is. parts: the place of each, when one draw
 *  has more; low, high: the half they are in -> as above, and how much higher, which part it begins with and how many it takes */
const over = (parts, [low, high]) => {
  const together = []
  parts.forEach((at, i) => { const last = together.at(-1); if (last && at[0] < last.at[2] && at[2] > last.at[0]) { ++last.many; last.at = [Math.min(at[0], last.at[0]), 0, Math.max(at[2], last.at[2]), 0] } else together.push({ at, from: i, many: 1 }) })
  return together.map(({ at, from, many }) => [0.5, middle(at) / 2, low, high, 0, from, many])
}
export function split() {
  let two = false, more = false, menu = false, wide = false, panels = false, film = false, title = false, named = false, map = null, drawn = 0
  return {
    /** a panel, by the part of a 16:9 picture it takes: [left, bottom, right, top], or null; relic: a relic race for two, whose crates are counted
     *  at the top between the two; parts(): the place of each of its squares, or null when it is one thing */
    panel(at, relic = false, parts = () => null) {
      if (!two || film) return ALONE
      panels = true; if (!at) return menu ? BOTH : OWN
      const [left, bottom, right, top] = at
      if (right - left < 0.01 && top - bottom > 1.9) return [] // the line between the two
      if (left < -0.98 && right > 0.98) { wide = true; return BOTH } // a menu's
      if (menu) return BOTH
      const high = (bottom + top) / 2
      if (left < -1.01 && right < 0.2 && high < -0.5) named = true // the track's name, which is still there as the race begins
      if (title || named) return BOTH
      if (top - bottom > 0.5 && left < 0 && right > 0 && right < 0.4 && Math.abs(high) < 0.2) map = at // a race's, which has no arrows over the karts
      if (map && left > map[0] - 0.04 && right < map[2] + 0.04 && bottom > map[1] - 0.05 && top < map[3] + 0.05) return BETWEEN // it, and who is on it
      // each player's are drawn in turn, what is over the karts first, and what is for both comes last
      if (!map && drawn !== 3 && Math.abs(high) < 0.42) {
        const all = parts() ?? [at]
        if (all.every((p) => p[2] - p[0] < 0.3 && p[3] - p[1] < 0.24)) return over(all, right <= 0.02 || (left < -0.02 && !(drawn & 1)) ? [-1, 0] : [0, 1])
      }
      if (Math.abs(high) > 0.6) drawn |= middle(at) < 0 ? 1 : 2
      if (left > -0.2 && right < 0.2 && bottom > 0.42 && top < 0.72) return CLOCK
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
    next(sharing) { two = sharing === 2; more = sharing > 2; menu = wide; title = named; wide = panels = film = named = false; map = null; drawn = 0 } }
}
/** the letters taken in a CTR challenge, which the game shows in the first player's half, over the fruit. at: the part of the picture one takes, or
 *  null; own: each player has a picture of their own -> where to, as above and how much higher, or null to leave it (in the results they are elsewhere) */
export function letters(at, own) {
  if (!at) return null
  const wide = own ? 2 : 1, x = (at[0] + at[2]) / 2 * wide, y = (at[1] + at[3]) / 2, T = 0.33 // where the middle one is, to the left
  if (Math.abs(x + T) > 0.17 || y < 0.4) return null
  return own ? [[1, T / 2 - 0.5, -1, 0], [1, T / 2 + 0.5, 0, 1]] : [[1, T, -1, 1, -y / 3]] // at the top of each picture; or below the fruit, between the two halves
}
