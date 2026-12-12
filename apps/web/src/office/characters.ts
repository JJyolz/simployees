import { Assets, Rectangle, Texture } from 'pixi.js';
import first from './team-a.png';
import second from './team-b.png';
import gait from './gait.png';
import meeting from './meeting.png';
import activity from './activity.png';

export interface Character { standing: Texture; seated: Texture[]; walking: Texture[]; facing: Texture[] }

export async function loadCharacters() {
  const sheets = await Promise.all([first, second, gait, activity, meeting].map(url => Assets.load<Texture>(url)));
  const frame = (sheet: number, x: number, y: number, width: number, height: number) =>
    new Texture({ source: sheets[sheet]!.source, frame: new Rectangle(x, y, width, height) });
  const characters = Array.from({ length: 8 }, (_, i) => {
    // The gait sheet has wider outer margins. Align each phase at the soles.
    const center = [124, 309, 495, 680, 865, 1050, 1238, 1427][i]!;
    const left = [42, 233, 418, 604, 789, 975, 1164, 1346][i]!;
    return {
      facing: [30, 285, 540].map(y => frame(4, left, y, 178, 254)),
      standing: frame(i % 2, Math.floor(i / 2) * 384 + 32, 0, 320, 345),
      seated: [0, 256, 512, 768].map(y => frame(3, i * 192, y, 192, 256)),
      walking: [245, 496, 738, 997].map(base => frame(2, center - 89, base - 230, 178, 230)),
    };
  });
  return { characters, front: frame(4, 35, 810, 168, 194), back: frame(4, 962, 810, 168, 194) };
}
