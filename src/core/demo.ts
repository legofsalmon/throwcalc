import { Scene, makeBox, makePerson, makeProjector, makeScreen } from './types';

/** Starting layout: a small stage with an upstage screen, a front projector
 *  flown on a truss, and a performer standing close enough to cast a shadow. */
export function demoScene(): Scene {
  const screen = makeScreen({ name: 'Upstage screen', position: { x: 0, y: 1.8, z: -4 }, width: 4.8, height: 2.7 });
  return {
    version: 1,
    name: 'Demo stage',
    units: 'm',
    items: [
      screen,
      makeProjector({
        name: 'FOH projector', position: { x: 0, y: 4.2, z: 3.5 },
        throwRatio: 7.5 / 4.8, shiftV: (3.15 - 4.2) / 2.7, lumens: 12000, resX: 1920, resY: 1080, targetId: screen.id,
      }),
      makeBox('riser', { name: 'Stage', position: { x: 0, y: 0, z: -2 }, width: 8, height: 0.6, depth: 5 }),
      makeBox('truss', { name: 'Front truss', position: { x: 0, y: 4.45, z: 3.9 }, width: 9 }),
      makeBox('speaker', { name: 'PA left', position: { x: -4.6, y: 0, z: 0.2 } }),
      makeBox('speaker', { name: 'PA right', position: { x: 4.6, y: 0, z: 0.2 } }),
      makeBox('monitor', { name: 'Monitor wedge', position: { x: 0.8, y: 0.6, z: -2.3 } }),
      makePerson({ name: 'Performer', position: { x: 0.8, y: 0.6, z: -3.5 } }),
      makePerson({ name: 'Audience member', position: { x: -1.5, y: 0, z: 7 } }),
    ],
  };
}
