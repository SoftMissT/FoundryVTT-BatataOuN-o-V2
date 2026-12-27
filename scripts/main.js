import { MODULE_ID, SOCKET_EVENT, SOCKET_MESSAGES, JOURNAL_TYPES, SETTINGS } from './constants.js';
import { registerSettings, setMenuDependencies } from './settings.js';
import { LatencyMonitor } from './latency-monitor.js';
import { DiagnosticsStore } from './diagnostics.js';
import { ReconnectManager } from './reconnect-manager.js';
import { PlayerListUI } from './player-list-ui.js';
import { JournalLogger } from './journal-logger.js';
import { ActiveRouteChip } from './active-route-chip.js';
import { RouteRedundancyManager } from './route-redundancy-manager.js';
import { WorldGate } from './world-gate.js';
const journal = new JournalLogger();
let worldGate = null;
Hooks.on('getSceneControlButtons', (controls) => {
    worldGate?.registerSceneControl(controls);
});
Hooks.once('init', () => {
    console.log(`${MODULE_ID} | inicializando`);
    journal.log(JOURNAL_TYPES.LIFECYCLE, {
        message: 'Módulo inicializado',
    });
    registerSettings();
});

function handleSample(payload, diagnostics, playerListUI, journalRef) {
    diagnostics.recordSample(payload);
    playerListUI.refresh(payload.userId);
    const userName = game.users.get(payload.userId)?.name ?? payload.userId;
    journalRef.log(JOURNAL_TYPES.LATENCY, {
        ...payload,
        userName,
    });
}

function handleSocketMessage(payload, diagnostics, playerListUI, journalRef) {
    if (!payload) return;
    if (payload.type === SOCKET_MESSAGES.ROUTE_SCAN_RESULT) {
        diagnostics.recordRouteReport(payload.report);
        journalRef.log(JOURNAL_TYPES.ROUTE, payload.report);
        return;
    }
    if (payload.userId && Object.prototype.hasOwnProperty.call(payload, 'average')) {
        handleSample(payload, diagnostics, playerListUI, journalRef);
    }
}

function applyAbyssTheme() {
    const enabled = game.settings.get(MODULE_ID, SETTINGS.ABYSS_THEME);
    document.body.classList.toggle('connection-guard-abyss-theme', Boolean(enabled));
}
const ABYSS_THEME_KEY = `${MODULE_ID}.${SETTINGS.ABYSS_THEME}`;
const onThemeSettingUpdate = (doc) => {
    if (doc.key === ABYSS_THEME_KEY) applyAbyssTheme();
};
Hooks.once('ready', () => {
    console.log(`${MODULE_ID} | pronto`);
    journal.log(JOURNAL_TYPES.LIFECYCLE, {
        message: 'Módulo pronto',
    });
    const diagnostics = new DiagnosticsStore();
    const playerListUI = new PlayerListUI(diagnostics);
    const reconnectManager = new ReconnectManager(diagnostics, journal);
    const redundancyManager = new RouteRedundancyManager(journal);
    redundancyManager.initialize();
    redundancyManager.start();
    const activeRouteChip = new ActiveRouteChip(journal, redundancyManager);
    worldGate = new WorldGate(journal);
    worldGate.start();
    ui.controls?.render({
        force: true,
        reset: true,
    });
    setMenuDependencies(diagnostics, journal);
    applyAbyssTheme();
    Hooks.on('updateSetting', onThemeSettingUpdate);
    playerListUI.registerHooks();
    reconnectManager.start();
    activeRouteChip.start();
    const monitor = new LatencyMonitor(
        (payload) => handleSample(payload, diagnostics, playerListUI, journal),
        (alert) => {
            diagnostics.recordDegradation(alert.userId, alert.rtt, alert.cycles);
            ui.notifications?.warn(
                game.i18n.format('CONNGUARD.Notif.Degradation', {
                    rtt: alert.rtt,
                    cycles: alert.cycles,
                })
            );
            journal.log(JOURNAL_TYPES.DEGRADATION, alert);
        }
    );
    const onSocketMessage = (payload) =>
        handleSocketMessage(payload, diagnostics, playerListUI, journal);
    game.socket?.on(SOCKET_EVENT, onSocketMessage);
    const sweepIntervalId = setInterval(() => {
        diagnostics.sweepStale(monitor.intervalMs ?? 2e4);
        for (const [userId, data] of diagnostics.getAllUsers().entries()) {
            playerListUI.refresh(userId);
            if (data.stale) {
                const userName = game.users.get(userId)?.name ?? userId;
                journal.log(JOURNAL_TYPES.STALE, {
                    userId,
                    userName,
                    lastSeen: data.lastSeen,
                });
            }
        }
    }, 1e4);
    monitor.start();
    Hooks.once('shutdown', () => {
        console.log(`${MODULE_ID} | shutdown limpando recursos`);
        monitor.stop();
        reconnectManager.stop();
        playerListUI.destroy();
        activeRouteChip.stop();
        redundancyManager.stop();
        worldGate?.stop();
        worldGate = null;
        Hooks.off('updateSetting', onThemeSettingUpdate);
        clearInterval(sweepIntervalId);
        game.socket?.off(SOCKET_EVENT, onSocketMessage);
        document.body.classList.remove('connection-guard-abyss-theme');
        journal.clear();
    });
});
