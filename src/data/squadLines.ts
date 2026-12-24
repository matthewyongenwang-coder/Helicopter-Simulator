import type { TransportEvent } from '../game/transport';

const NUMBER = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];
const men = (n: number) => `${NUMBER[n] ?? n} ${n === 1 ? 'soldier' : 'soldiers'}`;
const km = (m: number) => (m < 1000 ? `${Math.round(m / 50) * 50} m` : `${(m / 1000).toFixed(1)} km`);

/** What a squad writes in the chat when this happens; null when it has nothing to say. */
export function squadLine(e: TransportEvent): string | null {
  switch (e.type) {
    case 'boarded': return `${men(e.men)} aboard. Go.`;
    case 'landed': return `${men(e.men)} on the ground.`;
    case 'cut': return `Ropes away. ${men(e.left)} still aboard.`;
    case 'attacking': return `Attacking ${e.name}.`;
    case 'marching': return `Heading for ${e.name}.`;
    case 'securing': return `Moving in to hold ${e.name}.`;
    case 'cutOff': return `We cannot reach ${e.name} on foot.`;
    case 'captured': return e.squad ? `${e.name} is ours.` : null;
    case 'stranded': return `We are stranded ${km(e.dist)} away. ${men(e.men)} left. Look for orange smoke.`;
    case 'rescued': return 'Good to see you. Take us to a supply point.';
    case 'delivered': return 'Thanks for the lift.';
    default: return null;
  }
}
