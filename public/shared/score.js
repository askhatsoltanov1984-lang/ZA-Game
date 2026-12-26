// Счёт ZA-шки. Проигравший партию получает болт; три болта закрываются, и каждый
// из остальных ставит ему по щелбану. В золотой игре щелбаны — за каждый проигрыш.

export function addLoss(losses, { playerId, golden, others, game }) {
  const ordinary = losses.filter(l => l.playerId === playerId && !l.golden).length;
  const flicks = golden || (ordinary + 1) % 3 === 0 ? others : 0;
  return [...losses, { playerId, golden: Boolean(golden), flicks, game }];
}

export function stats(losses, playerId) {
  const mine = losses.filter(l => l.playerId === playerId);
  const ordinary = mine.filter(l => !l.golden).length;
  return {
    losses: mine.length,
    trios: Math.floor(ordinary / 3),
    bolts: ordinary % 3,
    golden: mine.length - ordinary,
    flicks: mine.reduce((sum, l) => sum + l.flicks, 0),
  };
}
