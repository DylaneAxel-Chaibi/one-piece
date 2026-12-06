import { startGame } from '../game/main.js';

startGame({ shipUrls: ['../public/ship.glb', '../../public/ship.glb'] }).catch((err) => {
  console.error(err);
  const el = document.getElementById('status-text');
  if (el) el.textContent = 'Error: ' + err.message;
});
