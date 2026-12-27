import {
    MODULE_ID,
    SETTINGS,
    SOCKET_EVENT,
    SOCKET_MESSAGES,
    DEFAULTS,
    JOURNAL_TYPES,
} from './constants.js';
const ROLE_NONE = 0;
export const GATE_STATES = {
    OPEN: 'open',
    CLOSED: 'closed',
};
export const SCENE_CONTROL_NAME = 'connection-guard';
export const SCENE_CONTROL_ORDER = 20;
export const GATE_TOOL_NAME = 'world-gate';
export function gateStateFromSetting(locked) {
    return locked === true ? GATE_STATES.CLOSED : GATE_STATES.OPEN;
}
export function shouldEjectSelf(isGM, locked) {
    return isGM !== true && locked === true;
}
export function collectRoleBackup(users) {
    const backup = [];
    for (const user of users ?? []) {
        if (!user || user.isGM === true) continue;
        if (user.id === undefined || user.id === null) continue;
        backup.push({
            id: user.id,
            role: user.role,
        });
    }
    return backup;
}
export function parseRolesBackup(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return [];
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter(
                (entry) =>
                    entry && typeof entry.id === 'string' && Number.isFinite(Number(entry.role))
            )
            .map((entry) => ({
                id: entry.id,
                role: Number(entry.role),
            }));
    } catch {
        return [];
    }
}
export function resolveRestoreUpdates(users, backup) {
    const savedByUser = new Map();
    for (const entry of backup ?? []) {
        savedByUser.set(entry.id, Number(entry.role));
    }
    const updates = [];
    for (const user of users ?? []) {
        if (!user || user.isGM === true) continue;
        const saved = savedByUser.get(user.id);
        if (saved === undefined) continue;
        if (user.role !== ROLE_NONE) continue;
        updates.push({
            _id: user.id,
            role: saved,
        });
    }
    return updates;
}
export function resolveBanUpdates(users) {
    const updates = [];
    for (const user of users ?? []) {
        if (!user || user.isGM === true) continue;
        if (user.role === ROLE_NONE) continue;
        updates.push({
            _id: user.id,
            role: ROLE_NONE,
        });
    }
    return updates;
}
export class WorldGate {
    #journal = null;
    #settingHookId = null;
    #socketHandler = null;
    #overlayEl = null;
    #redirectTimer = null;
    #redirectIssued = false;
    #started = false;
    #busy = false;
    #syncing = 0;
    #tool = null;
    constructor(journal = null) {
        this.#journal = journal;
    }
    get state() {
        const locked = this.#readLocked();
        return gateStateFromSetting(locked);
    }
    get isLocked() {
        return this.#readLocked() === true;
    }
    get started() {
        return this.#started;
    }
    start() {
        if (this.#started) return this;
        this.#started = true;
        this.#applyInitialGate();
        this.#settingHookId = Hooks.on('updateSetting', (doc) => {
            if (doc.key !== `${MODULE_ID}.${SETTINGS.GATE_LOCKED}`) return;
            this.#onLockStateChanged(this.#readLocked());
        });
        this.#socketHandler = (payload) => this.#onSocketMessage(payload);
        game.socket?.on(SOCKET_EVENT, this.#socketHandler);
        return this;
    }
    stop() {
        if (!this.#started) return this;
        if (this.#settingHookId !== null) {
            Hooks.off('updateSetting', this.#settingHookId);
            this.#settingHookId = null;
        }
        if (this.#socketHandler) {
            game.socket?.off(SOCKET_EVENT, this.#socketHandler);
            this.#socketHandler = null;
        }
        this.#clearRedirectTimer();
        this.#removeOverlay();
        this.#started = false;
        return this;
    }
    registerSceneControl(controls) {
        if (!this.#started) return;
        if (game.user?.isGM !== true) return;
        const tool = {
            name: GATE_TOOL_NAME,
            order: 0,
            title: game.i18n.localize('CONNGUARD.Gate.ToolTitle'),
            icon: this.#toolIcon(),
            toggle: true,
            active: this.isLocked,
            onChange: () => this.#onToolChange(),
        };
        this.#tool = tool;
        controls[SCENE_CONTROL_NAME] = {
            name: SCENE_CONTROL_NAME,
            order: SCENE_CONTROL_ORDER,
            title: game.i18n.localize('CONNGUARD.Gate.SceneControlTitle'),
            icon: 'fa-solid fa-shield-halved',
            visible: true,
            tools: {
                [GATE_TOOL_NAME]: tool,
            },
        };
    }
    #toolIcon(locked = this.isLocked) {
        return locked ? 'fa-solid fa-lock' : 'fa-solid fa-lock-open';
    }
    async #onToolChange() {
        if (this.#syncing > 0) return;
        await this.toggle();
    }
    #syncSceneControl(overrideLocked) {
        const tool = this.#tool;
        if (!tool) return;
        const locked = typeof overrideLocked === 'boolean' ? overrideLocked : this.isLocked;
        tool.active = locked;
        tool.icon = this.#toolIcon(locked);
        this.#syncing += 1;
        try {
            const pending = ui.controls?.activate({
                toggles: {
                    [GATE_TOOL_NAME]: locked,
                },
            });
            Promise.resolve(pending).finally(() => {
                this.#syncing -= 1;
            });
        } catch (err) {
            this.#syncing -= 1;
            console.warn(`${MODULE_ID} | falha ao sincronizar scene control`, err);
        }
    }
    #applyInitialGate() {
        const locked = this.#readLocked();
        this.#onLockStateChanged(locked);
    }
    #onLockStateChanged(locked) {
        if (shouldEjectSelf(game.user?.isGM, locked)) {
            this.#ejectSelf();
        } else if (!locked) {
            this.#cancelRedirect();
            this.#removeOverlay();
        }
        this.#syncSceneControl();
    }
    #onSocketMessage(payload) {
        if (payload?.type !== SOCKET_MESSAGES.GATE_CHANGED) return;
        if (payload.locked === true) this.#onLockStateChanged(true);
        else this.#onLockStateChanged(false);
    }
    async toggle() {
        if (!game.user?.isGM) {
            ui.notifications?.warn(game.i18n.localize('CONNGUARD.Gate.GmOnly'));
            this.#syncSceneControl();
            return;
        }
        if (this.#busy) {
            this.#syncSceneControl();
            return;
        }
        const locking = !this.isLocked;
        this.#busy = true;
        try {
            const confirmed = await this.#confirm(locking);
            if (!confirmed) {
                this.#syncSceneControl();
                return;
            }
            this.#syncSceneControl(locking);
            try {
                if (locking) await this.#lock();
                else await this.#unlock();
            } catch (err) {
                console.warn(
                    `${MODULE_ID} | falha ao ${locking ? 'fechar' : 'abrir'} a conexão`,
                    err
                );
                ui.notifications?.error?.(game.i18n.localize('CONNGUARD.Gate.ToggleFailed'));
                this.#syncSceneControl();
            }
        } finally {
            this.#busy = false;
        }
    }
    async #confirm(locking) {
        try {
            const result = await foundry.applications.api.DialogV2.confirm({
                window: {
                    title: game.i18n.localize(
                        locking
                            ? 'CONNGUARD.Gate.ConfirmLockTitle'
                            : 'CONNGUARD.Gate.ConfirmUnlockTitle'
                    ),
                },
                content: game.i18n.localize(
                    locking
                        ? 'CONNGUARD.Gate.ConfirmLockContent'
                        : 'CONNGUARD.Gate.ConfirmUnlockContent'
                ),
                yes: {
                    label: game.i18n.localize(
                        locking
                            ? 'CONNGUARD.Gate.ConfirmLockYes'
                            : 'CONNGUARD.Gate.ConfirmUnlockYes'
                    ),
                    icon: locking ? 'fa-solid fa-lock' : 'fa-solid fa-lock-open',
                },
                no: {
                    label: game.i18n.localize('CONNGUARD.Gate.ConfirmNo'),
                    default: true,
                },
                modal: true,
                rejectClose: false,
            });
            return result === true;
        } catch {
            return false;
        }
    }
    async #lock() {
        if (this.isLocked) return;
        const users = [...game.users];
        const backup = collectRoleBackup(users);
        const banUpdates = resolveBanUpdates(users);
        const existingBackup = parseRolesBackup(
            game.settings.get(MODULE_ID, SETTINGS.GATE_ROLES_BACKUP)
        );
        if (!existingBackup.length) {
            await game.settings.set(MODULE_ID, SETTINGS.GATE_ROLES_BACKUP, JSON.stringify(backup));
        } else {
            const savedIds = new Set(existingBackup.map((entry) => entry.id));
            const additions = backup.filter((entry) => !savedIds.has(entry.id));
            if (additions.length) {
                await game.settings.set(
                    MODULE_ID,
                    SETTINGS.GATE_ROLES_BACKUP,
                    JSON.stringify([...existingBackup, ...additions])
                );
            }
        }
        if (banUpdates.length) {
            await User.updateDocuments(banUpdates);
        }
        await game.settings.set(MODULE_ID, SETTINGS.GATE_LOCKED, true);
        this.#journal?.log(JOURNAL_TYPES.CONNECTION, {
            event: 'gate-locked',
            banned: banUpdates.length,
        });
        ui.notifications?.info(game.i18n.localize('CONNGUARD.Gate.LockedNotif'));
        game.socket?.emit(SOCKET_EVENT, {
            type: SOCKET_MESSAGES.GATE_CHANGED,
            locked: true,
        });
    }
    async #unlock() {
        if (!this.isLocked) return;
        const backup = parseRolesBackup(game.settings.get(MODULE_ID, SETTINGS.GATE_ROLES_BACKUP));
        const users = [...game.users];
        const restoreUpdates = resolveRestoreUpdates(users, backup);
        if (restoreUpdates.length) {
            await User.updateDocuments(restoreUpdates);
        }
        await Promise.all([
            game.settings.set(MODULE_ID, SETTINGS.GATE_ROLES_BACKUP, ''),
            game.settings.set(MODULE_ID, SETTINGS.GATE_LOCKED, false),
        ]);
        this.#journal?.log(JOURNAL_TYPES.CONNECTION, {
            event: 'gate-unlocked',
            restored: restoreUpdates.length,
        });
        ui.notifications?.info(game.i18n.localize('CONNGUARD.Gate.UnlockedNotif'));
        game.socket?.emit(SOCKET_EVENT, {
            type: SOCKET_MESSAGES.GATE_CHANGED,
            locked: false,
        });
    }
    #ejectSelf() {
        if (this.#redirectIssued) return;
        this.#redirectIssued = true;
        this.#showOverlay();
        this.#clearRedirectTimer();
        this.#redirectTimer = setTimeout(() => {
            this.#redirectTimer = null;
            const prefix = game.data?.routePrefix || '';
            const target = prefix
                ? `${globalThis.location.origin}${prefix}`
                : globalThis.location.origin;
            globalThis.location.href = target;
        }, DEFAULTS.GATE_REDIRECT_DELAY_MS);
    }
    #cancelRedirect() {
        this.#clearRedirectTimer();
    }
    #clearRedirectTimer() {
        if (this.#redirectTimer !== null) {
            clearTimeout(this.#redirectTimer);
            this.#redirectTimer = null;
        }
    }
    #showOverlay() {
        if (this.#overlayEl) return;
        const overlay = document.createElement('div');
        overlay.id = 'connguard-gate-overlay';
        overlay.className = 'connguard-gate-overlay';
        const box = document.createElement('div');
        box.className = 'connguard-gate-overlay-box';
        const title = document.createElement('h2');
        title.textContent = game.i18n.localize('CONNGUARD.Gate.ClosedTitle');
        const hint = document.createElement('p');
        hint.textContent = game.i18n.localize('CONNGUARD.Gate.ClosedHint');
        box.append(title, hint);
        overlay.append(box);
        document.body.appendChild(overlay);
        this.#overlayEl = overlay;
    }
    #removeOverlay() {
        this.#overlayEl?.remove();
        this.#overlayEl = null;
    }
    #readLocked() {
        return game.settings.get(MODULE_ID, SETTINGS.GATE_LOCKED) === true;
    }
}
