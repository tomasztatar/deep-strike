// Mission definitions for the "Silent War" (post-WWII) mode.
export const MODERN_MISSIONS = [
  {
    id: 'arctic',
    name: 'ARCTIC SHADOW',
    when: 'Under the polar ice · 1980s',
    boat: 'ssn', profile: 'arctic', env: 'arctic', radius: 6500, layer: 0, ambient: 0.85,
    desc: 'You command an attack submarine. Somewhere under the ice a ballistic-missile submarine is on patrol, with an escort. Find it, slip into its baffles and trail it without being heard. If the crisis escalates, you will have to stop the launch.',
    goal: 'Trail the SSBN for 5:00 undetected',
  },
  {
    id: 'deterrent',
    name: 'DETERRENT PATROL',
    when: 'Norwegian Sea · night · exercise',
    boat: 'ssbn', profile: 'ocean', env: 'night', radius: 7000, layer: 120, ambient: 1,
    desc: 'Now the roles are reversed: you command the missile boat. Hunter-killers, an ASW frigate with a helicopter, and patrol aircraft laying sonobuoys are all looking for you. Reach the launch box unseen, fire a test salvo, then vanish.',
    goal: 'Reach the launch box, launch 4 missiles, escape',
  },
  {
    id: 'baltic',
    name: 'BALTIC CABLE GUARD',
    when: 'Central Baltic · overcast · grey zone',
    boat: 'aip', profile: 'baltic', env: 'baltic', radius: 4600, layer: 55, ambient: 1, layerF: 0.42,
    desc: 'Hybrid war in shallow, murky water. A "research vessel" is launching seabed drones, and a shadow-fleet tanker is heading for the data cable. Your AIP boat is almost silent. Your rules of engagement do not let you fire on civilian ships, so you must catch them in the act, photograph the evidence and call in the coast guard.',
    goal: 'Keep the seabed infrastructure above 60% for 15:00',
    duration: 900,
  },
  {
    id: 'ghost',
    name: 'GHOST FLEET',
    when: 'Gulf approaches · night · escalation',
    boat: 'aip', profile: 'baltic', env: 'baltic_night', radius: 4600, layer: 55, ambient: 1, layerF: 0.42,
    desc: 'A mothership is laying charges on the gas pipeline and the offshore wind farm, and a hostile AIP submarine is guarding it. Gather the evidence and transmit it to get weapons released, then hunt the guard submarine while your drone defuses the charges.',
    goal: 'Get the mothership detained and sink the hostile submarine',
    duration: 1080,
  },
];
