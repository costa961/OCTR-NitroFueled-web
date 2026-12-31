// The adventure for two: its trophy races, CTR and crystal challenges, relic races, races with a boss and cups are for two players (web/recomp/coop.c) as long as somebody holds a second
// controller, here or in an online session; in everything else of the adventure, which is for one, they take turns at the wheel.
const EVERY = 250, KEY = 'triangle (△, V on the keyboard)', GONE = 'Player 2 has left: their kart waits for them, and the race is over when Player 1 arrives.'
/** what runs, as game.two() says, and who holds the wheel -> the line to show, or '' */
export const told = (runs, wheel) => (runs === 1 ? `Player ${wheel + 1} is at the wheel. To take it: hold ${KEY}.` : '')
/** game: game.mjs's; input: input.mjs's; wanted(), turns(): the settings, turns false: player 1 drives where only one can; say(text): over the picture and to the friends */
export function adventure({ game, input, wanted, turns = () => true, say }) {
  let last = '', runs = 0
  const look = () => {
    const two = !!wanted() && input.there(1); runs = game.two(two); input.relay(two && runs === 1, turns()); input.stay(runs === 2)
    const line = two ? turns() ? told(runs, input.wheel()) : '' : runs === 2 && wanted() ? GONE : ''; if (line !== last && line) say(line); last = line
  }
  setInterval(look, EVERY); return { look, runs: () => runs }
}
