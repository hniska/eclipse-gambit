// Rival barks: short lines that a named rival says at key moments.
// One entry per rival id (see src/meta/rival.js). Each key has >= 4 lines,
// each line <= 60 characters, in simple English (ASD-STE100 style).

export const BARK_KEYS = [
  'intro', 'aiWinsDuel', 'aiLosesDuel', 'playerFlawless', 'playerNexus3',
  'aiCasts', 'aiDominates', 'aiLeaderHurt', 'gameWinAi', 'gameWinPlayer',
];

export const BARKS = {
  // Warden Oriel: calm, patient, a wall that waits for your mistake.
  warden: {
    intro: [
      'I am Warden Oriel. Come to me. I will wait.',
      'Take your time. I have all of it.',
      'Attack me. That is your first mistake.',
      'I do not hurry. You will make the error.',
    ],
    aiWinsDuel: [
      'You hit the wall. The wall stays.',
      'I waited. You made the error.',
      'Patience wins again.',
      'You were fast. I was ready.',
      'A good try. It was not enough.',
    ],
    aiLosesDuel: [
      'A crack in the wall. I will fix it.',
      'Good. You found a gap.',
      'One stone falls. The wall stays.',
      'I learn from this. Do you?',
    ],
    playerFlawless: [
      'Not one hit on you? I must look again.',
      'Clean. Too clean. I will watch you.',
      'No mistake from you. Not yet.',
      'Perfect. Now do it ten more times.',
    ],
    playerNexus3: [
      'Three nexus squares. Do not get greedy.',
      'You hold much. Can you keep it?',
      'Take the squares. I take the pieces.',
      'You spread thin. I see the gaps.',
    ],
    aiCasts: [
      'A small push. Nothing more.',
      'I use the tools I have.',
      'Magic at the right time. Only then.',
      'Now is the right time.',
    ],
    aiDominates: [
      'The nexus is mine. Come and take it.',
      'I hold the center. Try to break it.',
      'The gate is closed. You are outside.',
      'Hold. Hold. Hold. Then win.',
    ],
    aiLeaderHurt: [
      'I am hurt. The wall still stands.',
      'A deep cut. I will not fall.',
      'You hit hard. I hit last.',
      'I was hurt before. I am still here.',
    ],
    gameWinAi: [
      'The wall did not fall. Good game.',
      'You attacked. I waited. I won.',
      'Patience is stronger than speed.',
      'Well played. Come back stronger.',
    ],
    gameWinPlayer: [
      'The wall falls. You earned it.',
      'You were patient too. Well done.',
      'I waited too long. You win.',
      'Good game. Next time, I wait better.',
    ],
  },

  // Vex the Bold: loud, loves risk, bets everything on every move.
  gambler: {
    intro: [
      'Vex the Bold. I bet it all. Every time.',
      'Cards on the table. Let us play!',
      'I hope you like risk. I love it.',
      'All in, from the first move!',
    ],
    aiWinsDuel: [
      'Ha! The bet pays!',
      'Big risk, big win!',
      'You played safe. Safe loses.',
      'Again! Give me another one!',
      'Easy money.',
    ],
    aiLosesDuel: [
      'Lucky. Do it again.',
      'Bad hand. The next one is mine.',
      'I lose some. I win more.',
      'Ouch! Double or nothing?',
    ],
    playerFlawless: [
      'Not a scratch? Who taught you that?',
      'A clean win. I hate it. I like you.',
      'You did not even sweat. Rude.',
      'Flawless? Then I raise the bet.',
    ],
    playerNexus3: [
      'Three squares? I take all of them.',
      'Nice pile. I come for it.',
      'You hold a lot. You can lose a lot.',
      'Big stack. Big target.',
    ],
    aiCasts: [
      'Magic! Why not?',
      'Let us make this hot!',
      'One more card from my sleeve.',
      'Watch this!',
    ],
    aiDominates: [
      'The nexus is mine! Pay up!',
      'I own the center now!',
      'Look at my stack grow!',
      'The house wins. I am the house.',
    ],
    aiLeaderHurt: [
      'I am hurt. I still bet it all.',
      'Blood on the table. Fun!',
      'Close call! I love close calls.',
      'Hit me again. I dare you.',
    ],
    gameWinAi: [
      'All in, and I win! Again?',
      'The bet paid. Good game!',
      'Risk wins the day!',
      'You played well. I played bold.',
    ],
    gameWinPlayer: [
      'I lost it all. It was worth it!',
      'You win the pot. Next time, I win.',
      'Good game. I want a rematch!',
      'Bold was not enough today.',
    ],
  },

  // Sable Tidecaller: quiet, exact, reads patterns like the tide.
  caller: {
    intro: [
      'I am Sable. I read the tide, and you.',
      'Every move has a pattern. I see yours.',
      'The tide turns. So will this game.',
      'Move as you like. I will know.',
    ],
    aiWinsDuel: [
      'You moved the same way twice.',
      'I saw that dash before you did.',
      'The tide took you.',
      'Your pattern is clear now.',
      'Easy to read.',
    ],
    aiLosesDuel: [
      'A new pattern. Interesting.',
      'The tide pulls back. It returns.',
      'You surprised me. Once.',
      'I read you wrong. Not again.',
    ],
    playerFlawless: [
      'No pattern to read. Well done.',
      'Like water. I could not hold you.',
      'Flawless. I must look deeper.',
      'You move like the tide. Good.',
    ],
    playerNexus3: [
      'Three nexus squares. Your tide is high.',
      'High tide for you. It falls soon.',
      'You hold much. Tides go out.',
      'I see where you go next.',
    ],
    aiCasts: [
      'The tide answers me.',
      'Now the water moves.',
      'I call. The tide comes.',
      'Watch the current change.',
    ],
    aiDominates: [
      'The nexus flows to me now.',
      'The tide is mine. Hold your breath.',
      'The center belongs to the deep.',
      'You cannot stop the tide.',
    ],
    aiLeaderHurt: [
      'A wave hit me. I still stand.',
      'I bleed. The tide still turns.',
      'You found me. Can you finish?',
      'A deep cut. Deep water. I stay.',
    ],
    gameWinAi: [
      'The tide always wins. Good game.',
      'I read every move. Good game.',
      'Your pattern ended here.',
      'Calm water. My game.',
    ],
    gameWinPlayer: [
      'You broke the pattern. You win.',
      'The tide turns for you today.',
      'I could not read you. Well played.',
      'Good game. I will study you.',
    ],
  },
};
