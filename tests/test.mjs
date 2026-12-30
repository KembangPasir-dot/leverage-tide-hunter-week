import assert from 'node:assert';
import { ema, signalScore, targetFrac, capGross, stopTriggered, GROSS_CAP, NAME_CAP } from '../node/bot.mjs';

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok ${name}`); };

check('ema tracks a rising series', () => {
  assert.ok(ema([1, 2, 3, 4, 5], 3) > 3.5);
});

const rising = Array.from({ length: 72 }, (_, i) => {
  const c = 100 * Math.exp(i * 0.004);
  return { t: i, o: c, c, h: c * 1.001, l: c * 0.999 };
});
const falling = Array.from({ length: 72 }, (_, i) => {
  const c = 100 * Math.exp(-i * 0.004);
  return { t: i, o: c, c, h: c * 1.001, l: c * 0.999 };
});

check('rising tape scores positive', () => assert.ok(signalScore(rising).score >= 2));
check('falling tape scores negative', () => assert.ok(signalScore(falling).score <= -2));
check('short tape is flat', () => assert.equal(signalScore(rising.slice(0, 10)).score, 0));

check('aggressive sizing respects name cap', () => {
  assert.ok(Math.abs(targetFrac(3, 0.004)) <= NAME_CAP);
  assert.ok(targetFrac(3, 0.004) > 0.9);
  assert.equal(targetFrac(0, 0.01), 0);
  assert.ok(targetFrac(-2, 0.01) < -0.5);
});

check('gross cap scales pro-rata', () => {
  const capped = capGross(new Map([['BTC', 1.1], ['ETH', 1.1], ['SOL', -1.1], ['HYPE', 1.1]]));
  const gross = [...capped.values()].reduce((a, b) => a + Math.abs(b), 0);
  assert.ok(gross <= GROSS_CAP + 1e-9);
});

check('stops trigger both sides', () => {
  assert.ok(stopTriggered(1, 98, 100, 100));
  assert.ok(stopTriggered(-1, 102, 100, 100));
  assert.ok(!stopTriggered(1, 100.5, 100, 100.8));
  assert.ok(stopTriggered(1, 99.5, 100, 101));
});

check('volatility shrinks size', () => {
  assert.ok(Math.abs(targetFrac(2, 0.03)) < Math.abs(targetFrac(2, 0.008)));
});

console.log(`${passed} tests passed`);
