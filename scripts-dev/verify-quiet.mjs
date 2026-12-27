import { evaluateDegradationState } from '../scripts/latency-monitor.js';
import { shouldShowActiveRouteChip } from '../scripts/active-route-chip.js';

let checks = 0;
let failures = 0;
const report = [];

function check(label, actual, expected) {
    checks += 1;
    const ok = Object.is(actual, expected);
    if (!ok) failures += 1;
    report.push(`${ok ? 'PASS' : 'FAIL'} | ${label} | esperado=${expected} obtido=${actual}`);
}

const COOLDOWN = 300000;

let state = {
    consecutiveBadCycles: 0,
    notified: false,
    lastNotifiedAt: 0,
};

state = evaluateDegradationState({
    ...state,
    average: 350,
    threshold: 300,
    requiredCycles: 3,
    now: 1000,
    cooldownMs: COOLDOWN,
});
check('QUIET-01 ciclo 1 acima → não notifica', state.shouldNotify, false);
check('QUIET-01 ciclo 1 contador', state.consecutiveBadCycles, 1);

state = evaluateDegradationState({
    ...state,
    average: 360,
    threshold: 300,
    requiredCycles: 3,
    now: 2000,
    cooldownMs: COOLDOWN,
});
check('QUIET-02 ciclo 2 acima → não notifica', state.shouldNotify, false);

state = evaluateDegradationState({
    ...state,
    average: 370,
    threshold: 300,
    requiredCycles: 3,
    now: 3000,
    cooldownMs: COOLDOWN,
});
check('QUIET-03 ciclo 3 acima → notifica 1x', state.shouldNotify, true);
check('QUIET-03 episódio marcado', state.notified, true);

for (let i = 0; i < 3; i += 1) {
    state = evaluateDegradationState({
        ...state,
        average: 400,
        threshold: 300,
        requiredCycles: 3,
        now: 10000 + i * 5000,
        cooldownMs: COOLDOWN,
    });
}
check('QUIET-04 mais 3 ciclos dentro do cooldown → NÃO spamma', state.shouldNotify, false);

state = evaluateDegradationState({
    ...state,
    average: 400,
    threshold: 300,
    requiredCycles: 3,
    now: 3000 + COOLDOWN,
    cooldownMs: COOLDOWN,
});
check('QUIET-05 ciclo após cooldown → notifica novamente', state.shouldNotify, false);

state = evaluateDegradationState({
    ...state,
    average: 400,
    threshold: 300,
    requiredCycles: 3,
    now: 3000 + COOLDOWN + 1000,
    cooldownMs: COOLDOWN,
});
state = evaluateDegradationState({
    ...state,
    average: 400,
    threshold: 300,
    requiredCycles: 3,
    now: 3000 + COOLDOWN + 2000,
    cooldownMs: COOLDOWN,
});
check('QUIET-05 completou 3 ciclos após cooldown → notifica', state.shouldNotify, true);

state = evaluateDegradationState({
    ...state,
    average: 80,
    threshold: 300,
    requiredCycles: 3,
    now: 400000,
    cooldownMs: COOLDOWN,
});
check('QUIET-06 recuperou → limpa episódio', state.notified, false);
check('QUIET-06 recuperou → zera contador', state.consecutiveBadCycles, 0);

check(
    'CHIP-01 startup alinhado primary → oculto',
    shouldShowActiveRouteChip({ notify: false, viewKind: 'primary', matchesCurrent: true }),
    false
);
check(
    'CHIP-02 startup alinhado radmin-only → oculto',
    shouldShowActiveRouteChip({ notify: false, viewKind: 'radmin-only', matchesCurrent: true }),
    false
);
check(
    'CHIP-03 troca pelo GM → visível',
    shouldShowActiveRouteChip({ notify: true, viewKind: 'primary', matchesCurrent: true }),
    true
);
check(
    'CHIP-04 divergência de rota → visível',
    shouldShowActiveRouteChip({ notify: false, viewKind: 'primary', matchesCurrent: false }),
    true
);
check(
    'CHIP-05 rota desconhecida → visível',
    shouldShowActiveRouteChip({ notify: false, viewKind: 'unknown', matchesCurrent: false }),
    true
);
check(
    'CHIP-06 failover radmin → visível',
    shouldShowActiveRouteChip({ notify: false, viewKind: 'radmin-fallback', matchesCurrent: true }),
    true
);
check(
    'CHIP-07 retrying → visível',
    shouldShowActiveRouteChip({ notify: false, viewKind: 'retrying', matchesCurrent: true }),
    true
);

console.log(report.join('\n'));
console.log(`\nResultado: ${checks} verificações, ${failures} falha(s)`);
if (failures > 0) process.exitCode = 1;
