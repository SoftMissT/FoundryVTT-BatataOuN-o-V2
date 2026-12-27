import { MODULE_ID, SETTINGS } from './constants.js';

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}
export function safeParseRedundancy(raw) {
    let value = raw;
    if (typeof raw === 'string') {
        try {
            value = JSON.parse(raw || '{}');
        } catch {
            value = {};
        }
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) value = {};
    return {
        enabled: value.enabled === true,
        radminUrl: typeof value.radminUrl === 'string' ? value.radminUrl : '',
        validated: value.validated === true,
    };
}

function normalizePort(value) {
    const n = Number(value);
    return Number.isInteger(n) && n >= 1 && n <= 65535 ? String(n) : null;
}
export function extractRadminPort(radminUrl) {
    try {
        const url = new URL(radminUrl);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
        return url.port || (url.protocol === 'https:' ? '443' : '80');
    } catch {
        return null;
    }
}
export function buildHostFirewallCommand(port) {
    const p = normalizePort(port);
    if (p === null) return null;
    return [
        'New-NetFirewallRule `',
        `  -DisplayName "Foundry VTT - Radmin TCP ${p}" \``,
        '  -Direction Inbound `',
        '  -Action Allow `',
        '  -Protocol TCP `',
        `  -LocalPort ${p} \``,
        '  -Profile Any',
    ].join('\n');
}
export function renderReadinessHtml(redundancy, localize = (key) => key) {
    const enabled = redundancy?.enabled === true;
    const radminUrl = String(redundancy?.radminUrl ?? '').trim();
    if (!enabled || !radminUrl) return '';
    const port = extractRadminPort(radminUrl);
    const command = buildHostFirewallCommand(port);
    const validated = redundancy?.validated === true;
    const statusKey = validated
        ? 'CONNGUARD.ServiceWizard.RadminVerified'
        : 'CONNGUARD.ServiceWizard.RadminNotVerified';
    const checklist = [
        'CONNGUARD.ServiceWizard.ReadinessCheck1',
        'CONNGUARD.ServiceWizard.ReadinessCheck2',
        'CONNGUARD.ServiceWizard.ReadinessCheck3',
        'CONNGUARD.ServiceWizard.ReadinessCheck4',
        'CONNGUARD.ServiceWizard.ReadinessCheck5',
    ]
        .map((key) => `<li><input type="checkbox" disabled> ${localize(key)}</li>`)
        .join('');
    return `\n    <hr>\n    <h3>${localize('CONNGUARD.ServiceWizard.ReadinessTitle')}</h3>\n    <p class="notes">${localize('CONNGUARD.ServiceWizard.ReadinessWarning')}</p>\n    <div class="form-group">\n      <label>${localize('CONNGUARD.ServiceWizard.Host')}</label>\n      <div>${escapeHtml(radminUrl)}</div>\n    </div>\n    <div class="form-group">\n      <label>${localize('CONNGUARD.ServiceWizard.Port')}</label>\n      <div>${escapeHtml(port || '—')}</div>\n    </div>\n    <div class="connguard-readiness-status ${validated ? '' : 'connguard-warn'}">${localize(statusKey)}</div>\n    <ul class="connguard-readiness-checklist">${checklist}</ul>\n    <div class="connguard-readiness-actions">\n      <button type="button" data-cg-copy-firewall data-cg-port="${escapeHtml(port || '')}">\n        ${localize('CONNGUARD.ServiceWizard.CopyFirewallCommand')}\n      </button>\n      <a href="${escapeHtml(radminUrl)}" target="_blank" rel="noreferrer">\n        ${localize('CONNGUARD.ServiceWizard.OpenRadminTest')}\n      </a>\n      <button type="button" data-cg-mark-verified>\n        ${localize('CONNGUARD.ServiceWizard.MarkVerified')}\n      </button>\n    </div>\n    ${command ? `<pre class="connguard-readiness-command">${escapeHtml(command)}</pre>` : ''}\n  `;
}
export async function copyText(text) {
    try {
        if (globalThis.navigator?.clipboard?.writeText) {
            await globalThis.navigator.clipboard.writeText(text);
            return {
                ok: true,
            };
        }
    } catch {}
    try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const done = document.execCommand('copy');
        textarea.remove();
        return done
            ? {
                  ok: true,
              }
            : {
                  ok: false,
                  error: 'execCommand-copy-failed',
              };
    } catch (err) {
        return {
            ok: false,
            error: String(err?.message ?? err),
        };
    }
}
let listenersReady = false;
export function ensureReadinessListeners() {
    if (listenersReady) return;
    listenersReady = true;
    document.addEventListener('click', async (event) => {
        const copyButton = event.target.closest('[data-cg-copy-firewall]');
        if (copyButton) {
            const command = buildHostFirewallCommand(copyButton.dataset.cgPort);
            if (!command) return;
            const result = await copyText(command);
            if (result.ok) {
                ui.notifications?.info?.(
                    game.i18n.localize('CONNGUARD.ServiceWizard.CopiedFirewallCommand')
                );
            } else {
                ui.notifications?.error?.(game.i18n.localize('CONNGUARD.ServiceWizard.CopyFailed'));
            }
            return;
        }
        if (event.target.closest('[data-cg-mark-verified]')) {
            await markFallbackVerified();
        }
    });
}
async function markFallbackVerified() {
    if (!game.user?.isGM) {
        ui.notifications?.warn?.(game.i18n.localize('CONNGUARD.Service.GmOnly'));
        return;
    }
    const current = safeParseRedundancy(game.settings.get(MODULE_ID, SETTINGS.REDUNDANCY_CONFIG));
    if (!current.enabled || !current.radminUrl) {
        ui.notifications?.warn?.(game.i18n.localize('CONNGUARD.ServiceWizard.InvalidRadmin'));
        return;
    }
    try {
        current.validated = true;
        await game.settings.set(MODULE_ID, SETTINGS.REDUNDANCY_CONFIG, JSON.stringify(current));
        ui.notifications?.info?.(game.i18n.localize('CONNGUARD.ServiceWizard.VerifiedNotif'));
    } catch (err) {
        ui.notifications?.error?.(String(err?.message ?? err));
    }
}
