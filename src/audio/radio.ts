import type { TransportEvent } from '../game/transport';

const NUMBER = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];
const men = (n: number) => `${NUMBER[n] ?? n} ${n === 1 ? 'man' : 'men'}`;

/** What a squad says over the radio when this happens; null when it says nothing. */
export function radioCall(e: TransportEvent): string | null {
  switch (e.type) {
    case 'boarded': return e.men === 6 ? 'Squad aboard. Go.' : `${men(e.men)} aboard. Go.`;
    case 'landed': return 'Squad on the ground.';
    case 'cut': return 'Ropes away.';
    case 'attacking': return 'Moving in.';
    case 'marching': return `Heading for ${e.name}.`;
    case 'cutOff': return 'We have no way in on foot.';
    case 'captured': return `${e.name} is ours.`;
    case 'stranded': return `We are stranded. ${men(e.men)} left. Marking with orange smoke.`;
    case 'rescued': return 'Good to see you. Take us home.';
    case 'delivered': return 'Thanks for the lift.';
    default: return null;
  }
}
