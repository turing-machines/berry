const ANSI = {
  reset: '\u001b[0m',
  bold: '\u001b[1m',
  green: '\u001b[92m',
  red: '\u001b[91m',
  yellow: '\u001b[93m',
  cyan: '\u001b[96m',
  grey: '\u001b[90m',
};

const CAUSE_TEXT = {
  wall: 'hit the wall',
  self: 'bit its own tail',
  rival: 'ran into the rival',
  'head-on': 'head-on collision',
};

export function render(game, paused) {
  const W = game.width;
  const H = game.height;
  const cells = Array.from({ length: H }, () => new Array(W).fill(null));
  const put = (x, y, ch, color) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    cells[y][x] = { ch, color };
  };

  const skins = [
    { sn: game.player, head: '@', body: 'o', live: ANSI.bold + ANSI.green, tint: ANSI.green },
    { sn: game.enemy, head: 'X', body: 'x', live: ANSI.bold + ANSI.red, tint: ANSI.red },
  ];
  for (const { sn, head, body, live, tint } of skins) {
    const color = sn.alive ? tint : ANSI.grey;
    for (let i = sn.body.length - 1; i >= 1; i -= 1) put(sn.body[i].x, sn.body[i].y, body, color);
    put(sn.body[0].x, sn.body[0].y, sn.alive ? head : '+', sn.alive ? live : ANSI.grey);
  }
  if (game.food) put(game.food.x, game.food.y, '*', ANSI.bold + ANSI.yellow);

  let overlay = null;
  if (game.over) {
    if (game.result === 'win') overlay = [{ text: 'YOU WIN!', color: ANSI.bold + ANSI.green }];
    else if (game.result === 'lose') overlay = [{ text: 'THE AI WINS', color: ANSI.bold + ANSI.red }];
    else overlay = [{ text: 'DRAW', color: ANSI.bold + ANSI.yellow }];
    overlay.push({ text: `you ${game.player.score} : ${game.enemy.score} ai`, color: '' });
    const loser = game.result === 'lose' ? game.player : game.result === 'win' ? game.enemy : null;
    const reason = loser && loser.cause ? CAUSE_TEXT[loser.cause] : null;
    if (reason) overlay.push({ text: reason, color: ANSI.grey });
  } else if (paused) {
    overlay = [{ text: 'PAUSED', color: ANSI.bold + ANSI.yellow }];
  }
  if (overlay) {
    const firstRow = Math.floor(H / 2) - Math.floor(overlay.length / 2);
    overlay.forEach((line, i) => {
      const y = firstRow + i;
      const text = line.text.slice(0, Math.max(0, W - 2));
      const x0 = Math.floor((W - text.length) / 2);
      for (let x = 0; x < W; x += 1) put(x, y, ' ', '');
      for (let j = 0; j < text.length; j += 1) put(x0 + j, y, text[j], line.color);
    });
  }

  const lines = [];
  lines.push(ANSI.grey + '┌' + '─'.repeat(W) + '┐' + ANSI.reset);
  for (let y = 0; y < H; y += 1) {
    let row = ANSI.grey + '│' + ANSI.reset;
    for (let x = 0; x < W; x += 1) {
      const c = cells[y][x];
      if (!c) row += ' ';
      else row += c.color ? c.color + c.ch + ANSI.reset : c.ch;
    }
    row += ANSI.grey + '│' + ANSI.reset;
    lines.push(row);
  }
  lines.push(ANSI.grey + '└' + '─'.repeat(W) + '┘' + ANSI.reset);

  const compact = W + 2 < 58;
  const hud = compact
    ? `${ANSI.bold}${ANSI.green}Y${game.player.score}${ANSI.reset}${ANSI.grey}(${game.player.body.length})${ANSI.reset}` +
      `  ${ANSI.bold}${ANSI.red}A${game.enemy.score}${ANSI.reset}${ANSI.grey}(${game.enemy.body.length})${ANSI.reset}`
    : `${ANSI.bold}${ANSI.green}YOU${ANSI.reset} ${ANSI.green}${game.player.score}${ANSI.reset}` +
      ` ${ANSI.grey}len ${game.player.body.length}${ANSI.reset}` +
      `${ANSI.grey}   vs   ${ANSI.reset}` +
      `${ANSI.bold}${ANSI.red}AI${ANSI.reset} ${ANSI.red}${game.enemy.score}${ANSI.reset}` +
      ` ${ANSI.grey}len ${game.enemy.body.length}${ANSI.reset}`;
  lines.push(hud);

  let footer;
  if (game.over) {
    footer = compact
      ? `${ANSI.cyan}R${ANSI.reset}${ANSI.grey}again${ANSI.reset}  ${ANSI.cyan}Q${ANSI.reset}${ANSI.grey}quit${ANSI.reset}`
      : `${ANSI.cyan}R${ANSI.reset} ${ANSI.grey}play again${ANSI.reset}   ${ANSI.cyan}Q${ANSI.reset} ${ANSI.grey}quit${ANSI.reset}`;
  } else if (compact) {
    footer = `${ANSI.grey}arrows${ANSI.reset}  ${ANSI.cyan}P${ANSI.reset}  ${ANSI.cyan}R${ANSI.reset}  ${ANSI.cyan}Q${ANSI.reset}`;
  } else {
    footer =
      `${ANSI.grey}arrows / WASD${ANSI.reset} ${ANSI.grey}move${ANSI.reset}   ` +
      `${ANSI.cyan}P${ANSI.reset} ${ANSI.grey}pause${ANSI.reset}   ` +
      `${ANSI.cyan}R${ANSI.reset} ${ANSI.grey}restart${ANSI.reset}   ` +
      `${ANSI.cyan}Q${ANSI.reset} ${ANSI.grey}quit${ANSI.reset}`;
  }
  lines.push(footer);

  return lines;
}
