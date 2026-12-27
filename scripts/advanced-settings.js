import { MODULE_ID, SETTINGS, DEFAULTS } from './constants.js';
export const ADVANCED_SETTINGS = [
    {
        key: SETTINGS.LATENCY_INTERVAL,
        scope: 'world',
        min: DEFAULTS.MIN_INTERVAL_SECONDS,
        max: 90,
        step: 5,
        default: DEFAULTS.LATENCY_INTERVAL_SECONDS,
        labelKey: 'CONNGUARD.Settings.Interval.Name',
        hintKey: 'CONNGUARD.Settings.Interval.Hint',
    },
    {
        key: SETTINGS.DEGRADATION_THRESHOLD,
        scope: 'world',
        min: 100,
        max: 1e3,
        step: 50,
        default: DEFAULTS.DEGRADATION_THRESHOLD_MS,
        labelKey: 'CONNGUARD.Settings.DegradationThreshold.Name',
        hintKey: 'CONNGUARD.Settings.DegradationThreshold.Hint',
    },
    {
        key: SETTINGS.DEGRADATION_CYCLES,
        scope: 'world',
        min: 2,
        max: 10,
        step: 1,
        default: DEFAULTS.DEGRADATION_CYCLES,
        labelKey: 'CONNGUARD.Settings.DegradationCycles.Name',
        hintKey: 'CONNGUARD.Settings.DegradationCycles.Hint',
    },
    {
        key: SETTINGS.DIAGNOSTICS_HISTORY_SIZE,
        scope: 'world',
        min: 10,
        max: 100,
        step: 5,
        default: DEFAULTS.DIAGNOSTICS_HISTORY_SIZE,
        labelKey: 'CONNGUARD.Settings.HistorySize.Name',
        hintKey: 'CONNGUARD.Settings.HistorySize.Hint',
    },
    {
        key: SETTINGS.ROUTE_SCAN_TIMEOUT,
        scope: 'world',
        min: 800,
        max: 1e4,
        step: 100,
        default: DEFAULTS.ROUTE_SCAN_TIMEOUT_MS,
        labelKey: 'CONNGUARD.Settings.RouteScanTimeout.Name',
        hintKey: 'CONNGUARD.Settings.RouteScanTimeout.Hint',
    },
    {
        key: SETTINGS.FAILOVER_TIMEOUT,
        scope: 'world',
        min: 10,
        max: 120,
        step: 5,
        default: DEFAULTS.FAILOVER_TIMEOUT_SECONDS,
        labelKey: 'CONNGUARD.Settings.FailoverTimeout.Name',
        hintKey: 'CONNGUARD.Settings.FailoverTimeout.Hint',
    },
    {
        key: SETTINGS.RECONNECT_MAX_DELAY,
        scope: 'client',
        min: 3,
        max: 60,
        step: 1,
        default: DEFAULTS.RECONNECT_MAX_DELAY_SECONDS,
        labelKey: 'CONNGUARD.Settings.ReconnectMaxDelay.Name',
        hintKey: 'CONNGUARD.Settings.ReconnectMaxDelay.Hint',
    },
];
export function sanitizeAdvancedValue(def, raw) {
    if (raw === null || raw === undefined) return def.default;
    if (typeof raw === 'string' && raw.trim() === '') return def.default;
    const num = Number(raw);
    if (!Number.isFinite(num)) return def.default;
    const aligned = Math.round(num / def.step) * def.step;
    return Math.min(def.max, Math.max(def.min, aligned));
}
export function buildAdvancedFormHtml(values, t) {
    const group = (def) =>
        `\n      <div class="form-group">\n        <label for="connection-guard-adv-${def.key}">${t(def.labelKey)}</label>\n        <div class="form-fields">\n          <input\n            id="connection-guard-adv-${def.key}"\n            name="${def.key}"\n            type="number"\n            min="${def.min}"\n            max="${def.max}"\n            step="${def.step}"\n            value="${Number(values[def.key] ?? def.default)}"\n          />\n        </div>\n        <p class="notes">${t(def.hintKey)}</p>\n      </div>`;
    const world = ADVANCED_SETTINGS.filter((def) => def.scope === 'world')
        .map(group)
        .join('');
    const client = ADVANCED_SETTINGS.filter((def) => def.scope === 'client')
        .map(group)
        .join('');
    return `\n    <p class="notes">${t('CONNGUARD.Advanced.Intro')}</p>\n    <h3>${t('CONNGUARD.Advanced.SectionWorld')}</h3>\n    ${world}\n    <h3>${t('CONNGUARD.Advanced.SectionClient')}</h3>\n    ${client}\n  `;
}
export async function openAdvancedSettings() {
    if (game.user?.isGM !== true) {
        ui.notifications?.warn(game.i18n.localize('CONNGUARD.Advanced.GmOnly'));
        return null;
    }
    const values = {};
    for (const def of ADVANCED_SETTINGS) {
        values[def.key] = game.settings.get(MODULE_ID, def.key);
    }
    const result = await foundry.applications.api.DialogV2.input({
        window: {
            title: game.i18n.localize('CONNGUARD.Advanced.Title'),
        },
        content: buildAdvancedFormHtml(values, (key) => game.i18n.localize(key)),
        ok: game.i18n.localize('CONNGUARD.Advanced.Save'),
    });
    if (!result) return null;
    const changed = [];
    try {
        for (const def of ADVANCED_SETTINGS) {
            if (!(def.key in result)) continue;
            const next = sanitizeAdvancedValue(def, result[def.key]);
            if (next === game.settings.get(MODULE_ID, def.key)) continue;
            await game.settings.set(MODULE_ID, def.key, next);
            changed.push(def.key);
        }
    } catch (err) {
        console.warn(`${MODULE_ID} | falha ao salvar configurações avançadas`, err);
        ui.notifications?.error?.(game.i18n.localize('CONNGUARD.Advanced.SaveFailed'));
        return null;
    }
    ui.notifications?.info(
        game.i18n.format('CONNGUARD.Advanced.Saved', {
            count: changed.length,
        })
    );
    return changed;
}
