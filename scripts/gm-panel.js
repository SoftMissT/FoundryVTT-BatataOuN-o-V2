import { MODULE_ID, MODULE_TITLE, SETTINGS, SERVICE_CATALOG } from './constants.js';
import { resolveConnectionVerdict } from './panel-verdict.js';
import {
    escapeHtml,
    getConfiguredRouteProfiles,
    getActiveRoute,
    setActiveRoute,
    clearActiveRoute,
    routeConnectionState,
} from './route-profiles.js';
export class GmPanel {
    #diagnostics;
    #journal;
    #dialog = null;
    constructor(diagnostics, journal) {
        this.#diagnostics = diagnostics;
        this.#journal = journal;
    }
    async render(_force) {
        const rows = this.#collectRows();
        const alerts = this.#diagnostics?.getDegradationAlerts() ?? [];
        const threshold = game.settings.get(MODULE_ID, SETTINGS.DEGRADATION_THRESHOLD);
        const verdict = resolveConnectionVerdict(
            rows.map((row) => ({
                hasData: Boolean(row.data),
                stale: row.data?.stale === true,
                average: row.data?.average ?? null,
            })),
            alerts.length,
            threshold
        );
        const routeOracle = this.#buildRouteOracle();
        const drops = this.#buildDrops();
        const degradation = this.#buildDegradation();
        const journalInfo = this.#journal
            ? `<p class="connguard-muted">${game.i18n.format('CONNGUARD.Panel.JournalEntries', { count: this.#journal.entryCount })}</p>`
            : '';
        const content = `\n      <section class="connguard-panel connguard-abyss connguard-gm-panel">\n        ${this.#buildVerdictBlock(verdict)}\n\n        <details class="connguard-details">\n          <summary>${game.i18n.localize('CONNGUARD.Panel.DetailsSummary')}</summary>\n\n          <h3>${game.i18n.localize('CONNGUARD.Panel.UsersTitle')}</h3>\n\n          <div class="connguard-table-wrap">\n            <table class="connguard-table">\n              <thead>\n                <tr>\n                  <th>${game.i18n.localize('CONNGUARD.Panel.User')}</th>\n                  <th>${game.i18n.localize('CONNGUARD.Panel.Latency')}</th>\n                  <th>${game.i18n.localize('CONNGUARD.Panel.Jitter')}</th>\n                  <th>${game.i18n.localize('CONNGUARD.Panel.Loss')}</th>\n                  <th>${game.i18n.localize('CONNGUARD.Panel.Status')}</th>\n                </tr>\n              </thead>\n              <tbody>${this.#buildRowsHtml(rows)}</tbody>\n            </table>\n          </div>\n\n          ${this.#buildActiveRouteSection()}\n\n          ${routeOracle}\n\n          <h3>${game.i18n.localize('CONNGUARD.Panel.DropsTitle')}</h3>\n          ${drops}\n\n          ${degradation}\n\n          <hr>\n\n          <h3>${game.i18n.localize('CONNGUARD.Panel.JournalTitle')}</h3>\n          ${journalInfo}\n        </details>\n      </section>\n    `;
        const dialog = new foundry.applications.api.DialogV2({
            window: {
                title: `${MODULE_TITLE} ${game.i18n.localize('CONNGUARD.Panel.WindowTitle')}`,
            },
            content,
            buttons: [
                {
                    action: 'openJournalExporter',
                    label: game.i18n.localize('CONNGUARD.Panel.ExportJournal'),
                    callback: () => this.#openJournalExporter(),
                },
                {
                    action: 'close',
                    label: game.i18n.localize('CONNGUARD.Panel.Close'),
                    default: true,
                },
            ],
            position: {
                width: 820,
            },
        });
        await dialog.render({
            force: true,
        });
        this.#dialog = dialog;
        dialog.element?.addEventListener('click', (event) => {
            const setButton = event.target.closest('[data-connguard-set-active]');
            if (setButton) {
                const profile = getConfiguredRouteProfiles().find(
                    (item) => item.id === setButton.dataset.connguardSetActive
                );
                if (profile) this.#selectActiveRoute(profile);
                return;
            }
            const clearButton = event.target.closest('[data-connguard-clear-active]');
            if (clearButton) this.#clearActiveRoute();
        });
        return new Promise((resolve) => {
            dialog.addEventListener('close', () => resolve('close'));
        });
    }
    #buildActiveRouteSection() {
        const active = getActiveRoute();
        const activeState = active ? routeConnectionState(active) : null;
        const profiles = getConfiguredRouteProfiles().filter((profile) => profile.id !== 'current');
        const activeBlock = active
            ? `\n        <div id="connguard-active-route-block" class="connguard-active-route-banner">\n          <div>\n            <strong>${game.i18n.localize('CONNGUARD.Service.ActiveTitle')}</strong>\n            <span>${escapeHtml(active.label)}${active.requiresVpn ? ` · ${game.i18n.localize('CONNGUARD.Service.RequiresVpn')}` : ''} · ${activeState?.matchesCurrent ? game.i18n.localize('CONNGUARD.Service.Current') : game.i18n.localize('CONNGUARD.Service.DifferentRoute')}</span>\n            ${activeState?.matchesCurrent ? '' : `<small>${game.i18n.localize('CONNGUARD.Service.ReloadHint')}</small>`}\n          </div>\n          <div class="connguard-active-route-actions">\n            <a href="${escapeHtml(active.url)}" target="_blank" rel="noreferrer">\n              ${game.i18n.localize('CONNGUARD.Route.Open')}\n            </a>\n            <button\n              type="button"\n              class="connguard-clear-active"\n              data-connguard-clear-active="1"\n            >${game.i18n.localize('CONNGUARD.Service.ClearActive')}</button>\n          </div>\n        </div>\n      `
            : `\n        <div id="connguard-active-route-block" class="connguard-muted">\n          ${game.i18n.localize('CONNGUARD.Service.ActiveNone')}\n        </div>\n      `;
        const listRows = profiles
            .map((profile) => {
                const isActive = profile.id === active?.id;
                const service = SERVICE_CATALOG[profile.type];
                const hint = service?.hintKey ? game.i18n.localize(service.hintKey) : '';
                const hintAttr = hint ? ` title="${escapeHtml(hint)}"` : '';
                return `\n          <tr id="connguard-route-config-row--${profile.id}" class="${isActive ? 'connguard-route-active-row' : ''}">\n            <td>\n              <a href="${escapeHtml(profile.url)}" target="_blank" rel="noreferrer"${hintAttr}>\n                ${escapeHtml(profile.label)}\n              </a>\n            </td>\n            <td>${escapeHtml(profile.type)}</td>\n            <td>\n              <button\n                type="button"\n                class="connguard-set-active"\n                data-connguard-set-active="${escapeHtml(profile.id)}"\n                ${isActive ? 'disabled' : ''}\n              >${game.i18n.localize('CONNGUARD.Service.SetActive')}</button>\n            </td>\n          </tr>\n        `;
            })
            .join('');
        if (!profiles.length) {
            return `<div id="connguard-active-route-section">${activeBlock}</div>`;
        }
        return `\n      <div id="connguard-active-route-section">\n        <h3>${game.i18n.localize('CONNGUARD.Service.ActiveTitle')}</h3>\n        ${activeBlock}\n        <div class="connguard-table-wrap">\n          <table class="connguard-table connguard-route-table">\n            <thead>\n              <tr>\n                <th>${game.i18n.localize('CONNGUARD.Route.Label')}</th>\n                <th>${game.i18n.localize('CONNGUARD.Route.Type')}</th>\n                <th>${game.i18n.localize('CONNGUARD.Service.ActiveTitle')}</th>\n              </tr>\n            </thead>\n            <tbody>${listRows}</tbody>\n          </table>\n        </div>\n      </div>\n    `;
    }
    async #selectActiveRoute(profile) {
        const route = await setActiveRoute(profile);
        if (!route) return;
        ui.notifications.info(
            game.i18n.format('CONNGUARD.Service.ActiveSet', {
                label: route.label,
            })
        );
        this.#refreshActiveRouteSection();
    }
    async #clearActiveRoute() {
        await clearActiveRoute();
        ui.notifications.info(game.i18n.localize('CONNGUARD.Service.ActiveCleared'));
        this.#refreshActiveRouteSection();
    }
    #refreshActiveRouteSection() {
        const root = this.#dialog?.element;
        if (!root) return;
        const section = root.querySelector('#connguard-active-route-section');
        if (section) section.outerHTML = this.#buildActiveRouteSection();
    }
    #collectRows() {
        const diagnostics = this.#diagnostics;
        const rows = [];
        for (const user of game.users) {
            const data = diagnostics?.getUserData(user.id) ?? null;
            const statusKey = !data
                ? 'CONNGUARD.Panel.StatusUnknown'
                : data.stale
                  ? 'CONNGUARD.Panel.StatusNoResponse'
                  : 'CONNGUARD.Panel.StatusOk';
            rows.push({
                user,
                data,
                statusKey,
            });
        }
        return rows;
    }
    #buildRowsHtml(rows) {
        if (!rows.length) return '';
        return rows
            .map(
                ({ user, data, statusKey }) =>
                    `\n        <tr>\n          <td>\n            <strong>${foundry.utils.escapeHTML(user.name)}</strong>\n            ${user.isGM ? ` <span class="connguard-pill">${game.i18n.localize('CONNGUARD.Panel.GMSuffix')}</span>` : ''}\n          </td>\n          <td>${data ? `${data.average}ms` : '—'}</td>\n          <td>${data?.jitter ?? '—'}</td>\n          <td>${data ? `${data.lossPct}%` : '—'}</td>\n          <td>${game.i18n.localize(statusKey)}</td>\n        </tr>\n      `
            )
            .join('');
    }
    #buildVerdictBlock(verdict) {
        const key =
            {
                ok: 'AllGood',
                attention: 'Attention',
                problem: 'Problem',
            }[verdict.level] ?? 'AllGood';
        const icon =
            {
                ok: 'fa-circle-check',
                attention: 'fa-triangle-exclamation',
                problem: 'fa-circle-exclamation',
            }[verdict.level] ?? 'fa-circle-check';
        const action =
            verdict.level === 'problem'
                ? 'CONNGUARD.Panel.Action.Reload'
                : verdict.level === 'attention'
                  ? 'CONNGUARD.Panel.Action.TestRoutes'
                  : null;
        return `\n      <div class="connguard-verdict connguard-verdict--${verdict.level}">\n        <i class="fa-solid ${icon} connguard-verdict-icon" aria-hidden="true"></i>\n        <div class="connguard-verdict-body">\n          <h2>${game.i18n.localize(`CONNGUARD.Panel.Verdict.${key}`)}</h2>\n          <p>${game.i18n.localize(`CONNGUARD.Panel.Verdict.${key}Hint`)}</p>\n          ${action ? `<p class="connguard-verdict-action"><i class="fa-solid fa-arrow-right" aria-hidden="true"></i> ${game.i18n.localize(action)}</p>` : ''}\n        </div>\n      </div>`;
    }
    #buildRouteOracle() {
        const diagnostics = this.#diagnostics;
        const reports = diagnostics?.getAllRouteReports?.() ?? new Map();
        if (!reports.size) {
            return `\n        <h3>${game.i18n.localize('CONNGUARD.Route.MatrixTitle')}</h3>\n        <p class="connguard-muted">${game.i18n.localize('CONNGUARD.Route.MatrixEmpty')}</p>\n      `;
        }
        const rows = [];
        for (const user of game.users) {
            const report = reports.get(user.id);
            const best = diagnostics.getBestRouteForUser(user.id);
            if (!report) {
                rows.push(
                    `\n          <tr>\n            <td>${foundry.utils.escapeHTML(user.name)}</td>\n            <td>—</td>\n            <td>—</td>\n            <td>—</td>\n            <td>${game.i18n.localize('CONNGUARD.Route.NotScanned')}</td>\n          </tr>\n        `
                );
                continue;
            }
            rows.push(
                `\n        <tr class="${best?.cssClass ?? 'connguard-route-sealed'}">\n          <td>${foundry.utils.escapeHTML(user.name)}</td>\n          <td>\n            ${best ? `<a href="${escapeHtml(best.url)}" target="_blank" rel="noreferrer">${escapeHtml(best.label)}</a>` : '—'}\n          </td>\n          <td>${escapeHtml(best?.type ?? '—')}</td>\n          <td>${best?.medianMs ?? '—'}${best?.medianMs ? 'ms' : ''}</td>\n          <td>\n            ${best ? `${best.score} · ${game.i18n.localize(best.statusKey)}` : game.i18n.localize('CONNGUARD.Route.NoReachable')}\n          </td>\n        </tr>\n      `
            );
        }
        return `\n      <h3>${game.i18n.localize('CONNGUARD.Route.MatrixTitle')}</h3>\n      <div class="connguard-table-wrap">\n        <table class="connguard-table connguard-route-table">\n          <thead>\n            <tr>\n              <th>${game.i18n.localize('CONNGUARD.Panel.User')}</th>\n              <th>${game.i18n.localize('CONNGUARD.Route.Best')}</th>\n              <th>${game.i18n.localize('CONNGUARD.Route.Type')}</th>\n              <th>${game.i18n.localize('CONNGUARD.Route.Median')}</th>\n              <th>${game.i18n.localize('CONNGUARD.Route.StatusLabel')}</th>\n            </tr>\n          </thead>\n          <tbody>${rows.join('')}</tbody>\n        </table>\n      </div>\n    `;
    }
    #buildDrops() {
        const diagnostics = this.#diagnostics;
        const drops = diagnostics?.getLocalDrops() ?? [];
        if (drops.length === 0) {
            return `<p class="connguard-muted">${game.i18n.localize('CONNGUARD.Panel.NoDrops')}</p>`;
        }
        const items = drops
            .slice()
            .reverse()
            .map((drop) => {
                const when = new Date(drop.start).toLocaleTimeString();
                const seconds = (drop.durationMs / 1e3).toFixed(1);
                return `<li>${when} ${seconds}s</li>`;
            })
            .join('');
        return `<ul class="connguard-drop-list">${items}</ul>`;
    }
    #buildDegradation() {
        const diagnostics = this.#diagnostics;
        const alerts = diagnostics?.getDegradationAlerts() ?? [];
        if (alerts.length === 0) return '';
        const items = alerts
            .slice()
            .reverse()
            .map((alert) => {
                const when = new Date(alert.timestamp).toLocaleTimeString();
                const user = game.users.get(alert.userId)?.name ?? alert.userId ?? '?';
                return `<li>${when} ${foundry.utils.escapeHTML(user)}: ${alert.rtt}ms (${game.i18n.format('CONNGUARD.Panel.Cycles', { count: alert.cycles })})</li>`;
            })
            .join('');
        return `\n      <h3>${game.i18n.localize('CONNGUARD.Panel.DegradationTitle')}</h3>\n      <ul class="connguard-drop-list">${items}</ul>\n    `;
    }
    #openJournalExporter() {
        const journal = this.#journal;
        if (!journal || journal.entryCount === 0) {
            ui.notifications.warn(game.i18n.localize('CONNGUARD.Panel.JournalEmpty'));
            return;
        }
        journal.openExporter();
    }
}
